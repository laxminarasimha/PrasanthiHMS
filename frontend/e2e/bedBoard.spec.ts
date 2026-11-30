import { expect, test, type Page } from '@playwright/test'
import { openWithFakeServer } from './fakeServer'

/**
 * Changing beds on the IPD bed board (the owner, 2026-11-30: "drag and drop patients on beds to change beds"), tried in
 * Chrome with a mouse on laptops and a narrow window, and with a finger on a phone. The server's answers are made up;
 * a change of bed is caught on its way and answered as saved. All names are samples.
 */

const stay = (id: number, name: string) => ({ id, ipd_no: `IP000${id}`, admitted_at: '2026-11-28 10:00', patient: { id: id + 100, name, uhid: `20261100${id}` } })
const bed = (id: number, ward: string, bedNo: string, rate: number, who: ReturnType<typeof stay> | null) => ({ id, ward, room: null, bed_no: bedNo, daily_charge: rate, day_care_charge: null, is_active: true, current_admission: who })
const BEDS = [
  bed(1, 'General Ward', '1', 800, stay(11, 'Sample Ravi Kumar')),
  bed(2, 'General Ward', '2', 800, null),
  bed(3, 'General Ward', '3', 800, stay(13, 'Sample Mohan Rao')),
  bed(4, 'ICU', '1', 3000, stay(12, 'Sample Sita Devi')),
  bed(5, 'ICU', '2', 3000, null),
]
const admission = (id: number, name: string, bedId: number | null) => ({
  id, ipd_no: `IP000${id}`, status: 'admitted', admitted_at: '2026-11-28 10:00', discharged_at: null, is_mlc: false, is_day_care: false,
  patient: { id: id + 100, uhid: `20261100${id}`, title: null, name, gender: 'male', age_label: '46y', mobile: null },
  doctor: { id: 2, name: 'Dr Sample Rao' }, payer: null, bed: bedId ? { id: bedId, ward: 'General Ward', room: null, bed_no: String(bedId) } : null,
  total: 1600, net: 1600, paid: 1600, due: 0, fall_risk: null,
})
const CASES = [admission(11, 'Sample Ravi Kumar', 1), admission(13, 'Sample Mohan Rao', 3), admission(12, 'Sample Sita Devi', 4), admission(14, 'Sample Prakash Babu', null)]

type Sent = { method: string; path: string; body: unknown }

/** Answers the bed board's own reads, and catches each change of bed it sends. */
async function withWards(page: Page): Promise<Sent[]> {
  const sent: Sent[] = []
  await page.route((url) => url.pathname === '/api/ipd/beds', (route) => route.fulfill({ json: BEDS }))
  await page.route((url) => url.pathname === '/api/ipd/admissions', (route) => route.fulfill({ json: CASES }))
  await page.route(
    (url) => /^\/api\/ipd\/admissions\/\d+(\/swap-bed)?$/.test(url.pathname),
    (route) => {
      const request = route.request()
      if (request.method() === 'GET') return route.fallback()
      sent.push({ method: request.method(), path: new URL(request.url()).pathname, body: request.postDataJSON() })
      return route.fulfill({ json: {} })
    },
  )
  return sent
}

async function openBoard(page: Page) {
  await page.goto('/ipd?view=beds')
  await expect(page.locator('.bed', { hasText: 'Sample Ravi Kumar' })).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  // Up to 768px the "Install this app" strip comes a moment after the page and moves the beds down: measured after it.
  if ((page.viewportSize()?.width ?? 1366) <= 768) await expect(page.getByText('Install this app')).toBeVisible()
}

/** Waits until the page has stopped scrolling: a swipe goes on gliding for a moment after the finger lifts. */
async function stillPage(page: Page) {
  let last = -1
  for (let i = 0; i < 30; i++) {
    const y = await page.evaluate(() => window.scrollY)
    if (y === last) return
    last = y
    await page.waitForTimeout(120)
  }
}

/**
 * The middle of a bed's card on the screen: by the patient's name, or by bed in a ward. The board is scrolled up under
 * the top bar first, so every card of this small hospital is on the screen at once, the one dragged and its target.
 */
const centre = async (page: Page, text: string, ward?: string) => {
  await page.evaluate(() => {
    const board = document.querySelector('.bed-board')
    if (board) window.scrollTo(0, board.getBoundingClientRect().top + window.scrollY - 70)
  })
  await stillPage(page)
  const where = ward ? page.locator('.bed-board section', { has: page.locator('h3', { hasText: ward }) }) : page.locator('.bed-board')
  const card = where.locator('.bed', { hasText: text }).first()
  const box = await card.boundingBox()
  if (!box) throw new Error(`No card for ${text}`)
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/** Whether the page spills sideways. */
const spills = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1)

test.beforeEach(async ({ page }) => {
  await openWithFakeServer(page)
})

for (const width of [1366, 660]) {
  test.describe(`the bed board at ${width}px with a mouse`, () => {
    test.use({ viewport: { width, height: 800 } })

    test('a patient dragged onto a free bed moves there once the question is answered, and a click still opens the case', async ({ page }) => {
      const sent = await withWards(page)
      await openBoard(page)
      expect(await spills(page)).toBe(false)
      await expect(page.getByText('To change a bed, drag the patient onto a free bed')).toBeVisible()

      const from = await centre(page, 'Sample Ravi Kumar')
      const to = await centre(page, 'Bed 2', 'General Ward')
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(to.x, to.y, { steps: 8 })
      await expect(page.locator('.bed-ghost')).toContainText('Move to General Ward · Bed 2')
      await expect(page.locator('.bed.drop-here')).toContainText('Bed 2')
      if (width === 1366) await expect(page).toHaveScreenshot('bed-board-dragging-1366.png')
      await page.mouse.up()

      await expect(page.getByText('Move Sample Ravi Kumar to General Ward · Bed 2?')).toBeVisible()
      await expect(page).toHaveURL(/\/ipd\?view=beds$/)
      await page.getByRole('button', { name: 'Move to Bed 2' }).click()
      await expect.poll(() => sent).toEqual([{ method: 'PUT', path: '/api/ipd/admissions/11', body: { bed_id: 2, bed_from: 1 } }])
      await expect(page.getByRole('status')).toHaveText('Sample Ravi Kumar is now in General Ward · Bed 2.')

      // A plain click opens the case, as before.
      await page.locator('.bed', { hasText: 'Sample Mohan Rao' }).click()
      await expect(page).toHaveURL(/\/ipd\/13$/)
    })

    test('a patient dropped on another swaps beds with them, and a patient with no bed is given a free one', async ({ page }) => {
      const sent = await withWards(page)
      await openBoard(page)
      let from = await centre(page, 'Sample Ravi Kumar')
      let to = await centre(page, 'Sample Sita Devi')
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(to.x, to.y, { steps: 8 })
      await expect(page.locator('.bed-ghost')).toContainText('Swap with Sample Sita Devi')
      await page.mouse.up()
      await expect(page.getByText('Swap the beds of Sample Ravi Kumar and Sample Sita Devi?')).toBeVisible()
      await page.getByRole('button', { name: 'Swap beds' }).click()
      await expect.poll(() => sent).toEqual([{ method: 'POST', path: '/api/ipd/admissions/11/swap-bed', body: { with: 12, bed_from: 1, with_bed_from: 4 } }])

      from = await centre(page, 'Sample Prakash Babu')
      to = await centre(page, 'Bed 2', 'ICU')
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(to.x, to.y, { steps: 12 })
      await page.mouse.up()
      await expect(page.getByText('Move Sample Prakash Babu to ICU · Bed 2?')).toBeVisible()
      await expect(page.getByText('IP00014 · no bed assigned yet')).toBeVisible()
      await page.getByRole('button', { name: 'Cancel' }).click()
      await expect(page.locator('.modal')).toHaveCount(0)
      expect(sent).toHaveLength(1)
    })
  })
}

test.describe('the bed board on a phone, by touch', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('a press and hold picks a patient up and a drag moves them; a swipe scrolls, a tap opens the case', async ({ page }) => {
    const sent = await withWards(page)
    await openBoard(page)
    expect(await spills(page)).toBe(false)
    const cdp = await page.context().newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })

    // A swipe that starts on a patient scrolls the page and picks nobody up.
    let from = await centre(page, 'Sample Mohan Rao')
    const scrolled = await page.evaluate(() => window.scrollY)
    await touch('touchStart', from.x, from.y)
    // (The finger moves down the screen: the page, scrolled to the board, goes back up.)
    for (let i = 1; i <= 6; i++) await touch('touchMove', from.x, from.y + i * 20)
    await touch('touchEnd')
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThan(scrolled)
    await expect(page.locator('.bed-ghost')).toHaveCount(0)
    await stillPage(page)

    // Pressed and held, the patient is picked up; let go over the free bed, the question opens.
    from = await centre(page, 'Sample Ravi Kumar')
    const to = await centre(page, 'Bed 2', 'General Ward')
    await touch('touchStart', from.x, from.y)
    await expect(page.locator('.bed.carried')).toHaveCount(1)
    for (let i = 1; i <= 8; i++) await touch('touchMove', from.x + ((to.x - from.x) * i) / 8, from.y + ((to.y - from.y) * i) / 8)
    await expect(page.locator('.bed.drop-here')).toContainText('Bed 2')
    // The label stays whole on the screen, above the finger.
    const label = await page.locator('.bed-ghost').boundingBox()
    expect(label && label.x >= 0 && label.x + label.width <= 390 && label.y + label.height <= to.y).toBe(true)
    await touch('touchEnd')
    await expect(page.getByText('Move Sample Ravi Kumar to General Ward · Bed 2?')).toBeVisible()
    await page.getByRole('button', { name: 'Move to Bed 2' }).tap()
    await expect.poll(() => sent).toEqual([{ method: 'PUT', path: '/api/ipd/admissions/11', body: { bed_id: 2, bed_from: 1 } }])
    await expect(page).toHaveURL(/\/ipd\?view=beds$/)

    // A quick tap opens the case.
    from = await centre(page, 'Sample Mohan Rao')
    await page.touchscreen.tap(from.x, from.y)
    await expect(page).toHaveURL(/\/ipd\/13$/)
  })
})
