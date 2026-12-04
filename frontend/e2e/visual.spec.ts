import { expect, test, type Page } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import { TODAY, dayBills, labSettings, lastVisit, openWithFakeServer, ordersByDate, overview, padLibrary, padVisit, reportedOrder, sugarOrder, user, writtenVisit } from './fakeServer'

/**
 * The screens as the hospital's staff see them, at the widths of the live tests (2026-11-30): 660px (a narrow laptop
 * window, a tablet), a phone, and laptops. Each screen is checked for words cut off and for spilling sideways, its
 * lists, tabs and windows are tried, and its picture is compared with the last one approved.
 */

const NARROW = { width: 660, height: 800 }
/** A picture of the whole page, the phone bar at its foot. */
const WHOLE = { fullPage: true, stylePath: fileURLToPath(new URL('./screenshot.css', import.meta.url)) }

test.beforeEach(async ({ page }) => {
  await openWithFakeServer(page)
})

/** Opens a screen and waits until its rows are drawn and its fonts are in. */
async function open(page: Page, path: string, ready: string) {
  await page.goto(path)
  await expect(page.getByText(ready).first()).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

/**
 * On a phone-width screen the "Install this app" strip comes a moment after the page. A picture taken before it has
 * come differs from one taken after (everything under it moves down), so a test that takes one waits for it first.
 */
async function installStripShown(page: Page, width: number) {
  if (width <= 768) await expect(page.getByText('Install this app')).toBeVisible()
}

test.describe('the offer to install the app, on a narrow screen', () => {
  for (const width of [660, 380]) {
    test(`is one slim line that "Later" puts away, at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await open(page, '/front-desk', 'Sample Lakshmi Devi')
      const strip = page.locator('.install-hint')
      await expect(strip.getByText('Install this app')).toBeVisible()
      // It was 44 to 50px of every narrow screen.
      expect((await strip.boundingBox())!.height).toBeLessThanOrEqual(36)
      expect(await cutOff(page)).toEqual([])
      // Its steps open in full when asked for, and "Later" puts the whole strip away.
      await strip.getByRole('button', { name: 'Show me how' }).click()
      await expect(strip.getByText(/open it from the new icon/)).toBeVisible()
      expect(await cutOff(page)).toEqual([])
      await strip.getByRole('button', { name: 'Later' }).click()
      await expect(strip).toHaveCount(0)
      await page.reload()
      await expect(page.getByText('Sample Lakshmi Devi').first()).toBeVisible()
      await expect(page.locator('.install-hint')).toHaveCount(0)
    })
  }
})

/**
 * What is cut off on the screen, in words; empty when everything fits. Looks for the page spilling sideways, and for a
 * heading, button, date or other box, or the words in an empty box (its placeholder) or a dropdown, that do not fit.
 */
async function cutOff(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const problems: string[] = []
    const name = (el: Element) => `${el.tagName.toLowerCase()}${el.className ? `.${String(el.className).trim().split(/\s+/).join('.')}` : ''} "${(el.textContent || (el as HTMLInputElement).placeholder || '').trim().slice(0, 40)}"`
    const shown = (el: Element) => {
      const box = el.getBoundingClientRect()
      return box.width > 0 && box.height > 0 && getComputedStyle(el).visibility !== 'hidden'
    }
    const whole = document.documentElement
    if (whole.scrollWidth > whole.clientWidth + 1) problems.push(`the page is ${whole.scrollWidth}px wide in a ${whole.clientWidth}px window`)

    for (const el of Array.from(document.querySelectorAll('h1, h2, .btn, .tabs button, input[type=date], input[type=time]'))) {
      // (A heading kept only for screen readers is one pixel wide on purpose.)
      if (el.classList.contains('sr-only')) continue
      if (shown(el) && el.scrollWidth > el.clientWidth + 1) problems.push(`cut off: ${name(el)} needs ${el.scrollWidth}px, has ${el.clientWidth}px`)
    }

    const pen = document.createElement('canvas').getContext('2d') as CanvasRenderingContext2D
    const fits = (el: HTMLElement, words: string, arrow: number) => {
      const look = getComputedStyle(el)
      pen.font = `${look.fontStyle} ${look.fontWeight} ${look.fontSize} ${look.fontFamily}`
      const room = el.clientWidth - parseFloat(look.paddingLeft) - parseFloat(look.paddingRight) - arrow
      const need = pen.measureText(words).width
      return need <= room + 1 ? null : `needs ${Math.ceil(need)}px, has ${Math.floor(room)}px`
    }
    for (const box of Array.from(document.querySelectorAll<HTMLInputElement>('input[placeholder]'))) {
      if (!shown(box) || box.value) continue
      const short = fits(box, box.placeholder, 0)
      if (short) problems.push(`placeholder cut off: "${box.placeholder}" ${short}`)
    }
    for (const list of Array.from(document.querySelectorAll<HTMLSelectElement>('select'))) {
      if (!shown(list) || !list.selectedOptions[0]) continue
      const short = fits(list, list.selectedOptions[0].text, 0)
      if (short) problems.push(`dropdown cut off: "${list.selectedOptions[0].text}" ${short}`)
    }
    return problems
  })
}

/** A row of tabs either fits, or shows the arrow that says more tabs are that way. */
async function tabRowReadable(page: Page) {
  const row = page.locator('.subnav-strip').first()
  const { overflows, lastFits } = await row.evaluate((strip) => {
    const nav = strip.querySelector('nav') as HTMLElement
    const tabs = Array.from(nav.querySelectorAll('a'))
    const last = tabs[tabs.length - 1].getBoundingClientRect()
    return { overflows: nav.scrollWidth > nav.clientWidth + 1, lastFits: last.right <= nav.getBoundingClientRect().right + 1 }
  })
  if (overflows) await expect(row.locator('.strip-arrow.after')).toBeVisible()
  else {
    expect(lastFits).toBe(true)
    await expect(row.locator('.strip-arrow')).toHaveCount(0)
  }
}

test.describe('at 660px wide', () => {
  test.use({ viewport: NARROW })

  test('Front Desk: nothing cut off, the day list as cards, the phone bar kept', async ({ page }) => {
    await open(page, '/front-desk', 'Sample Lakshmi Devi')
    expect(await cutOff(page)).toEqual([])
    await tabRowReadable(page)
    await expect(page.locator('.desk-table').locator('xpath=..')).toHaveClass(/as-cards/)
    await expect(page.locator('.bottom-bar')).toBeVisible()
    await expect(page.locator('.bottom-bar a, .bottom-bar button').first()).toBeVisible()
    await expect(page).toHaveScreenshot('front-desk-660.png', WHOLE)
  })

  test('Doctor: the tab row reads, each patient is a card with the wait, the status and the button', async ({ page }) => {
    await open(page, '/doctor', 'Sample Venkata Ramana Murthy')
    expect(await cutOff(page)).toEqual([])
    await tabRowReadable(page)
    await expect(page.locator('.queue-table').locator('xpath=..')).toHaveClass(/as-cards/)
    const card = page.locator('.queue-table tbody tr', { hasText: 'Sample Venkata Ramana Murthy' })
    await expect(card.locator('td.status')).toContainText('Arrived')
    await expect(card.locator('td.wait')).toContainText('25 min')
    const button = card.getByRole('link', { name: 'Visit pad' })
    await expect(button).toBeVisible()
    expect((await button.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
    await expect(page).toHaveScreenshot('doctor-queue-660.png', WHOLE)
  })

  test('Lab: tabs, search and date fit', async ({ page }) => {
    await open(page, '/lab', 'Sample Lakshmi Devi')
    expect(await cutOff(page)).toEqual([])
    await tabRowReadable(page)
    await expect(page).toHaveScreenshot('lab-660.png', WHOLE)
  })

  test('Pharmacy inventory: as cards, nothing cut off', async ({ page }) => {
    await open(page, '/pharmacy/inventory', 'Paracetamol 650mg Tablet')
    expect(await cutOff(page)).toEqual([])
    await expect(page.locator('.inventory-table').locator('xpath=..')).toHaveClass(/as-cards/)
    await expect(page).toHaveScreenshot('inventory-660.png')
  })

  test('New patient: the page behind is out of reach, the keyboard stays in, Escape closes and the filters stay', async ({ page }) => {
    await open(page, '/front-desk?status=arrived', 'Sample Venkata Ramana Murthy')
    const address = page.url()
    // The small button beside the top bar's search, for someone the search did not find: straight to their details.
    const opener = page.getByRole('button', { name: 'New patient', exact: true })
    await opener.click()
    const box = page.getByRole('dialog', { name: 'New patient', exact: true })
    await expect(box.getByRole('button', { name: 'Search instead' })).toBeVisible()
    await expect(box).toBeVisible()
    await expect(box.getByRole('button', { name: 'Book an appointment' })).toBeDisabled()
    await expect(page.locator('#root')).toHaveAttribute('inert', '')
    await expect(page).toHaveScreenshot('new-660.png')

    // Round and round with Tab: the keyboard never leaves the window.
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press('Tab')
      expect(await box.evaluate((el) => el.contains(document.activeElement))).toBe(true)
    }
    // A click beside the window, where the filters are behind it, lands on the dark cover: it closes the window and
    // nothing on the page behind changes.
    await page.locator('.modal-back').click({ position: { x: 3, y: 300 } })
    await expect(box).toBeHidden()
    expect(page.url()).toBe(address)

    await opener.click()
    await expect(box).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(box).toBeHidden()
    await expect(page.locator('#root')).not.toHaveAttribute('inert', '')
    await expect(opener).toBeFocused()
    expect(page.url()).toBe(address)
  })
})

test.describe('the pharmacy inventory on a narrow screen', () => {
  for (const width of [660, 380]) {
    test(`keeps its title, search, buttons and stock filters in sight while the cards are read, at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await open(page, '/pharmacy/inventory', 'Paracetamol 650mg Tablet')
      await installStripShown(page, width)
      const tools = page.locator('.list-tools.narrow')
      const inSight = [page.getByRole('heading', { name: 'Inventory', level: 1 }), page.getByRole('searchbox', { name: 'Find a medicine, a batch or a drug inside' }), page.getByRole('button', { name: '+ Add stock' }), page.getByRole('button', { name: 'Export' }), page.getByRole('button', { name: /^All stock/ })]
      const firstCard = page.locator('.inventory-table tbody tr').first()
      // At the top of the page nothing is over the first card.
      expect((await firstCard.boundingBox())!.y).toBeGreaterThanOrEqual((await tools.boundingBox())!.y + (await tools.boundingBox())!.height - 1)

      // Far down the list: the tools are still there, just under the top bar, and take a modest part of the screen.
      await page.evaluate(() => window.scrollTo(0, 2600))
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(1500)
      for (const part of inSight) await expect(part).toBeInViewport({ ratio: 1 })
      const [bar, box] = [await page.locator('.topbar').boundingBox(), await tools.boundingBox()]
      expect(Math.abs(box!.y - (bar!.y + bar!.height))).toBeLessThanOrEqual(2)
      expect(box!.height).toBeLessThan(width > 500 ? 130 : 190)
      // A card brought into view (the keyboard reaching its button) stops below the tools, not under them.
      const card = page.locator('.inventory-table tbody tr').nth(9)
      await card.evaluate((row) => row.scrollIntoView())
      expect((await card.boundingBox())!.y).toBeGreaterThanOrEqual((await tools.boundingBox())!.y + (await tools.boundingBox())!.height - 1)
      // The stock filters work from there.
      await page.getByRole('button', { name: /^Expiring in 90 days/ }).click()
      await expect(page.getByRole('button', { name: /^Expiring in 90 days/ })).toHaveClass(/active/)
      expect(await cutOff(page)).toEqual([])
      await page.getByRole('button', { name: /^All stock/ }).click()
      await page.evaluate(() => window.scrollTo(0, 1400))
      await page.mouse.move(0, 0)
      await expect(page).toHaveScreenshot(`inventory-${width}-scrolled.png`)
    })
  }
})

test.describe('closing the bill window', () => {
  /** Where the page is and what holds the keyboard, to compare before a window opens and after it has closed. */
  const place = (page: Page) => page.evaluate(() => ({ address: location.pathname + location.search, scrolled: Math.round(window.scrollY), keyboardOn: (document.activeElement?.textContent ?? '').trim() }))

  test('from a patient’s page: Escape and Close leave the person on that page, where they were, the keyboard on the button', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 520 })
    await open(page, '/patients/1?part=bills', 'Sample Lakshmi Devi')
    const button = page.getByRole('button', { name: '+ Bill services or lab tests' })
    await page.evaluate(() => window.scrollTo(0, 140))
    await button.focus()
    await page.evaluate(() => window.scrollTo(0, 140))
    const before = await place(page)
    expect(before).toEqual({ address: '/patients/1?part=bills', scrolled: 140, keyboardOn: '+ Bill services or lab tests' })

    for (const leave of ['Escape', 'Close'] as const) {
      await button.press('Enter')
      const box = page.getByRole('dialog', { name: 'Sample Lakshmi Devi' })
      await expect(box.getByRole('tab', { name: 'Add bill' })).toBeVisible()
      // Opened over the patient's own page, not on the front desk's day list.
      expect(new URL(page.url()).pathname).toBe('/patients/1')
      if (leave === 'Escape') await page.keyboard.press('Escape')
      else await box.getByRole('button', { name: 'Close', exact: true }).click()
      await expect(box).toBeHidden()
      await expect.poll(() => place(page)).toEqual(before)
    }
  })

  test('from the front desk: the day, the status chosen, the place on the page and the button are as they were', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 420 })
    await open(page, '/front-desk', 'Sample Lakshmi Devi')
    await page.getByRole('button', { name: /^Booked/ }).click()
    await expect(page.getByRole('button', { name: /^Booked/ })).toHaveClass(/active/)
    const button = page.getByRole('button', { name: '+ Bill', exact: true }).first()
    await button.focus()
    await page.evaluate(() => window.scrollTo(0, 60))
    const before = await place(page)
    expect(before.keyboardOn).toBe('+ Bill')

    for (const leave of ['Escape', 'Close'] as const) {
      await button.press('Enter')
      const box = page.getByRole('dialog').first()
      await expect(box.getByRole('tab', { name: 'Add bill' })).toBeVisible()
      if (leave === 'Escape') await page.keyboard.press('Escape')
      else await box.getByRole('button', { name: 'Close', exact: true }).click()
      await expect(box).toBeHidden()
      await expect.poll(() => place(page)).toEqual(before)
      await expect(page.getByRole('button', { name: /^Booked/ })).toHaveClass(/active/)
    }
  })
})

test.describe('the front desk calendar with more doctors than fit the screen', () => {
  const nine = ['Rao', 'Iyer', 'Murthy', 'Kumar', 'Shankar', 'Narayana', 'Nooruddin', 'Gurumurthy', 'Chandra'].map((name, i) => ({ id: i + 2, name: `Dr Sample ${name}`, department: i % 2 ? 'Surgery' : 'Medicine' }))
  for (const width of [1024, 660]) {
    test(`says there is more to the side, moves by its arrows, and keeps the times in place, at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await page.route('**/api/doctors', (route) => route.fulfill({ json: nine }))
      await open(page, '/front-desk/calendar', 'Tap an empty slot')
      await installStripShown(page, width)
      const grid = page.locator('.cal')
      const time = grid.locator('thead th.cal-time')
      const last = grid.getByRole('columnheader', { name: /Dr Sample Chandra/ })
      // Said in words, and by an arrow at the right; none at the left while nothing is hidden there.
      await expect(page.getByText(/Not all 9 doctors fit this screen/)).toBeVisible()
      await expect(page.locator('.cal-arrow.after')).toBeVisible()
      await expect(page.locator('.cal-arrow.before')).toHaveCount(0)
      await expect(last).not.toBeInViewport()
      expect(await cutOff(page)).toEqual([])
      await page.mouse.move(0, 0)
      await expect(page).toHaveScreenshot(`calendar-${width}.png`)

      // The arrow moves it along; the time column does not move, and an arrow now leads back.
      const timeAt = (await time.boundingBox())!.x
      await page.locator('.cal-arrow.after').click()
      await expect(page.locator('.cal-arrow.before')).toBeVisible()
      await expect.poll(() => grid.evaluate((el) => el.scrollLeft)).toBeGreaterThan(200)
      expect(Math.abs((await time.boundingBox())!.x - timeAt)).toBeLessThanOrEqual(1)
      await expect(grid.getByRole('cell', { name: /^9:00/ }).first()).toBeInViewport()
      // To the far end: the last doctor is in sight, and the arrow at the right is gone.
      await grid.evaluate((el) => el.scrollTo({ left: el.scrollWidth }))
      await expect(last).toBeInViewport()
      await expect(page.locator('.cal-arrow.after')).toHaveCount(0)
      // The keyboard reaches it too: it takes the focus and moves with the arrow keys.
      await grid.focus()
      await page.keyboard.press('ArrowLeft')
      await expect.poll(() => grid.evaluate((el) => el.scrollLeft + el.clientWidth < el.scrollWidth - 2)).toBe(true)
    })
  }
})

test.describe('the doctor’s queue on a computer', () => {
  test('has its day, search, statuses and counts in the page’s bar, and no second patient search', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await open(page, '/doctor', 'Sample Lakshmi Devi')
    const bar = page.locator('.page-bar')
    await expect(bar.getByLabel('Day', { exact: true })).toHaveValue('2026-11-30')
    await expect(bar.getByRole('searchbox', { name: /^Find in the queue/ })).toBeVisible()
    await expect(bar.getByText(/Pending:/)).toBeVisible()
    // No filter by status: the order does it (those still to be seen first, the reviewed at the foot).
    await expect(bar.locator('.status-icons')).toHaveCount(0)
    expect((await bar.boundingBox())!.height).toBeLessThan(64)
    // The top bar's search finds or adds a patient: the page has no box of its own for that.
    await expect(page.getByPlaceholder('+ New visit: find a patient')).toHaveCount(0)
    expect(await cutOff(page)).toEqual([])
    await page.mouse.move(0, 0)
    await expect(page).toHaveScreenshot('doctor-queue-1280.png')
  })
})

test.describe('consultations billed with no visit', () => {
  for (const width of [1280, 660]) {
    test(`are listed on All bills, each to be made a visit to its doctor, at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await open(page, '/front-desk/bills?loose=1', 'B000027')
      await installStripShown(page, width)
      await expect(page.getByText(/OPD consultation · Dr Sample Rao/)).toBeVisible()
      await expect(page.getByRole('button', { name: 'Make it a visit' })).toHaveCount(2)
      // The step is in sight without moving the table sideways, on a narrow screen too.
      await expect(page.getByRole('button', { name: 'Make it a visit' }).first()).toBeInViewport({ ratio: 1 })
      expect(await cutOff(page)).toEqual([])
      await expect(page).toHaveScreenshot(`loose-consultations-${width}.png`)

      // The shared consultation: the desk says which doctor the patient saw.
      await page.getByRole('button', { name: 'Make it a visit' }).nth(1).click()
      const box = page.getByRole('dialog', { name: 'Make it a visit' })
      // The bill's time as the hospital's clock had it.
      await expect(box.getByText(/billed on 12 Nov 2026 at 11:05 AM with no visit/)).toBeVisible()
      await box.getByLabel(/^Doctor the patient saw/).selectOption({ label: 'Dr Sample Iyer' })
      await expect(box.getByRole('button', { name: 'Make it a visit' })).toBeEnabled()
      expect(await cutOff(page)).toEqual([])
      await page.mouse.move(0, 0)
      await expect(page).toHaveScreenshot(`make-visit-${width}.png`)
    })
  }
})

test.describe('the lab’s own order form', () => {
  for (const width of [1280, 660, 380]) {
    test(`a discount is typed beside each ticked test and package, at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await open(page, '/lab', 'Sample Lakshmi Devi')
      await installStripShown(page, width)
      await page.getByRole('button', { name: /New lab order$/ }).click()
      const form = page.locator('form.panel')
      await expect(form.getByRole('heading', { name: 'New lab order' })).toBeVisible()
      await form.getByRole('checkbox', { name: /^Sample Diabetes Check/ }).check()
      await form.getByRole('checkbox', { name: /^Lipid Profile/ }).check()
      await form.getByLabel('How many times Lipid Profile is done').fill('2')
      // The empty box says what it is for, and its words fit.
      await expect(form.getByLabel('Discount on Lipid Profile')).toHaveAttribute('placeholder', 'Disc. ₹')
      expect(await cutOff(page)).toEqual([])
      await form.getByLabel('Discount on Lipid Profile').fill('100')
      await form.getByLabel('Discount on Sample Diabetes Check').fill('50')
      // 2 × 450 − 100, and 700 − 50: each line says what came off, and the reason is asked once below the list.
      await expect(form.getByText('₹100 off')).toBeVisible()
      await expect(form.getByText('after ₹150 discount')).toBeVisible()
      await expect(form.getByPlaceholder('Why it is given')).toBeVisible()
      // Each row reads across: the name at the left, its amount at the right and never above it.
      const [tick, amount] = [await form.getByRole('checkbox', { name: /^Lipid Profile/ }).boundingBox(), await form.locator('.checklist-amount', { hasText: '₹800' }).boundingBox()]
      expect(amount!.x).toBeGreaterThan(tick!.x + 40)
      expect(amount!.y + amount!.height).toBeGreaterThan(tick!.y)
      expect(await cutOff(page)).toEqual([])
      await form.getByRole('button', { name: 'Create order' }).scrollIntoViewIfNeeded()
      // The pointer out of the way, so no box shows as hovered.
      await page.mouse.move(0, 0)
      await expect(page).toHaveScreenshot(`lab-order-discount-${width}.png`)
    })
  }
})

test.describe('the patient’s window at the front desk', () => {
  const tabOf = (page: Page, name: string) => page.getByRole('tab', { name, exact: true })

  test('opens from the name on a laptop: the bill beside the day’s bills, and a tab for each of the patient’s lists', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await open(page, '/front-desk', 'Sample Lakshmi Devi')
    // The day list itself on a laptop: one bar, a printer on each bill, More in the middle with its dot.
    await expect(page.getByRole('link', { name: 'Print bill B000031' })).toBeVisible()
    await expect(page).toHaveScreenshot('front-desk-1280.png')
    await page.getByRole('button', { name: 'Sample Lakshmi Devi', exact: true }).click()
    const box = page.getByRole('dialog', { name: 'Sample Lakshmi Devi' })
    await expect(box.getByText('B000033', { exact: true }).first()).toBeVisible()
    await expect(box.getByRole('button', { name: 'Collect ₹900' })).toBeVisible()
    await expect(box.getByRole('button', { name: 'Use ₹200 of the advance' })).toBeVisible()
    // The day's lines with the box that adds to them, and their summary, sit side by side.
    const [left, right] = [await box.locator('.work-side').boundingBox(), await box.locator('.day-part').boundingBox()]
    expect((right?.x ?? 0) - (left?.x ?? 0)).toBeGreaterThan(300)
    expect(await cutOff(page)).toEqual([])
    await expect(page).toHaveScreenshot('patient-window-1280.png')

    await tabOf(page, 'Bills').click()
    await expect(box.getByText('B000020')).toBeVisible()
    await tabOf(page, 'Payments').click()
    await expect(box.getByText('UPI 1234')).toBeVisible()
    await tabOf(page, 'Visits').click()
    await expect(box.getByText('Dr Sample Rao').first()).toBeVisible()
    await box.getByRole('button', { name: /^All/ }).click()
    await expect(box.getByText('Sample viral fever')).toBeVisible()
    await tabOf(page, 'Lab').click()
    await expect(box.getByText('L000041')).toBeVisible()
    await tabOf(page, 'Profile').click()
    await expect(box.getByRole('button', { name: /^Save/ })).toBeVisible()
    await expect(box.getByLabel(/^Mobile/).first()).toHaveValue('9000000001')
    expect(await cutOff(page)).toEqual([])
    await page.keyboard.press('Escape')
    await expect(box).toBeHidden()
  })

  test('a discount is typed on each line being added, a lab test too, and given on a line already billed from its own cell', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await open(page, '/front-desk', 'Sample Lakshmi Devi')
    await page.getByRole('button', { name: 'Sample Lakshmi Devi', exact: true }).click()
    const box = page.getByRole('dialog', { name: 'Sample Lakshmi Devi' })
    await expect(box.getByText('B000033', { exact: true }).first()).toBeVisible()

    // Adding: a lab test and a package have a box for rupees off, like a service; the reason is asked once below them.
    const find = box.getByLabel('Find a service or lab test to add')
    for (const words of ['Lipid', 'Diabetes', 'ECG']) {
      await find.fill(words)
      await find.press('Enter')
    }
    await box.getByLabel('Discount on Lipid Profile').fill('50')
    await box.getByLabel('Discount on Sample Diabetes Check').fill('100')
    await expect(box.getByLabel('Discount on ECG')).toBeVisible()
    await expect(box.getByText('after ₹150 discount')).toBeVisible()
    await expect(box.getByPlaceholder('Why it is given')).toBeVisible()
    expect(await cutOff(page)).toEqual([])
    await box.getByRole('button', { name: 'Save to the bill' }).scrollIntoViewIfNeeded()
    await expect(page).toHaveScreenshot('patient-window-add-discount-1280.png')

    // Billed already: the discount on a line shows as its amount, a line with none says Add; either opens a small window.
    await expect(box.getByRole('button', { name: 'Discount on Thyroid Profile (T3, T4, TSH): ₹50. Change it' })).toBeVisible()
    await box.getByRole('button', { name: 'Give a discount on Fasting Blood Sugar' }).click()
    const small = page.getByRole('dialog', { name: 'Discount on Fasting Blood Sugar' })
    await small.getByRole('button', { name: '%' }).click()
    await small.getByLabel('Discount on Fasting Blood Sugar in percent').fill('10')
    await expect(small.getByText('= ₹30')).toBeVisible()
    // The bill already says why it is discounted, so that is shown and not asked again.
    await expect(small.getByText('Discount on this bill: Staff or staff family · allowed by Dr Sample Rao')).toBeVisible()
    await expect(small.getByRole('button', { name: 'Save discount' })).toBeEnabled()
    expect(await cutOff(page)).toEqual([])
    await expect(page).toHaveScreenshot('line-discount-1280.png')
    // Escape asks before the typed discount is lost; the small window goes, the patient's window stays.
    await small.getByRole('button', { name: 'Cancel' }).click()
    await expect(small).toBeHidden()
    await expect(box).toBeVisible()
  })

  test('the discount window fits a 660px window', async ({ page }) => {
    await page.setViewportSize(NARROW)
    await open(page, '/front-desk', 'Sample Lakshmi Devi')
    await page.getByRole('button', { name: 'Sample Lakshmi Devi', exact: true }).click()
    const box = page.getByRole('dialog', { name: 'Sample Lakshmi Devi' })
    await box.getByRole('button', { name: 'Give a discount on Complete Blood Picture' }).click()
    const small = page.getByRole('dialog', { name: 'Discount on Complete Blood Picture' })
    await small.getByLabel('Discount on Complete Blood Picture in rupees').fill('40')
    await expect(small.getByText('₹260')).toBeVisible()
    expect(await cutOff(page)).toEqual([])
    await expect(page).toHaveScreenshot('line-discount-660.png')
  })

  test('fits a 660px window: the tabs stay in reach and the two parts stack', async ({ page }) => {
    await page.setViewportSize(NARROW)
    await open(page, '/front-desk', 'Sample Lakshmi Devi')
    await page.getByRole('button', { name: 'Sample Lakshmi Devi', exact: true }).click()
    const box = page.getByRole('dialog', { name: 'Sample Lakshmi Devi' })
    await expect(box.getByText('B000033', { exact: true }).first()).toBeVisible()
    const [left, right] = [await box.locator('.work-side').boundingBox(), await box.locator('.day-part').boundingBox()]
    expect(right?.y ?? 0).toBeGreaterThan((left?.y ?? 0) + 40)
    expect(await cutOff(page)).toEqual([])
    await tabOf(page, 'Visits').click()
    await expect(box.getByText('Dr Sample Rao').first()).toBeVisible()
    await expect(page).toHaveScreenshot('patient-window-660.png')
  })

  test('the top bar’s search at the front desk: a found patient is offered an appointment or a bill, and anyone else can be added', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await open(page, '/front-desk', 'Sample Lakshmi Devi')
    // On the front desk's screens the top bar's box finds patients only.
    const find = page.getByRole('searchbox', { name: 'Find a patient by name, mobile or patient ID' })
    await find.fill('Sample V')
    const results = page.locator('.topbar .picker')
    await expect(results.getByText('Sample Venkata Ramana Murthy')).toBeVisible()
    // Under the results: the person may not be on file yet.
    await expect(results.getByRole('button', { name: '+ Add “Sample V” as a new patient' })).toBeVisible()
    await expect(page).toHaveScreenshot('top-search-1280.png')

    await results.getByText('Sample Venkata Ramana Murthy').click()
    const box = page.getByRole('dialog', { name: 'Appointment or bill' })
    await expect(box.getByText('Sample Venkata Ramana Murthy')).toBeVisible()
    await expect(box.getByRole('button', { name: 'Book an appointment' })).toBeEnabled()
    expect(await cutOff(page)).toEqual([])
    await box.getByRole('button', { name: 'Make a bill' }).click()
    const visitBill = page.getByRole('dialog', { name: 'Sample Venkata Ramana Murthy' })
    await expect(visitBill.getByRole('tab', { name: 'Add bill' })).toBeVisible()
    // He has a visit today: the bill joins it, so a consultation here is that visit's own, of its doctor, and nothing else.
    await visitBill.getByLabel('Find a service or lab test to add').fill('consult')
    await expect(visitBill.locator('#charge-found').getByRole('option')).toHaveCount(1)
    await expect(visitBill.getByRole('button', { name: /^OPD consultation/ })).toContainText('For this visit to Dr Sample Rao')
    await visitBill.getByLabel('Find a service or lab test to add').fill('')
    await page.keyboard.press('Escape')
    await expect(visitBill).toBeHidden()

    // Someone with no visit today. A consultation is not a loose service on a bill: it is a consultation with a doctor,
    // at that doctor's fee, and choosing it opens the booking form with the doctor and the fee in place, so the visit is
    // on the day's list and in the doctor's queue.
    await find.fill('Sample Walk')
    await results.getByText('Sample Walk In').click()
    await page.getByRole('dialog', { name: 'Appointment or bill' }).getByRole('button', { name: 'Make a bill' }).click()
    const bill = page.getByRole('dialog', { name: 'Sample Walk In' })
    await bill.getByLabel('Find a service or lab test to add').fill('consult')
    await expect(bill.getByRole('button', { name: /Consultation · Dr Sample Rao/ })).toContainText('₹500')
    await expect(bill.getByRole('button', { name: /Consultation · Dr Sample Iyer/ })).toContainText('₹200')
    await expect(bill.locator('#charge-found').getByRole('option')).toHaveCount(2)
    expect(await cutOff(page)).toEqual([])
    await expect(page).toHaveScreenshot('bill-consultation-1280.png')
    await bill.getByRole('button', { name: /Consultation · Dr Sample Rao/ }).click()
    const form = page.getByRole('dialog', { name: 'New appointment' })
    await expect(form.getByText('Sample Walk In')).toBeVisible()
    await expect(form.getByLabel(/^Doctor/)).toHaveValue('2')
    // Only this doctor's own consultation is offered, already chosen with its price.
    await expect(form.getByLabel('Service')).toHaveValue('10')
    await expect(form.getByLabel('Service').locator('option')).toHaveCount(2)
    await expect(form.getByLabel(/^Unit price/)).toHaveValue('500')
    expect(await cutOff(page)).toEqual([])
    await expect(page).toHaveScreenshot('book-consultation-1280.png')
    await page.keyboard.press('Escape')

    // Not found: what was typed starts the new patient's details.
    await find.fill('Sample Newcomer')
    await results.getByRole('button', { name: '+ Add “Sample Newcomer” as a new patient' }).click()
    await expect(page.getByRole('dialog', { name: 'New patient' }).getByLabel(/^Name/)).toHaveValue('Sample Newcomer')
  })

  for (const width of [1280, 660]) {
    test(`a found patient is shown at a glance, and a review is booked in one press, at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await open(page, '/front-desk', 'Sample Lakshmi Devi')
      await installStripShown(page, width)
      await page.getByRole('searchbox', { name: 'Find a patient by name, mobile or patient ID' }).fill('Sample V')
      await page.locator('.topbar .picker').getByText('Sample Venkata Ramana Murthy').click()
      const box = page.getByRole('dialog', { name: 'Appointment or bill' })
      // Before a doctor is picked: a visit now is a free review with Dr Rao, who asked them back today; the last
      // visits; the money due and the advance held.
      await expect(box.getByText('Review (follow-up) with Dr Sample Rao: no charge.')).toBeVisible()
      await expect(box.getByText('Last visits (6 in all)')).toBeVisible()
      await expect(box.getByText('₹900 due')).toBeVisible()
      expect(await cutOff(page)).toEqual([])
      await page.mouse.move(0, 0)
      // The page behind the window may have moved by the height of the install strip (picking from the top search);
      // the picture is taken with it at its top.
      await page.evaluate(() => window.scrollTo(0, 0))
      await expect(page).toHaveScreenshot(`desk-brief-${width}.png`)

      // The review is booked from its line: the form opens with that doctor chosen, and says so.
      await box.getByRole('button', { name: 'Book with Dr Sample Rao' }).click()
      const form = page.getByRole('dialog', { name: 'New appointment' })
      await expect(form.getByLabel(/^Doctor/)).toHaveValue('2')
      await expect(form.getByText('Chosen', { exact: true })).toBeVisible()
      expect(await cutOff(page)).toEqual([])
      if (width === 1280) await expect(page).toHaveScreenshot('book-review-1280.png')
    })
  }

  test('the lab tests link shows how far the lab has got, and the time opens the appointment', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await open(page, '/front-desk', 'Sample Lakshmi Devi')
    await page.getByRole('button', { name: '3 lab tests' }).click()
    const lab = page.getByRole('dialog', { name: 'Lab tests for Sample Lakshmi Devi' })
    await expect(lab.getByText('Results to enter')).toBeVisible()
    await expect(lab.getByText('1 of 3 ready')).toBeVisible()
    expect(await cutOff(page)).toEqual([])
    await expect(page).toHaveScreenshot('lab-tests-window-1280.png')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '10:15 AM' }).click()
    await expect(page.getByRole('dialog', { name: 'Edit appointment' })).toBeVisible()
  })
})

test.describe('the top bar on a computer', () => {
  test('folds the modules into one button, shows the open module’s pages, and keeps pinned modules one press away', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await open(page, '/front-desk', 'Sample Lakshmi Devi')
    const bar = page.locator('.topbar')
    // The open module's own pages are in the top bar; there is no second bar of tabs under it.
    await expect(bar.getByRole('link', { name: 'Day list' })).toBeVisible()
    await expect(bar.getByRole('link', { name: 'All bills' })).toBeVisible()
    await expect(page.locator('.content .subnav')).toHaveCount(0)
    // The other modules are behind the button that names this one.
    const button = bar.getByRole('button', { name: /Front Desk/ })
    await expect(bar.getByRole('link', { name: 'Pharmacy', exact: true })).toHaveCount(0)
    await button.click()
    const tiles = page.getByRole('menu', { name: 'Modules' })
    await expect(tiles.getByRole('menuitem', { name: 'Pharmacy' })).toBeVisible()
    await expect(tiles.getByRole('menuitem', { name: 'Doctor' })).toBeVisible()
    expect(await cutOff(page)).toEqual([])
    await expect(page).toHaveScreenshot('module-menu-1280.png')

    // Pinned, a module stays on the bar for one press; the tile goes to its screen and the bar shows that module's pages.
    await tiles.getByRole('button', { name: 'Keep Pharmacy on the top bar' }).click()
    await page.keyboard.press('Escape')
    await expect(tiles).toBeHidden()
    await bar.getByRole('link', { name: 'Pharmacy', exact: true }).click()
    await expect(bar.getByRole('button', { name: /Pharmacy/ })).toBeVisible()
    await expect(bar.getByRole('button', { name: /^Inventory/ })).toBeVisible()
    // To do stays in sight on every screen.
    await expect(bar.getByRole('link', { name: /^To do/ })).toBeVisible()
  })

  test('the page’s own bar under it holds the day, stepped with its arrows, and the tools by name', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await open(page, '/front-desk', 'Sample Lakshmi Devi')
    const bar = page.locator('.page-bar')
    // The search and the statuses are in this bar, each status a sign with its count and its name for a tip, so the
    // card under it is all patients. The bar is one row on a laptop.
    await expect(bar.getByRole('searchbox', { name: /^Find in the day.s list by name, mobile or ID$/ })).toBeVisible()
    for (const status of ['All: 3', 'Booked: 1', 'Arrived: 1', 'Ongoing: 1', 'Reviewed: 0', 'Cancelled: 0']) await expect(bar.getByRole('button', { name: status, exact: true })).toHaveAttribute('title', status)
    expect((await bar.boundingBox())!.height).toBeLessThan(60)
    await expect(page.locator('.card .desk-bar')).toHaveCount(0)
    await bar.getByRole('button', { name: 'Arrived: 1' }).click()
    await expect(bar.getByRole('button', { name: 'Arrived: 1' })).toHaveAttribute('aria-pressed', 'true')
    await bar.getByRole('button', { name: 'All: 3' }).click()
    // Each tool is its sign with its name for a tip on a laptop, and has its name beside it on a wide screen.
    for (const tool of ['Refresh', 'Summary', 'Follow-ups', 'Patient queue']) await expect(bar.getByLabel(tool, { exact: true })).toBeVisible()
    await page.setViewportSize({ width: 1600, height: 800 })
    for (const tool of ['Refresh', 'Summary', 'Follow-ups', 'Patient queue']) await expect(bar.getByText(tool, { exact: true })).toBeVisible()
    await page.setViewportSize({ width: 1280, height: 800 })
    const day = bar.getByLabel('Day', { exact: true })
    await expect(day).toHaveValue('2026-11-30')
    await expect(bar.getByRole('button', { name: 'Today' })).toHaveCount(0)
    await bar.getByRole('button', { name: 'The day after' }).click()
    await expect(day).toHaveValue('2026-12-01')
    await bar.getByRole('button', { name: 'The day before' }).click()
    await bar.getByRole('button', { name: 'The day before' }).click()
    await expect(day).toHaveValue('2026-11-29')
    // Away from today, one press comes back.
    await bar.getByRole('button', { name: 'Today' }).click()
    await expect(day).toHaveValue('2026-11-30')
    expect(await cutOff(page)).toEqual([])
  })

  test('on a phone nothing changes: the tabs stay under the bar and the foot bar leads everywhere', async ({ page }) => {
    await page.setViewportSize({ width: 380, height: 760 })
    await open(page, '/front-desk', 'Sample Lakshmi Devi')
    await expect(page.locator('.content .subnav')).toHaveCount(1)
    await expect(page.locator('.module-button')).toHaveCount(0)
    await expect(page.locator('.bottom-bar')).toBeVisible()
  })
})

test.describe('on laptops', () => {
  for (const width of [1024, 1256, 1280, 1366, 1440]) {
    test(`at ${width}px nothing is cut off on the front desk, doctor, lab and inventory screens`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      for (const [path, ready] of [
        ['/front-desk', 'Sample Lakshmi Devi'],
        ['/doctor', 'Sample Venkata Ramana Murthy'],
        ['/lab', 'Sample Walk In'],
        ['/pharmacy/inventory', 'Paracetamol 650mg Tablet'],
      ]) {
        await open(page, path, ready)
        expect(await cutOff(page), path).toEqual([])
      }
    })
  }
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 380, height: 760 } })

  test('a tab row too wide for the screen shows an arrow that brings the rest in', async ({ page }) => {
    await open(page, '/doctor', 'Sample Venkata Ramana Murthy')
    const row = page.locator('.subnav-strip').first()
    const more = row.locator('.strip-arrow.after')
    await expect(more).toBeVisible()
    await expect(row.locator('.strip-arrow.before')).toHaveCount(0)
    await more.click()
    await expect(row.locator('.strip-arrow.before')).toBeVisible()
    const last = row.getByRole('link', { name: 'Medical reps' })
    await expect(last).toBeInViewport({ ratio: 1 })
    expect(await cutOff(page)).toEqual([])
  })
})

test.describe('the pharmacy inventory on a laptop', () => {
  /** Where the top bar ends, the sticky tools' top and foot, and the first column heading's top, as drawn now. */
  const places = (page: Page) =>
    page.evaluate(() => {
      const top = (selector: string) => (document.querySelector(selector) as HTMLElement).getBoundingClientRect()
      return { bar: top('.topbar').bottom, tools: top('.list-tools').top, toolsFoot: top('.list-tools').bottom, heading: top('.inventory-table thead th').top }
    })

  test('keeps its search, filters and column headings in sight while the list is read', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    await open(page, '/pharmacy/inventory', 'Paracetamol 650mg Tablet')
    await expect(page.locator('.inventory-table').locator('xpath=..')).toHaveClass(/grid-pane/)

    // The page first: the wheel over the list brings the list up to the tools.
    await page.mouse.move(640, 600)
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 200)
    await expect(page.locator('.grid-pane')).toHaveClass(/live/)
    let at = await places(page)
    expect(Math.abs(at.tools - at.bar)).toBeLessThanOrEqual(1)
    expect(at.heading).toBeGreaterThanOrEqual(at.toolsFoot - 1)

    // Then the rows scroll in their pane, and the headings stay just under the tools.
    const firstRow = page.locator('.inventory-table tbody tr').first()
    const before = (await firstRow.boundingBox())?.y ?? 0
    for (let i = 0; i < 4; i++) await page.mouse.wheel(0, 200)
    await expect.poll(async () => (await firstRow.boundingBox())?.y ?? 0).toBeLessThan(before - 100)
    at = await places(page)
    expect(Math.abs(at.tools - at.bar)).toBeLessThanOrEqual(1)
    expect(at.heading).toBeGreaterThanOrEqual(at.toolsFoot - 1)
    expect(at.heading).toBeLessThan(at.toolsFoot + 40)
    await expect(page.getByPlaceholder('Medicine, batch or drug inside')).toBeInViewport()
    await expect(page).toHaveScreenshot('inventory-1280-scrolled.png')
  })

  test('scrolls a wide table sideways with the medicine names held and the headings over their columns', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 720 })
    await open(page, '/pharmacy/inventory', 'Paracetamol 650mg Tablet')
    const pane = page.locator('.grid-pane')
    const wide = await pane.evaluate((el) => el.scrollWidth > el.clientWidth)
    test.skip(!wide, 'The table fits this window, so there is nothing to scroll sideways.')
    const columns = () =>
      page.evaluate(() => {
        const left = (selector: string) => (document.querySelector(selector) as HTMLElement).getBoundingClientRect().left
        return { name: left('.inventory-table tbody td.name'), nameHead: left('.inventory-table thead th'), expiry: left('.inventory-table tbody td.expiry'), expiryHead: left('.inventory-table thead th:nth-child(3)') }
      })
    const before = await columns()
    const moved = await pane.evaluate((el) => {
      el.scrollLeft = el.scrollWidth
      return el.scrollLeft
    })
    expect(moved).toBeGreaterThan(0)
    const after = await columns()
    expect(after.name).toBeCloseTo(before.name, 0)
    expect(after.nameHead).toBeCloseTo(before.nameHead, 0)
    expect(after.expiry).toBeCloseTo(before.expiry - moved, 0)
    expect(after.expiryHead).toBeCloseTo(after.expiry, 0)
  })
})

test.describe('a person’s own attendance', () => {
  /** Someone with a staff record of their own, in a hospital where staff mark their own attendance. */
  async function asStaff(page: Page, today: Record<string, unknown>) {
    await page.route('**/api/me', (route) => route.fulfill({ json: { ...user, abilities: { ...user.abilities, 'wf:self:view': true } } }))
    await page.route('**/api/workforce/me/today', (route) => route.fulfill({ json: { employee: { id: 5, name: 'Sample Admin' }, self_check_in: true, regular: false, here: true, open: null, done: [], ...today } }))
  }
  const inAt = { id: 9, employee_id: 5, work_date: '2026-11-30', check_in: '2026-11-30 09:05', check_out: null, state: 'open' }

  for (const width of [1280, 380]) {
    test(`is a small clock in the top bar on every screen, not a card on the page, at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await asStaff(page, { open: inAt })
      await open(page, '/doctor', 'Sample Lakshmi Devi')
      const clockButton = page.getByRole('button', { name: /^My attendance: Checked in at/ })
      await expect(clockButton).toBeVisible()
      expect((await clockButton.boundingBox())!.y).toBeLessThan(60)
      await expect(page.locator('.punch-card')).toHaveCount(0)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      await clockButton.click()
      await expect(page.getByRole('dialog').getByRole('button', { name: 'Check out' })).toBeVisible()
      await page.evaluate(() => window.scrollTo(0, 0))
      await expect(page).toHaveScreenshot(`attendance-clock-${width}.png`)
    })
  }

  test('someone not in yet is asked once on opening the app, and the clock asks too', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await asStaff(page, {})
    await open(page, '/doctor', 'Sample Lakshmi Devi')
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Check in now' })).toBeVisible()
    await page.getByRole('button', { name: 'Not now' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'My attendance: Not checked in' })).toBeVisible()
    await expect(page).toHaveScreenshot('attendance-not-in-1280.png')
  })
})

test.describe('the top search on the doctor’s screens', () => {
  for (const width of [1280, 380]) {
    test(`asks what to open for a found patient: the visit pad or the patient card, at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await open(page, '/doctor', 'Sample Lakshmi Devi')
      await page.getByRole('searchbox', { name: /^Find a patient by name, mobile or ID; or a bill/ }).fill('Sample Child')
      await page.locator('.patient-search .picker').getByRole('button', { name: /Sample Child Tester/ }).click()
      const asked = page.getByRole('dialog')
      await expect(asked.getByRole('button', { name: /^See now: open the visit pad/ })).toBeVisible()
      await expect(asked.getByRole('button', { name: /^Patient card/ })).toBeVisible()
      await page.evaluate(() => window.scrollTo(0, 0))
      await expect(page).toHaveScreenshot(`doctor-search-choice-${width}.png`)
    })
  }
})

test.describe('the doctor’s visit pad', () => {
  test('saves itself a few seconds after the doctor stops typing, and leaves what is on the screen alone', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    const sent: Record<string, unknown>[] = []
    await page.route('**/api/appointments/12/consultation', (route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      sent.push(route.request().postDataJSON())
      // The server keeps the words without the space typed last, as it does.
      return route.fulfill({ json: { ...padVisit, appointment: { ...padVisit.appointment, status: 'ongoing' }, consultation: { ...lastVisit, id: 99, completed_at: null, complaints: 'Fever', medicines: [] } } })
    })
    await open(page, '/visits/12', 'Sample Venkata Ramana Murthy')
    await page.getByLabel('Complaint 1', { exact: true }).pressSequentially('Fever ')
    await expect(page.locator('.pad-acts .save-state')).toHaveText('Not saved yet')
    await expect(page.locator('.pad-acts .save-state')).toHaveText(/^Saved /, { timeout: 8000 })
    expect(sent).toHaveLength(1)
    expect(sent[0].complaints).toBe('Fever ')
    // Nothing on the screen moved: the space typed last is still there to go on from, and no message came.
    await expect(page.getByLabel('Complaint 1', { exact: true })).toHaveValue('Fever ')
    await expect(page.getByText('Draft saved.')).toHaveCount(0)
    // The prescription can be looked at before the visit is ended: what is typed is saved first, then the print page is shown.
    await page.getByLabel('Complaint 2', { exact: true }).fill('Cough')
    await page.locator('.pad-acts').getByRole('button', { name: 'Preview' }).click()
    const look = page.getByRole('dialog')
    await expect(look.getByText('The prescription, as it will print')).toBeVisible()
    await expect(look.locator('iframe')).toHaveAttribute('src', /\/visits\/12\/print\?view=1/)
    expect(sent).toHaveLength(2)
    await expect(look.getByRole('button', { name: 'End consultation' })).toBeVisible()
    await look.getByRole('button', { name: 'Back to the pad' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })

  test('offers the doctor’s usual for a diagnosis, keeps today’s as the usual, and makes a complaint’s questions the doctor’s own', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    const lists = { complaints: [] as unknown[], diagnosis_sets: [{ diagnosis: 'Migraine, unspecified', tests_advised: null, advice: 'Do not miss meals\nSleep on time', medicines: [{ medicine: 'Sample Tablet 500mg', dose: '1 tablet', frequency: 'SOS', timing: 'After food', duration: '5 days', instructions: null }] }] as unknown[] }
    await page.route('**/api/doctor/library*', (route) => route.fulfill({ json: { ...padLibrary, pad_lists: lists } }))
    const kept: { complaints: { name: string; say: string[] }[]; diagnosis_sets: { diagnosis: string; medicines: unknown[] }[] }[] = []
    await page.route('**/api/doctor/pad-lists', (route) => {
      kept.push(route.request().postDataJSON())
      return route.fulfill({ json: { complaints: kept[kept.length - 1].complaints, diagnosis_sets: kept[kept.length - 1].diagnosis_sets } })
    })
    await open(page, '/visits/12', 'Sample Venkata Ramana Murthy')

    // A diagnosis with a usual: one press adds its medicines and advice.
    await page.getByLabel('Diagnosis 1', { exact: true }).fill('migr')
    await page.getByRole('option', { name: /G43\.9/ }).click()
    await expect(page.getByText('Your usual for Migraine, unspecified: 1 medicine · advice')).toBeVisible()
    await page.locator('.dx-set').getByRole('button', { name: 'Apply' }).click()
    await expect(page.getByLabel('Medicine 1', { exact: true })).toHaveValue('Sample Tablet 500mg')
    await expect(page.getByLabel('Advice 2', { exact: true })).toHaveValue('Sleep on time')

    // A diagnosis with none yet: today's can be kept as its usual.
    await page.getByLabel('Diagnosis 2', { exact: true }).fill('Tension headache')
    await page.getByRole('button', { name: 'Keep today’s tests, medicines and advice as my usual for “Tension headache”' }).click()
    await expect(page.getByText('Your usual for Tension headache: 1 medicine · advice')).toBeVisible()
    expect(kept[0].diagnosis_sets.map((one) => one.diagnosis)).toEqual(['Migraine, unspecified', 'Tension headache'])
    await page.getByLabel('Advice 1', { exact: true }).focus()
    await expect(page.locator('#pad-diagnosis')).toHaveScreenshot('visit-pad-diagnosis-usual-1280.png')
    await page.setViewportSize({ width: 380, height: 900 })
    expect(await page.evaluate(() => [...document.querySelectorAll('#pad-diagnosis *')].filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1).length)).toBe(0)
    await page.setViewportSize({ width: 1280, height: 900 })

    // A complaint's questions made the doctor's own: kept, and shown from then on.
    await page.getByLabel('Complaint 1', { exact: true }).fill('Headache')
    await page.getByLabel('About Headache').focus()
    await page.getByRole('button', { name: 'Make these my own' }).click()
    const mine = page.getByRole('dialog')
    await mine.getByLabel('The usual answers, one a line').fill('after screen time\nwith neck pain')
    await page.evaluate(() => window.scrollTo(0, 0))
    await expect(page).toHaveScreenshot('visit-pad-own-questions-1280.png')
    await mine.getByRole('button', { name: 'Save my questions' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(kept[1].complaints).toMatchObject([{ name: 'Headache', system: 'Nervous system', say: ['after screen time', 'with neck pain'] }])
    await page.getByLabel('About Headache').focus()
    await expect(page.getByRole('button', { name: 'after screen time', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Edit my questions' })).toBeVisible()
  })

  for (const width of [1280, 380]) {
    test(`has small tools beside each written part: the doctor’s kept texts, keep, clear, at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      const lists = { complaints: [] as unknown[], diagnosis_sets: [] as unknown[], part_texts: [{ part: 'advice', name: 'Diabetic diet', text: 'No sugar or sweets\nWalk for thirty minutes a day' }] }
      await page.route('**/api/doctor/library*', (route) => route.fulfill({ json: { ...padLibrary, pad_lists: lists } }))
      const sent: { part_texts: { part: string; name: string; text: string }[] }[] = []
      await page.route('**/api/doctor/pad-lists', (route) => {
        sent.push(route.request().postDataJSON())
        return route.fulfill({ json: { ...lists, part_texts: sent[sent.length - 1].part_texts } })
      })
      await open(page, '/visits/12', 'Sample Venkata Ramana Murthy')

      // A kept text goes in with one press, under what is already written.
      await page.getByLabel('Advice 1', { exact: true }).fill('Drink plenty of water')
      await page.getByRole('button', { name: 'Tools for Advice' }).click()
      const menu = page.getByRole('menu', { name: 'Tools for Advice' })
      await expect(menu).toHaveScreenshot(`visit-pad-part-tools-${width}.png`)
      await menu.getByRole('menuitem', { name: 'Diabetic diet' }).click()
      await expect(page.getByLabel('Advice 2', { exact: true })).toHaveValue('No sugar or sweets')
      await expect(page.getByLabel('Advice 3', { exact: true })).toHaveValue('Walk for thirty minutes a day')

      // What is written is kept under a name, for the next patient.
      await page.getByRole('button', { name: 'Tools for Assessment / plan' }).click()
      await expect(page.getByRole('menuitem', { name: /^Keep what is written/ })).toBeDisabled()
      await page.keyboard.press('Escape')
      await page.locator('#pad-assessment_plan textarea').fill('Home BP chart; review in a week')
      await page.getByRole('button', { name: 'Tools for Assessment / plan' }).click()
      await page.getByRole('menuitem', { name: /^Keep what is written/ }).click()
      await page.getByRole('dialog').getByLabel('Name it').fill('BP review')
      await page.getByRole('dialog').getByRole('button', { name: 'Keep it' }).click()
      await expect.poll(() => sent.length).toBe(1)
      expect(sent[0].part_texts).toContainEqual({ part: 'assessment_plan', name: 'BP review', text: 'Home BP chart; review in a week' })

      // Clearing a part asks first, and leaves the other parts alone.
      await page.getByRole('button', { name: 'Tools for Advice' }).click()
      await page.getByRole('menuitem', { name: 'Clear this part' }).click()
      await page.getByRole('dialog').getByRole('button', { name: 'Clear it' }).click()
      await expect(page.getByLabel('Advice 1', { exact: true })).toHaveValue('')
      await expect(page.locator('#pad-assessment_plan textarea')).toHaveValue('Home BP chart; review in a week')
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true)
    })
  }

  for (const width of [1280, 380]) {
    test(`lists each medicine with its form and what it comes to, and offers the doses of that form, at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.route('**/api/doctor/rx-quantities', (route) => route.fulfill({ json: (route.request().postDataJSON().lines as unknown[]).map(() => ({ quantity: 10, worked_out: '1 × 2 a day × 5 days' })) }))
      await open(page, '/visits/12', 'Sample Venkata Ramana Murthy')
      await page.getByLabel('Medicine 1', { exact: true }).fill('Sample 5mg Tablet')
      await page.getByLabel('Dose of medicine 1').fill('1 tablet')
      await page.getByLabel('Frequency of medicine 1').fill('1-0-1')
      await page.getByLabel('Duration of medicine 1').fill('5 days')
      await page.getByLabel('Medicine 2', { exact: true }).fill('Syp. Sample Cough')
      await page.getByLabel('Dose of medicine 2').focus()
      // A syrup is given in ml: its doses are offered, not tablets.
      const doses = page.getByRole('group', { name: 'Dose for medicine 2' })
      await expect(doses.getByRole('button', { name: '5 ml', exact: true })).toBeVisible()
      await expect(doses.getByRole('button', { name: '1 tablet' })).toHaveCount(0)
      const table = page.locator('#pad-prescription .rx')
      if (width > 860) {
        await expect(table.locator('.rx-line').nth(0).locator('.rx-type')).toHaveText('Tab')
        await expect(table.locator('.rx-line').nth(1).locator('.rx-type')).toHaveText('Syr')
        await expect(table.getByLabel('Medicine 1 comes to 10')).toBeVisible()
      } else {
        await expect(table.getByText('Tab · Comes to 10 · 1 × 2 a day × 5 days')).toBeVisible()
      }
      // The table stays inside the screen: on a phone each medicine is a small block.
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true)
      expect(await table.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
      await expect(table).toHaveScreenshot(`visit-pad-rx-table-${width}.png`)
    })
  }

  for (const width of [1280, 380]) {
    test(`shows the last visit of a patient seen before, and each medicine goes on, is changed or is stopped, at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.route('**/api/doctor/rx-quantities', (route) => route.fulfill({ json: (route.request().postDataJSON().lines as unknown[]).map(() => ({ quantity: 30, worked_out: '1 tablet 1-0-0 for 30 days = 30' })) }))
      await open(page, '/visits/12', 'Sample Venkata Ramana Murthy')
      const last = page.locator('.last-visit')
      await expect(last.locator('summary strong')).toHaveText('Last visit · 02 Nov')
      await expect(last.getByText('28 days ago')).toBeVisible()
      await expect(last.getByText('Essential hypertension')).toBeVisible()
      // Continue puts the medicine on today's list as it was given.
      await last.getByRole('group', { name: 'Amlodipine 5mg Tablet today' }).getByRole('button', { name: 'Continue' }).click()
      await expect(page.getByLabel('Medicine 1', { exact: true })).toHaveValue('Amlodipine 5mg Tablet')
      await expect(page.getByLabel('Duration of medicine 1')).toHaveValue('30 days')
      // The line says what it comes to, by the pharmacy counter's own rule.
      await expect(page.locator('.rx-qty')).toContainText('Comes to 30')
      // A test done outside has a box for when it is wanted by; the two are one line of the text.
      await page.getByLabel('Other test 1', { exact: true }).fill('2D echo')
      await page.getByLabel('By when of other test 1').fill('next visit')
      await expect(page.getByLabel('Other test 2', { exact: true })).toHaveValue('')
      // Stop keeps it off the list and says so in the advice, for the patient to read.
      await last.getByRole('group', { name: 'Pantoprazole 40mg Tablet today' }).getByRole('button', { name: 'Stop' }).click()
      await expect(page.getByLabel('Advice 1', { exact: true })).toHaveValue('Stop Pantoprazole 40mg Tablet')
      await expect(page.getByLabel('Medicine 2', { exact: true })).toHaveValue('')
      // Today's vitals are read against the last visit's.
      await page.getByLabel('Weight (kg)').fill('70')
      await page.getByLabel('BP systolic').fill('126')
      await expect(page.getByLabel('Change since the last visit')).toContainText('Weight ↑ 2 kg')
      await expect(page.getByLabel('Change since the last visit')).toContainText('BP sys ↓ 12')
      // On a phone saving and ending stay in reach at the foot, over the app's own bar; on a computer they are in the pad's bar.
      if (width < 700) {
        const foot = page.getByRole('group', { name: 'Save or end the visit' })
        await expect(foot.getByRole('button', { name: 'End consultation' })).toBeVisible()
        const at = (await foot.boundingBox())!
        const bar = (await page.locator('.bottom-bar').boundingBox())!
        expect(at.y + at.height).toBeLessThanOrEqual(bar.y + 1)
      } else await expect(page.getByRole('group', { name: 'Save or end the visit' })).toBeHidden()
      expect(await page.evaluate(() => [...document.querySelectorAll('.last-visit *')].filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1).length)).toBe(0)
      await page.evaluate(() => window.scrollTo(0, 0))
      await expect(page).toHaveScreenshot(`visit-pad-review-${width}.png`)
    })
  }

  for (const width of [1280, 380]) {
    test(`joins the day’s lab tests and pharmacy bills to the visit, and shows those of the earlier days at a review, at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      // The prescription of the 23rd was written on paper: the pad of that day is empty, the lab and the pharmacy are not.
      await page.route('**/api/appointments/12/day-records', (route) =>
        route.fulfill({
          json: {
            day: TODAY,
            lab: [{ id: 5, order_no: 'L00005', at: `${TODAY} 09:40`, from_pad: false, tests: [{ name: 'CBP', stage: 'reported', outside: false, abnormal: 1 }, { name: 'Fasting Blood Sugar', stage: 'collected', outside: false, abnormal: 0 }] }],
            pharmacy: [{ id: 9, bill_no: 'P00009', at: `${TODAY} 10:40`, from_prescription: false, medicines: [{ name: 'Sample Telmisartan 40mg Tablet', quantity: 30 }, { name: 'Sample Vitamin D3 60K Capsule', quantity: 4 }] }],
            earlier: [
              {
                day: '2026-11-23', doctors: ['Dr. Sample Lakshmi'], written: false,
                lab: [{ id: 4, order_no: 'L00004', at: '2026-11-23 09:10', from_pad: false, tests: [{ name: 'Serum Creatinine', stage: 'reported', outside: false, abnormal: 0 }] }],
                pharmacy: [{ id: 8, bill_no: 'P00008', at: '2026-11-23 11:00', from_prescription: false, medicines: [{ name: 'Sample Amlodipine 5mg Tablet', quantity: 14 }, { name: 'Sample Atorvastatin 10mg Tablet', quantity: 14 }] }],
              },
            ],
          },
        }),
      )
      await open(page, '/visits/12', 'Sample Venkata Ramana Murthy')
      // The earlier day, though nothing was written on the pad then; a medicine bought then goes on today's list by name.
      const earlier = page.locator('.pad-earlier')
      await expect(earlier.getByText('nothing written on the pad')).toBeVisible()
      await expect(earlier.getByText('7 days before')).toBeVisible()
      await expect(earlier.getByText('Serum Creatinine')).toBeVisible()
      await earlier.getByRole('button', { name: 'Continue Sample Amlodipine 5mg Tablet' }).click()
      await expect(page.getByLabel('Medicine 1', { exact: true })).toHaveValue('Sample Amlodipine 5mg Tablet')
      await expect(earlier.getByRole('button', { name: 'Continue Sample Amlodipine 5mg Tablet' })).toBeDisabled()
      // Today's tests are there by themselves; today's pharmacy medicines only when the doctor adds them.
      const lab = page.getByLabel('Tests at our lab today')
      await expect(lab.getByText('1 outside the normal range')).toBeVisible()
      await expect(lab.getByText('result awaited')).toBeVisible()
      const bought = page.getByLabel('Bought at our pharmacy today')
      await expect(page.getByLabel('Medicine 2', { exact: true })).toHaveValue('')
      await bought.getByRole('button', { name: 'Add Sample Telmisartan 40mg Tablet to the prescription' }).click()
      await expect(page.getByLabel('Medicine 2', { exact: true })).toHaveValue('Sample Telmisartan 40mg Tablet')
      await expect(bought.getByText('On the prescription')).toHaveCount(1)
      expect(await page.evaluate(() => [...document.querySelectorAll('.pad-earlier *, .pad-day *')].filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1).length)).toBe(0)
      await page.evaluate(() => window.scrollTo(0, 0))
      // The bar of parts slides sideways to the part in view for a moment after the page moves; it is left out of
      // this picture (the pictures of the whole pad show it).
      await expect(page).toHaveScreenshot(`visit-pad-day-records-top-${width}.png`, { mask: [page.locator('.pad-jump')] })
      await expect(earlier).toHaveScreenshot(`visit-pad-day-earlier-${width}.png`)
      await bought.scrollIntoViewIfNeeded()
      await expect(bought).toHaveScreenshot(`visit-pad-day-pharmacy-${width}.png`)
      await expect(lab).toHaveScreenshot(`visit-pad-day-lab-${width}.png`)
    })
  }

  for (const width of [1280, 380]) {
    test(`has its vitals, complaints, history and examination as small tables, and brings parts of the last visit over, at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await open(page, '/visits/12', 'Sample Venkata Ramana Murthy')
      await expect(page.getByText(/^Last visit, 02 Nov: 68 kg · BP 138\/86/)).toBeVisible()
      // The vitals are two short rows of small boxes.
      const tops = await page.locator('.vitals.two-rows input').evaluateAll((boxes) => boxes.map((box) => Math.round(box.getBoundingClientRect().top)))
      expect(tops).toHaveLength(8)
      expect(new Set(tops).size).toBe(width >= 1280 ? 2 : 3)
      expect(await page.evaluate(() => [...document.querySelectorAll('.content *')].filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1 && !el.closest('.table-wrap, .rx-table, table, .pad-jump')).map((el) => `${el.tagName}.${el.className}`).slice(0, 5))).toEqual([])
      // One part is brought over by the link under its box; nothing else is touched.
      await page.locator('#pad-complaints').getByRole('button', { name: /From last visit/ }).click()
      // Complaints are rows: the one brought over, and an empty row under it ready for the next, with no button to add it.
      await expect(page.getByLabel('Complaint 1', { exact: true })).toHaveValue('Giddiness on getting up, for one week')
      await expect(page.getByLabel('Complaint 2', { exact: true })).toHaveValue('')
      await page.getByLabel('Complaint 2', { exact: true }).fill('Headache')
      // The other boxes are pressed, not typed: each shows its usual answers, and a press goes on to the next box.
      await page.getByLabel('Frequency of complaint 2').focus()
      await page.getByRole('group', { name: 'Frequency of complaint 2' }).getByRole('button', { name: 'Daily' }).click()
      await page.getByRole('group', { name: 'Severity of complaint 2' }).getByRole('button', { name: 'Moderate' }).click()
      await page.getByRole('group', { name: 'Duration of complaint 2' }).getByRole('button', { name: '3 days' }).click()
      await expect(page.getByLabel('Severity of complaint 2')).toHaveValue('Moderate')
      // The cursor is in the next complaint's box now, and the hospital's list is under it, by system.
      await expect(page.getByLabel('Complaint 3', { exact: true })).toBeFocused()
      if (width >= 1280) {
        const list = page.getByRole('group', { name: 'Complaints by system' })
        await expect(list.getByText('Nervous system')).toBeVisible()
        await list.getByRole('button', { name: 'Palpitations' }).click()
      } else {
        // On a phone: the systems first, then the complaints of the one pressed.
        const list = page.getByRole('group', { name: 'Complaints, a system at a time' })
        await list.getByRole('button', { name: 'Heart' }).click()
        await list.getByRole('button', { name: 'Palpitations' }).click()
      }
      await expect(page.getByLabel('Complaint 3', { exact: true })).toHaveValue('Palpitations')
      await page.getByLabel('Complaint 3', { exact: true }).fill('')
      // No chips of suggestions under the complaints: what was written before is offered while typing.
      await expect(page.locator('#pad-complaints .phrase-chips')).toHaveCount(0)
      // Each complaint has its own line of history, with what to ask and the usual answers to press.
      // No date column: the duration says since when.
      await expect(page.getByLabel('Since of complaint 1')).toHaveCount(0)
      // The complaint is in the hospital's list, so its own questions are offered.
      await page.getByLabel('About Headache').focus()
      await expect(page.getByText(/^Ask: Where\? What kind\? How long does it last\?/)).toBeVisible()
      await page.getByRole('button', { name: 'throbbing', exact: true }).click()
      await page.getByRole('button', { name: 'relieved by sleep', exact: true }).click()
      await expect(page.getByLabel('About Headache')).toHaveValue('throbbing, relieved by sleep')
      // The diagnosis and its ICD-10 code are one box: typing searches the list, and choosing writes both.
      await page.getByLabel('Diagnosis 1', { exact: true }).fill('migr')
      await page.getByRole('option', { name: /G43\.9/ }).click()
      await expect(page.getByLabel('Diagnosis 1', { exact: true })).toHaveValue('Migraine, unspecified')
      await expect(page.locator('#pad-diagnosis .dx-code')).toHaveText(/G43\.9/)
      await expect(page.getByLabel('Add an ICD-10 diagnosis code')).toHaveCount(0)
      // The past history is small boxes, and the systemic examination a system a row, all normal in one press.
      // The past history is the patient's own record: an entry is kept there at once, and shows as a tag.
      await page.route('**/api/patients/2/health', (route) =>
        route.request().method() === 'POST'
          ? route.fulfill({ json: { patient_id: 2, allergies: null, sections: [{ kind: 'habit', label: 'Habits', items: [{ id: 5, kind: 'habit', title: route.request().postDataJSON().title, detail: null, since: null, is_active: true, ended_on: null }] }] } })
          : route.fallback(),
      )
      await page.getByLabel('Add to personal history').focus()
      await page.getByRole('button', { name: 'Non-smoker', exact: true }).click()
      await expect(page.locator('.past-item', { hasText: 'Non-smoker' })).toBeVisible()
      await expect(page.getByText('Past history · kept on the patient’s record')).toBeVisible()
      await page.getByRole('button', { name: '✓ No abnormality in any' }).click()
      await expect(page.getByLabel('Cardiovascular examination')).toHaveValue('NAD')
      await page.getByLabel('Respiratory examination').fill('Bilateral wheeze')
      await expect(page.getByLabel('Complaint 3', { exact: true })).toHaveValue('')
      await expect(page.locator('#pad-complaints').getByRole('button', { name: /From last visit/ })).toHaveCount(0)
      // The medicines and the results the same: one empty row, and nothing to press to get it.
      await expect(page.getByLabel('Medicine 1', { exact: true })).toHaveValue('')
      await expect(page.getByRole('button', { name: /Add medicine|Add a result/ })).toHaveCount(0)
      await page.getByLabel('Medicine 1', { exact: true }).fill('Paracetamol 650mg Tablet')
      await expect(page.getByLabel('Medicine 2', { exact: true })).toHaveValue('')
      await page.getByLabel('Medicine 1', { exact: true }).fill('')
      await page.getByLabel('Complaint 1', { exact: true }).focus()
      // On a phone the picture is of the vitals; on a computer, of the top of the pad.
      if (width < 700) await page.locator('#pad-vitals').scrollIntoViewIfNeeded()
      else {
        await page.evaluate(() => window.scrollTo(0, 0))
        // The bar of parts marks the part in view a moment after the page has moved: the picture waits for it.
        await expect(page.locator('.pad-jump .here')).toHaveText('Notes')
      }
      await expect(page).toHaveScreenshot(`visit-pad-${width}.png`)
      if (width >= 1280) {
        // The pad's bar is one row across the whole screen, and the pad under it has the whole width: no panel beside it.
        const bar = page.locator('.pad-top')
        expect((await bar.boundingBox())!.height).toBeLessThan(56)
        expect((await page.locator('.pad-head').boundingBox())!.width).toBeGreaterThan(width - 20)
        expect((await page.locator('#pad-complaints').boundingBox())!.width).toBeGreaterThan(1100)
        // Each part's name is down the left, beside what is written.
        await expect(page.locator('#pad-complaints .pad-label')).toHaveText('Complaints')
      }
      await expect(page.locator('aside.panel')).toHaveCount(0)
      // The health summary, lab results and past visits are a window opened from the bar.
      await page.getByRole('button', { name: 'Health summary' }).click()
      const summary = page.getByRole('dialog')
      await expect(summary.getByRole('heading', { name: 'Past visits' })).toBeVisible()
      await expect(summary.getByRole('heading', { name: 'Lab results' })).toBeVisible()
      await page.evaluate(() => window.scrollTo(0, 0))
      await expect(page).toHaveScreenshot(`visit-pad-summary-${width}.png`)
      await summary.getByRole('button', { name: 'Close' }).click()
      // The next visit is pressed, and says the day it comes to. Advice is rows too.
      await page.getByRole('group', { name: 'Next visit after' }).getByRole('button', { name: '1 week' }).click()
      await expect(page.getByLabel('Next visit date')).toHaveValue('2026-12-07')
      await expect(page.getByText('Monday, 07 Dec 2026')).toBeVisible()
      await page.getByLabel('Advice 1', { exact: true }).fill('Plenty of fluids')
      await expect(page.getByLabel('Advice 2', { exact: true })).toHaveValue('')
      // The rest in one press: only the empty parts are filled, the medicines too.
      await page.getByRole('button', { name: /Fill the empty parts from the last visit/ }).click()
      await expect(page.getByLabel('Diagnosis 1', { exact: true })).toHaveValue('Migraine, unspecified')
      await expect(page.getByLabel('Complaint 1', { exact: true })).toHaveValue('Giddiness on getting up, for one week')
      await expect(page.getByLabel('Duration of complaint 2')).toHaveValue('3 days')
      // Bringing the last visit over fills only what is empty: the history and findings written here stay as they are.
      await expect(page.getByLabel('About Headache')).toHaveValue('throbbing, relieved by sleep')
      await expect(page.getByLabel('Respiratory examination')).toHaveValue('Bilateral wheeze')
    })
  }
})

test.describe('the lab’s list and its results window', () => {
  for (const width of [1280, 380]) {
    test(`has its tools in the bar under the top bar, and results open in a window over the list, at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.route('**/api/lab/orders/42', (route) => route.fulfill({ json: { ...reportedOrder, id: 42, order_no: 'L000042' } }))
      await page.route('**/api/lab/settings', (route) => route.fulfill({ json: labSettings }))
      await open(page, '/lab', 'Sample Lakshmi Devi')
      await installStripShown(page, width)
      if (width > 768) {
        // Day, search, what the orders wait for and the new order are one row in the page's own bar.
        const bar = page.locator('.page-bar.lab-bar')
        await expect(bar.getByRole('button', { name: /New lab order$/ })).toBeVisible()
        await expect(bar.getByRole('group', { name: 'What the order is waiting for' })).toBeVisible()
        const tops = await bar.locator('> *').evaluateAll((parts) => parts.filter((part) => getComputedStyle(part).display !== 'none').map((part) => Math.round(part.getBoundingClientRect().top + part.getBoundingClientRect().height / 2)))
        expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(8)
        await expect(page).toHaveScreenshot(`lab-list-${width}.png`)
      }
      await page.getByRole('button', { name: 'Enter results' }).click()
      const results = page.getByRole('dialog')
      await expect(results.getByRole('heading', { name: 'Results · L000042' })).toBeVisible()
      await expect(results.getByText('Complete Blood Picture').first()).toBeVisible()
      // The list behind is not squeezed into cards beside a panel any more.
      await expect(page.locator('.lab-list.beside-panel')).toHaveCount(0)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true)
      await expect(results).toHaveScreenshot(`lab-results-window-${width}.png`)
      // Nothing typed: Close closes at once.
      await results.getByRole('button', { name: 'Close' }).click()
      await expect(page.getByRole('dialog')).toHaveCount(0)
    })
  }
})

test.describe('the printed lab report', () => {
  test('reads result first: results dark and bold, units and intervals small and grey, tests in bars under their department', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 1200 })
    await page.route('**/api/lab/orders/43', (route) => route.fulfill({ json: reportedOrder }))
    await page.route('**/api/users/*/s*', (route) => route.fulfill({ status: 404, json: {} }))
    let settings: Record<string, unknown> = labSettings
    await page.route('**/api/lab/settings', (route) => route.fulfill({ json: settings }))
    // Opened to be looked at: the print window does not open by itself.
    let printed = 0
    await page.exposeFunction('notePrint', () => (printed += 1))
    await page.addInitScript(() => (window.print = () => void (window as unknown as { notePrint: () => void }).notePrint()))
    await open(page, '/lab/orders/43/print?view=1', 'Sample Venkata Ramana Murthy')
    const report = page.locator('.lab-report')
    await expect(report.getByText('Haematology', { exact: true })).toBeVisible()
    const row = report.getByRole('row', { name: /^Haemoglobin/ })
    await expect(row.locator('td.result')).toContainText('10.9')
    await expect(row.locator('td.result .flag')).toHaveText('▼ L')
    // The result is heavier and larger than its unit and its interval, and red when the lab prints in red.
    const look = async () => row.evaluate((tr) => { const of = (sel: string) => getComputedStyle(tr.querySelector(sel)!); return { weight: Number(of('td.result').fontWeight), size: parseFloat(of('td.result').fontSize), ref: parseFloat(of('td.lab-ref').fontSize), unit: parseFloat(of('td.lab-unit').fontSize), colour: of('td.result').color } })
    const red = await look()
    expect(red.weight).toBeGreaterThanOrEqual(700)
    expect(red.size).toBeGreaterThan(red.ref + 2)
    expect(red.unit).toBe(red.ref)
    expect(red.colour).toBe('rgb(179, 20, 12)')
    await expect(page).toHaveTitle(/^Lab report - .*Sample Venkata Ramana Murthy - /)
    await expect(page).toHaveScreenshot('lab-report-print-900.png', { fullPage: true })
    await page.waitForTimeout(1000)
    expect(printed).toBe(0)

    // Lab → Preferences, "Print abnormal results in red" off: bold black, for a black-and-white printer.
    settings = { ...labSettings, abnormal_in_red: false }
    await open(page, '/lab/orders/43/print?view=1', 'Sample Venkata Ramana Murthy')
    const black = await look()
    expect(black.colour).toBe('rgb(0, 0, 0)')
    expect(black.weight).toBeGreaterThanOrEqual(700)
    await expect(page.getByText('Results outside the reference interval are in bold: ▲ H = above it, ▼ L = below it.')).toBeVisible()
  })
})

test.describe('a lab order that is ready', () => {
  test('prints from its row in the list, and its window says how many values are outside the range', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.route(/\/api\/lab\/orders(\?.*)?$/, (route) => (route.request().method() === 'GET' ? route.fulfill({ json: [reportedOrder] }) : route.fallback()))
    await page.route('**/api/lab/orders/43', (route) => route.fulfill({ json: reportedOrder }))
    let settings: Record<string, unknown> = labSettings
    await page.route('**/api/lab/settings', (route) => route.fulfill({ json: settings }))
    await open(page, '/lab', 'Sample Venkata Ramana Murthy')
    const row = page.getByRole('row', { name: /L000043/ })
    await expect(row.getByRole('link', { name: 'Print the report of Sample Venkata Ramana Murthy' })).toHaveAttribute('href', '/lab/orders/43/print')
    // Each ready test has a small print sign of its own: the report of that test alone.
    const one = row.getByRole('link', { name: 'Print Fasting Blood Sugar alone' })
    await expect(one).toHaveAttribute('href', new RegExp(`^/lab/orders/43/print\\?items=${reportedOrder.items.find((i) => i.test_name === 'Fasting Blood Sugar')!.id}$`))
    await expect(row.locator('.test-print')).toHaveCount(reportedOrder.items.length)
    await expect(row).toHaveScreenshot('lab-ready-row-1280.png')
    await row.getByRole('button', { name: 'View / print' }).click()
    const results = page.getByRole('dialog')
    await expect(results.locator('.lab-test header .test-print')).toHaveCount(reportedOrder.items.length)
    // The blood picture has five values outside their ranges; the liver test one.
    await expect(results.locator('.lab-out-count').first()).toHaveText(/5 outside the range/)
    await results.getByRole('button', { name: 'Close' }).click()

    // Where the lab prints only once the bill is paid, a row with money due has no Print.
    settings = { ...labSettings, allow_print_without_payment: false }
    await page.route(/\/api\/lab\/orders(\?.*)?$/, (route) => (route.request().method() === 'GET' ? route.fulfill({ json: [{ ...reportedOrder, bill: { ...reportedOrder.bill, paid: 0, due: 1500 } }] }) : route.fallback()))
    await open(page, '/lab', 'Sample Venkata Ramana Murthy')
    await expect(page.getByRole('row', { name: /L000043/ }).getByRole('button', { name: 'View / print' })).toBeVisible()
    await expect(page.getByRole('link', { name: /^Print the report/ })).toHaveCount(0)
    await expect(page.locator('.test-print')).toHaveCount(0)
  })
})

test.describe('the lab report on its A4 sheet', () => {
  test('a report a few lines over one sheet is set in smaller letters in print; a much longer one runs on at its own size', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 1200 })
    await page.addInitScript(() => (window.print = () => undefined))
    await page.route('**/api/lab/orders/43', (route) => route.fulfill({ json: reportedOrder }))
    await page.route('**/api/lab/settings', (route) => route.fulfill({ json: labSettings }))
    await page.route('**/api/users/*/s*', (route) => route.fulfill({ status: 404, json: {} }))
    const fit = () => page.evaluate(() => document.documentElement.style.getPropertyValue('--lab-fit'))
    // Three tests: a little more than a sheet.
    await open(page, '/lab/orders/43/print?view=1&items=61,62,63', 'Sample Venkata Ramana Murthy')
    await expect.poll(async () => Number(await fit())).toBeGreaterThanOrEqual(0.8)
    expect(Number(await fit())).toBeLessThan(1)
    // The paper is A4, whatever the printer's own default.
    expect(await page.locator('.lab-report style').first().textContent()).toContain('size: A4')
    // On the screen nothing is smaller; in print the letters are.
    const size = () => page.locator('.lab-report td.result').first().evaluate((td) => parseFloat(getComputedStyle(td).fontSize))
    const onScreen = await size()
    await page.emulateMedia({ media: 'print' })
    expect(await size()).toBeLessThan(onScreen)
    await page.emulateMedia({ media: 'screen' })
    // All four tests are a sheet and a half: left at their own size, on two sheets.
    await open(page, '/lab/orders/43/print?view=1', 'Sample Venkata Ramana Murthy')
    await expect(page.locator('.lab-report td.result').first()).toBeVisible()
    await page.waitForTimeout(300)
    expect(await fit()).toBe('')
  })
})

test.describe('a bill of only what was added since the last print', () => {
  // The morning's consultation and two tests were given on paper; the thyroid profile was added in the evening.
  const evening = { ...dayBills, bills: dayBills.bills.map((b) => ({ ...b, items: b.items.map((item) => ({ ...item, added_at: `${TODAY} 09:55`, printed_at: item.id === 4 ? null : `${TODAY} 10:15` })) })) }

  test('is offered in the patient’s window beside the print of everything, and prints those lines alone', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.route('**/api/front-desk/day-bills*', (route) => route.fulfill({ json: evening }))
    await open(page, '/front-desk', 'Sample Lakshmi Devi')
    await page.getByRole('button', { name: 'Sample Lakshmi Devi', exact: true }).click()
    const box = page.getByRole('dialog', { name: 'Sample Lakshmi Devi' })
    const added = box.getByRole('link', { name: 'Print added only (1)' })
    await expect(added).toHaveAttribute('href', `/front-desk/patients/1/bills/${TODAY}/print?items=4`)
    await expect(added).toHaveAttribute('title', /Thyroid Profile/)
    await expect(box.getByRole('link', { name: 'Print all together' })).toHaveAttribute('href', `/front-desk/patients/1/bills/${TODAY}/print`)
    await expect(box.locator('.day-part-head')).toHaveScreenshot('day-print-added-only-1280.png')

    // The sheet: the added line alone, what it comes to, and where the whole day stands.
    await open(page, `/front-desk/patients/1/bills/${TODAY}/print?items=4&view=1`, 'Bill for added services')
    await expect(page.getByText('Thyroid Profile (T3, T4, TSH)')).toBeVisible()
    await expect(page.getByText('Complete Blood Picture')).toHaveCount(0)
    await expect(page.getByText('Consultation')).toHaveCount(0)
    await expect(page.locator('.receipt')).toHaveScreenshot('bill-added-only-1280.png')
  })

  test('printing a sheet notes its lines as given; only looking at it does not', async ({ page }) => {
    await page.addInitScript(() => { window.print = () => undefined })
    await page.route('**/api/front-desk/day-bills*', (route) => route.fulfill({ json: evening }))
    const noted: unknown[] = []
    await page.route('**/api/front-desk/bill-items/printed', (route) => {
      noted.push(route.request().postDataJSON())
      return route.fulfill({ json: { marked: 1 } })
    })
    await open(page, `/front-desk/patients/1/bills/${TODAY}/print?items=4&view=1`, 'Bill for added services')
    await page.waitForTimeout(500)
    expect(noted).toEqual([])
    await open(page, `/front-desk/patients/1/bills/${TODAY}/print?items=4`, 'Bill for added services')
    await expect.poll(() => noted).toEqual([{ patient_id: 1, item_ids: [4] }])
  })

  test('each service line has a print sign for a bill of that service alone', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await open(page, '/front-desk', 'Sample Lakshmi Devi')
    await page.getByRole('button', { name: 'Sample Lakshmi Devi', exact: true }).click()
    const box = page.getByRole('dialog', { name: 'Sample Lakshmi Devi' })
    const sign = box.getByRole('link', { name: 'Print Thyroid Profile (T3, T4, TSH) alone' })
    await expect(sign).toHaveAttribute('href', `/front-desk/patients/1/bills/${TODAY}/print?items=4&one=1`)
    await expect(box.locator('.day-lines')).toHaveScreenshot('day-lines-print-signs-1280.png')

    await open(page, `/front-desk/patients/1/bills/${TODAY}/print?items=4&one=1&view=1`, 'Thyroid Profile (T3, T4, TSH)')
    await expect(page.getByRole('heading', { name: 'Bill', exact: true })).toBeVisible()
    await expect(page.getByText('Complete Blood Picture')).toHaveCount(0)
    await expect(page.getByText('Balance due')).toHaveCount(0)
    await expect(page.locator('.receipt')).toHaveScreenshot('bill-one-service-1280.png')
  })

  test('is not offered when nothing was printed yet, or when everything was', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await open(page, '/front-desk', 'Sample Lakshmi Devi')
    await page.getByRole('button', { name: 'Sample Lakshmi Devi', exact: true }).click()
    const box = page.getByRole('dialog', { name: 'Sample Lakshmi Devi' })
    await expect(box.getByRole('link', { name: 'Print all 2' })).toBeVisible()
    await expect(box.getByRole('link', { name: /Print added only/ })).toHaveCount(0)
  })
})

test.describe('an inpatient who has left: the bill of what was added, and closing the case', () => {
  // A made-up stay: the bill was printed on the second morning, then an ECG and a dressing were added; the patient went
  // home the next day and the bills are not final yet.
  const charge = (id: number, description: string, category: string, amount: number, printed_at: string | null, charged_on = '2026-11-28') => ({
    id, description, category, charged_on, quantity: 1, unit_price: amount, discount: 0, amount, remarks: null, printed_at, creator: { id: 1, name: 'Sample Desk' },
  })
  const stay = {
    id: 7, ipd_no: 'IP00007', status: 'discharged', admitted_at: '2026-11-27 18:00', discharged_at: '2026-11-29 11:00', reason: 'Fever for evaluation',
    attendant_name: 'Sample Ramesh', attendant_phone: '9000000001', discharge_summary: null, bill_approved_at: null, bill_approver: null, is_mlc: false,
    total: 3100, discount: 0, net: 3100, paid: 2500, due: 600, bed_charges_auto: false, auto_bed_charge: false, is_day_care: false,
    patient: { id: 1, uhid: 'PH000001', name: 'Sample Lakshmi Devi', title: 'Mrs', gender: 'female', age: 54, age_label: '54y', mobile: '9000000000', address: 'Sample street', city: 'Sampleville', blood_group: null, allergies: null },
    doctor: { id: 3, name: 'Dr Sample Rao', signature_text: null }, bed: null, payer: null,
    charges: [
      charge(1, 'Bed charges, General Ward', 'Bed', 1600, '2026-11-28 09:10:00'),
      charge(2, 'Doctor visit', 'Consultation', 1000, '2026-11-28 09:10:00'),
      charge(3, 'ECG', 'Investigation', 300, null, '2026-11-28'),
      charge(4, 'Dressing', 'Procedure', 200, null, '2026-11-29'),
    ],
    bills: [], bed_stays: [], deleted_charges: [], papers: null, advised: null,
    payments: [{ id: 1, type: 'advance', amount: 2500, mode: 'cash', reference: null, remarks: null, paid_on: '2026-11-27', created_at: '2026-11-27 18:10', receiver: { id: 1, name: 'Sample Desk' } }],
  }
  const serve = async (page: Page, unpaid: unknown[] = []) => {
    await page.route('**/api/ipd/admissions/7/outstanding', (route) => route.fulfill({ json: unpaid }))
    await page.route(/\/api\/ipd\/admissions\/7(\?.*)?$/, (route) => route.fulfill({ json: stay }))
  }

  test('the case shows the steps left, and offers a bill of only what was added', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await serve(page, [{ type: 'bill', id: 4, label: 'Front desk bill B00004', category: 'OPD', date: '2026-11-28', due: 150 }])
    await open(page, '/ipd/7?tab=bill', 'Closing the case')
    await expect(page.getByRole('link', { name: 'Print added only (2)' })).toHaveAttribute('href', '/ipd/7/print?show=added')
    await expect(page.locator('.case-head-actions').getByText('Bills open')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Finalise the bills and close the case' })).toBeVisible()
    await expect(page.locator('.case-head-actions')).toHaveScreenshot('ipd-case-head-bills-open-1280.png')
    await expect(page.locator('.close-steps')).toHaveScreenshot('ipd-close-steps-1280.png')
  })

  test('the bill of what was added prints those charges alone, with where the stay stands', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.addInitScript(() => { window.print = () => window.dispatchEvent(new Event('beforeprint')) })
    await serve(page)
    const noted: unknown[] = []
    await page.route('**/api/ipd/admissions/7/charges/printed', (route) => {
      noted.push(route.request().postDataJSON())
      return route.fulfill({ json: { marked: 2 } })
    })
    await open(page, '/ipd/7/print?show=added', 'Bill for added services')
    const sheet = page.locator('section[data-sheet]')
    await expect(sheet).toHaveCount(1)
    await expect(sheet.getByText('ECG')).toBeVisible()
    await expect(sheet.getByText('Doctor visit')).toHaveCount(0)
    await expect(sheet).toHaveScreenshot('ipd-bill-added-only-1280.png')
    // Looking notes nothing; pressing Print notes the two charges as given.
    expect(noted).toEqual([])
    await page.getByRole('button', { name: 'Print', exact: true }).click()
    await expect.poll(() => noted).toEqual([{ charge_ids: [3, 4] }])
  })
})

test.describe('the To do screen', () => {
  for (const width of [1256, 380]) {
    test(`has its parts and its list or cards choice in the bar, and shows one part at a time when asked, at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await open(page, '/todo', 'Ring the oxygen supplier')
      await installStripShown(page, width)
      const parts = page.getByRole('group', { name: 'Part of the list' })
      // The waiting work is short rows to begin with: every row is there, each a way to its record.
      await expect(page.locator('.todo-cards.as-rows').first()).toBeVisible()
      await expect(page.locator('.todo-group').filter({ hasText: 'Lab' }).locator('li.todo-card')).toHaveCount(15)
      if (width > 768) {
        // One bar, one row, nothing off the screen.
        const bar = page.locator('.page-bar')
        await expect(bar).toHaveCount(1)
        const tops = await bar.locator('> *').evaluateAll((all) => all.filter((el) => el.getBoundingClientRect().width > 0).map((el) => Math.round(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2)))
        expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(10)
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true)
      await expect(page).toHaveScreenshot(`todo-list-${width}.png`)

      // One part at a time: the lab's work alone, then the person's own tasks alone.
      await parts.getByRole('button', { name: /^Lab/ }).click()
      await expect(page.getByRole('heading', { name: 'Your tasks' })).toHaveCount(0)
      await expect(page.locator('.todo-group')).toHaveCount(1)
      await parts.getByRole('button', { name: /^My tasks/ }).click()
      await expect(page.getByRole('heading', { name: 'Your tasks' })).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Waiting for you' })).toHaveCount(0)
      await parts.getByRole('button', { name: /^All/ }).click()

      // As cards a long part starts with its first eight, and is kept that way when the screen is opened again.
      await page.getByRole('group', { name: 'Show the waiting work as' }).getByRole('button', { name: 'Cards' }).click()
      const lab = page.locator('.todo-group').filter({ hasText: 'Lab' })
      await expect(lab.locator('li.todo-card')).toHaveCount(8)
      await lab.getByRole('button', { name: 'Show all 15 in Lab' }).click()
      await expect(lab.locator('li.todo-card')).toHaveCount(15)
      await page.reload()
      await expect(page.locator('.todo-cards').first()).toBeVisible()
      await expect(page.locator('.todo-cards.as-rows')).toHaveCount(0)
    })
  }
})

test.describe('the pharmacy’s menus in the top bar', () => {
  test('a press on a group goes to its main page, and its list stays open while the pointer moves down into it', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/pharmacy/bills')
    const menu = page.getByRole('navigation', { name: 'Pharmacy pages' })
    await expect(menu.getByRole('button', { name: /^Billing/ })).toBeVisible()
    // Each group's name is a way to its main page.
    for (const [group, address] of [['Inventory', '/pharmacy/inventory'], ['Purchases', '/pharmacy/purchases'], ['Billing', '/pharmacy'], ['Manager', '/pharmacy/manager']] as const) {
      await menu.getByRole('button', { name: new RegExp(`^${group}`) }).click()
      await expect(page).toHaveURL(new RegExp(`${address}$`))
      await expect(page.getByRole('menu')).toHaveCount(0)
    }
    // (The sample server has nothing for the manager's own page; the menus are tried from a page it can draw.)
    await page.goto('/pharmacy/bills')
    await page.mouse.move(640, 600)

    // The list opens as the pointer comes over the name, and is still there after a slow move across the gap under it.
    const name = menu.getByRole('button', { name: /^Purchases/ })
    const at = (await name.boundingBox())!
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
    const list = page.getByRole('menu')
    await expect(list.getByRole('menuitem', { name: 'Stockists' })).toBeVisible()
    const first = (await list.getByRole('menuitem', { name: 'Stockists' }).boundingBox())!
    // Step by step down the gap, then sideways along the list: it never closes on the way.
    for (let y = at.y + at.height / 2; y < first.y + first.height / 2; y += 3) {
      await page.mouse.move(at.x + at.width / 2, y)
      await page.waitForTimeout(25)
    }
    await expect(list.getByRole('menuitem', { name: 'Stockists' })).toBeVisible()
    await expect(menu).toHaveScreenshot('pharmacy-menu-open-1280.png')
    await list.getByRole('menuitem', { name: 'Stockists' }).click()
    await expect(page).toHaveURL(/\/pharmacy\/stockists$/)
    // Left alone, it closes a moment after the pointer has gone.
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
    await expect(page.getByRole('menu')).toBeVisible()
    await page.mouse.move(640, 600)
    await expect(page.getByRole('menu')).toHaveCount(0)
  })
})

test.describe('the page’s own bar under the top bar', () => {
  const SCREENS = ['/front-desk', '/front-desk/bills', '/front-desk/calendar', '/doctor', '/doctor/consults', '/doctor/results', '/doctor/library', '/lab', '/lab/packages', '/lab/settings', '/pharmacy', '/pharmacy/bills', '/pharmacy/purchases', '/ipd', '/patients', '/services', '/admin']
  for (const width of [1256, 1440]) {
    test(`is on every screen, one bar each, and never wider than the screen, at ${width}px`, async ({ page }) => {
      test.setTimeout(90_000)
      await page.setViewportSize({ width, height: 800 })
      const wrong: string[] = []
      for (const path of SCREENS) {
        await page.goto(path)
        await expect(page.locator('.page-bar').first()).toBeVisible()
        const seen = await page.evaluate(() => {
          const bars = [...document.querySelectorAll<HTMLElement>('.page-bar')]
          const box = bars[0].getBoundingClientRect()
          const out = [...bars[0].querySelectorAll<HTMLElement>('*')].filter((el) => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().right > window.innerWidth + 1).length
          return { bars: bars.length, left: Math.round(box.left), right: Math.round(window.innerWidth - box.right), wide: document.documentElement.scrollWidth - document.documentElement.clientWidth, out }
        })
        // One bar, from edge to edge, with nothing of it off the screen and no sideways scroll of the page.
        if (seen.bars !== 1 || seen.left !== 0 || seen.right > 16 || seen.wide > 1 || seen.out > 0) wrong.push(`${path} ${JSON.stringify(seen)}`)
      }
      expect(wrong).toEqual([])
    })
  }

  test('a page’s add, export and print buttons are small signs in the bar, each with its name, and words on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 1256, height: 800 })
    for (const [path, name] of [['/patients', 'New patient'], ['/ipd', 'Admit patient'], ['/services', 'New service'], ['/lab/packages', 'New package'], ['/pharmacy/purchases', 'Add invoice'], ['/pharmacy/purchase-orders', 'Create order'], ['/pharmacy/stock-returns', 'Return stock'], ['/todo', 'Add task']] as const) {
      await page.goto(path)
      const add = page.locator('.page-bar').getByRole('button', { name, exact: true })
      await expect(add).toBeVisible()
      await expect(add).toHaveAttribute('title', name)
      const box = (await add.boundingBox())!
      expect([Math.round(box.width), Math.round(box.height)], path).toEqual([36, 36])
      // No button of the bar still spells its plus out.
      expect(await page.locator('.page-bar .btn').evaluateAll((all) => all.filter((el) => (el.textContent ?? '').trim().startsWith('+')).length), path).toBe(0)
    }
    await page.goto('/patients')
    await expect(page.locator('.page-bar').getByRole('button', { name: 'Export all' })).toBeVisible()
    await expect(page.locator('.page-bar')).toHaveScreenshot('bar-signs-patients-1256.png')
    await page.setViewportSize({ width: 380, height: 800 })
    await page.goto('/patients')
    await expect(page.getByRole('button', { name: '+ New patient' })).toBeVisible()
  })

  test('the lab’s bar keeps its new order on the screen with every step and a long list of departments', async ({ page }) => {
    await page.setViewportSize({ width: 1256, height: 800 })
    await page.route('**/api/lab/settings', (route) => route.fulfill({ json: { ...labSettings, approval_required: true, departments: ['Haematology', 'Biochemistry', 'Clinical Pathology', 'Serology and Immunology', 'Microbiology', 'Histopathology and Cytology'] } }))
    await open(page, '/lab', 'Sample Lakshmi Devi')
    const bar = page.locator('.page-bar.lab-bar')
    await expect(bar.getByRole('button', { name: /New lab order$/ })).toBeInViewport({ ratio: 1 })
    await bar.getByRole('button', { name: 'Find reports' }).click()
    await expect(bar.getByRole('button', { name: /New lab order$/ })).toBeInViewport({ ratio: 1 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true)
    // With signs for its steps and its buttons the bar is one row, even with the two dates of Find reports open.
    const tops = await bar.locator('> *').evaluateAll((all) => all.filter((el) => el.getBoundingClientRect().width > 0).map((el) => Math.round(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2)))
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(10)
    await expect(bar.getByRole('button', { name: 'Results to enter: 1' })).toBeVisible()
    await expect(bar).toHaveScreenshot('lab-bar-full-1256.png')
  })
})

test.describe('a short report on its A4 sheet', () => {
  test('has its signatures at the foot of the page in print, not under the last result', async ({ page }) => {
    await page.setViewportSize({ width: 794, height: 1123 })
    await page.addInitScript(() => (window.print = () => undefined))
    await page.route('**/api/lab/orders/44', (route) => route.fulfill({ json: { ...sugarOrder, items: [sugarOrder.items[2]] } }))
    await page.route('**/api/lab/settings', (route) => route.fulfill({ json: labSettings }))
    await page.route('**/api/users/*/s*', (route) => route.fulfill({ status: 404, json: {} }))
    await open(page, '/lab/orders/44/print?view=1', 'Sample Venkata Ramana Murthy')
    const gap = () => page.evaluate(() => { const sign = document.querySelector('.lab-signatures')!.getBoundingClientRect(); const last = document.querySelector('.lab-end')!.getBoundingClientRect(); return Math.round(sign.top - last.bottom) })
    // On the screen the signatures follow the report.
    expect(await gap()).toBeLessThan(80)
    await page.emulateMedia({ media: 'print' })
    // On paper the report is as tall as the A4 page inside its margins (297 − 10 − 10 − 3 mm), and the signatures are at its foot.
    const sheet = await page.locator('.lab-report').evaluate((el) => el.getBoundingClientRect().height)
    expect(Math.abs(sheet - (274 * 96) / 25.4)).toBeLessThan(4)
    expect(await gap()).toBeGreaterThan(400)
    const foot = await page.evaluate(() => Math.round(document.querySelector('.lab-report')!.getBoundingClientRect().bottom - document.querySelector('.lab-signatures')!.getBoundingClientRect().bottom))
    expect(foot).toBeLessThan(60)
  })

  test('a short prescription has the next visit and the signature at the foot of the page in print', async ({ page }) => {
    await page.setViewportSize({ width: 794, height: 1123 })
    await page.route('**/api/appointments/12/consultation', (route) => route.fulfill({ json: { ...writtenVisit, consultation: { ...writtenVisit.consultation, history: null, findings: null, general_exam: {}, general_exam_notes: null, investigations: [], past_medication: null, medicines: writtenVisit.consultation.medicines.slice(0, 2) } } }))
    await page.route('**/api/users/*/s*', (route) => route.fulfill({ status: 404, json: {} }))
    await open(page, '/visits/12/print?view=1', 'Sample Venkata Ramana Murthy')
    await page.emulateMedia({ media: 'print' })
    const [sheet, foot] = await page.evaluate(() => { const s = document.querySelector('.rxp-sheet')!.getBoundingClientRect(); const f = document.querySelector('.rxp-foot')!.getBoundingClientRect(); return [s.height, Math.round(s.bottom - f.bottom)] })
    expect(Math.abs(sheet - (270 * 96) / 25.4)).toBeLessThan(4)
    expect(foot).toBeLessThan(60)
  })
})

test.describe('a critical lab value', () => {
  test('is marked while it is typed, and is saved only once the technician says whom they informed', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    const entering = { ...reportedOrder, id: 42, order_no: 'L000042', items: [{ ...reportedOrder.items[0], stage: 'collected', reported_at: null, reporter: null, results: (reportedOrder.items[0].results as Record<string, unknown>[]).map((r) => ({ ...r, value: null, flag: null })) }] }
    await page.route('**/api/lab/orders/42', (route) => route.fulfill({ json: entering }))
    await page.route('**/api/lab/settings', (route) => route.fulfill({ json: labSettings }))
    const sent: Record<string, unknown>[] = []
    await page.route('**/api/lab/orders/42/items/61', (route) => {
      const body = route.request().postDataJSON()
      sent.push(body)
      if (!body.informed) return route.fulfill({ status: 422, json: { message: 'x', errors: { informed: ['Critical value: Haemoglobin 4.6 g/dL, below 5. Tell the doctor now, and say whom you told.'] } } })
      return route.fulfill({ json: { ...entering, items: [{ ...reportedOrder.items[0], critical_note: 'Haemoglobin 4.6 g/dL, below 5', critical_informed: body.informed, critical_informed_at: `${TODAY} 11:05` }] } })
    })
    await page.goto('/lab?open=42')
    const results = page.getByRole('dialog')
    await results.getByLabel('Result for Haemoglobin').fill('4.6')
    await expect(results.getByText('Critical · below 5')).toBeVisible()
    await expect(results.getByRole('row', { name: /^Haemoglobin/ })).toHaveScreenshot('lab-critical-row-1280.png')
    await results.getByRole('button', { name: 'Mark reported' }).click()
    // The server refuses it; the window asks whom the lab informed, and sends it again with the answer.
    const asked = page.getByRole('dialog').filter({ hasText: 'Critical value: tell the doctor now' })
    await expect(asked.getByText('Haemoglobin 4.6 g/dL, below 5.')).toBeVisible()
    await asked.getByLabel('Whom did you inform, and how?').fill('Dr Sample Rao, by phone')
    await asked.getByRole('button', { name: 'Record and save the result' }).click()
    await expect.poll(() => sent.length).toBe(2)
    expect(sent[1].informed).toBe('Dr Sample Rao, by phone')
    await expect(results.getByRole('note')).toContainText('Informed: Dr Sample Rao, by phone')
  })

  test('the limits are the lab’s own list under Preferences', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.route('**/api/lab/settings', (route) => route.fulfill({ json: labSettings }))
    await open(page, '/lab/settings', 'Critical values')
    const list = page.locator('table.critical-list')
    await expect(list.getByLabel('Potassium: critical above')).toHaveValue('6.5')
    await list.getByLabel('Potassium: critical above').fill('6')
    await expect(list.getByLabel('Potassium: critical above')).toHaveValue('6')
    await page.getByRole('button', { name: '+ Add a reading' }).click()
    await expect(list.getByRole('row')).toHaveCount(4)
    await expect(list).toHaveScreenshot('lab-critical-list-1280.png')
  })
})

test.describe('a patient’s lab results by date', () => {
  for (const width of [900, 380]) {
    test(`sets repeated tests side by side, a column a day, newest first, at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await page.route(/\/api\/lab\/orders\?/, (route) => route.fulfill({ json: ordersByDate }))
      await page.route('**/api/lab/settings', (route) => route.fulfill({ json: labSettings }))
      await open(page, '/lab/patients/2/results', 'Sample Venkata Ramana Murthy')
      const sheet = page.locator('.lab-by-date')
      await expect(sheet.getByRole('heading', { name: 'Lab results by date' })).toBeVisible()
      // The haemoglobin of three days reads across, the newest first, each out-of-range value marked.
      const cells = sheet.getByRole('row', { name: /Haemoglobin/ }).locator('td.num')
      await expect(cells).toHaveText(['11.8 ↓', '10.9 ↓', '9.6 ↓'])
      await expect(sheet.getByRole('columnheader', { name: '05 Nov 2026' })).toBeVisible()
      await expect(sheet.getByRole('columnheader', { name: 'Today' })).toHaveCount(0)
      await expect(page).toHaveTitle(/^Lab results by date - .*Sample Venkata Ramana Murthy/)
      expect(await sheet.locator('style').first().textContent()).toContain('size: A4')
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true)
      await expect(page).toHaveScreenshot(`lab-by-date-${width}.png`, { fullPage: true })
    })
  }

  test('is opened from a results window', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.route('**/api/lab/orders/43', (route) => route.fulfill({ json: reportedOrder }))
    await page.route('**/api/lab/settings', (route) => route.fulfill({ json: labSettings }))
    await page.goto('/lab?open=43')
    await expect(page.getByRole('dialog').getByRole('link', { name: 'By date' })).toHaveAttribute('href', '/lab/patients/2/results')
  })
})

test.describe('finding reports in the lab', () => {
  test('lists the orders between two days, and only one department’s when one is chosen', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    const asked: string[] = []
    await page.route(/\/api\/lab\/orders(\?.*)?$/, (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      asked.push(new URL(route.request().url()).search)
      return route.fulfill({ json: [reportedOrder, { ...sugarOrder, ordered_at: '2026-11-20 07:50' }] })
    })
    await page.route('**/api/lab/settings', (route) => route.fulfill({ json: labSettings }))
    await open(page, '/lab', 'Sample Venkata Ramana Murthy')
    const bar = page.locator('.page-bar.lab-bar')
    await bar.getByRole('button', { name: 'Find reports' }).click()
    const range = bar.getByRole('group', { name: 'Reports between two days' })
    await range.getByLabel('From').fill('2026-11-01')
    await expect.poll(() => asked[asked.length - 1]).toContain('from=2026-11-01')
    expect(asked[asked.length - 1]).toContain(`to=${TODAY}`)
    await expect(page).toHaveURL(/from=2026-11-01/)
    // Orders of more than one day: each row says its day.
    await expect(page.getByRole('row', { name: /L000044/ })).toContainText('20 Nov 2026')
    await expect(page.getByRole('row', { name: /L00004/ })).toHaveCount(2)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true)
    await expect(bar.getByRole('button', { name: /New lab order$/ })).toBeInViewport({ ratio: 1 })
    await expect(bar).toHaveScreenshot('lab-bar-find-reports-1280.png')

    // One section of the lab: only the patients with a test of it.
    await bar.getByLabel('Department').selectOption('Haematology')
    await expect(page.getByRole('row', { name: /L00004/ })).toHaveCount(1)
    await expect(page.getByRole('row', { name: /L000043/ })).toBeVisible()
    await bar.getByLabel('Department').selectOption('')
    // Back to one day.
    await bar.getByRole('button', { name: 'One day' }).click()
    await expect.poll(() => asked[asked.length - 1]).toContain('date=')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true)
  })
})

test.describe('a small lab report with interpretation notes', () => {
  test('prints each test’s note on how to read it under its results, unless left out of this print or of every print', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 1200 })
    await page.addInitScript(() => (window.print = () => undefined))
    await page.route('**/api/lab/orders/44', (route) => route.fulfill({ json: sugarOrder }))
    await page.route('**/api/users/*/s*', (route) => route.fulfill({ status: 404, json: {} }))
    let settings: Record<string, unknown> = labSettings
    await page.route('**/api/lab/settings', (route) => route.fulfill({ json: settings }))
    await open(page, '/lab/orders/44/print?view=1', 'Sample Venkata Ramana Murthy')
    const notes = page.locator('.lab-report td.lab-interp')
    await expect(notes).toHaveCount(3)
    await expect(notes.first()).toContainText('126 mg/dL or above: diabetes')
    // Smaller than the result it explains.
    expect(await notes.first().evaluate((td) => parseFloat(getComputedStyle(td).fontSize))).toBeLessThan(13)
    await expect(page).toHaveScreenshot('lab-report-interpretation-900.png', { fullPage: true })

    // Left out of this one print from the results window.
    await open(page, '/lab/orders/44/print?view=1&notes=0', 'Sample Venkata Ramana Murthy')
    await expect(page.locator('.lab-report td.result').first()).toBeVisible()
    await expect(notes).toHaveCount(0)
    // Lab → Preferences: off for every print.
    settings = { ...labSettings, print_interpretation: false }
    await open(page, '/lab/orders/44/print?view=1', 'Sample Venkata Ramana Murthy')
    await expect(page.locator('.lab-report td.result').first()).toBeVisible()
    await expect(notes).toHaveCount(0)
  })

  test('the results window offers to leave the notes out of a print', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.route('**/api/lab/orders/44', (route) => route.fulfill({ json: sugarOrder }))
    await page.route('**/api/lab/settings', (route) => route.fulfill({ json: labSettings }))
    await page.goto('/lab?open=44')
    const results = page.getByRole('dialog')
    await expect(results.getByRole('heading', { name: 'Results · L000044' })).toBeVisible()
    const print = results.getByRole('link', { name: 'Print report' })
    await expect(print).not.toHaveAttribute('href', /notes=0/)
    await results.getByRole('checkbox', { name: 'Interpretation' }).uncheck()
    await expect(print).toHaveAttribute('href', /notes=0/)
  })
})

test.describe('the printed prescription', () => {
  for (const width of [1000, 380]) {
    test(`sets the visit out as a page to hand over: who, vitals, notes, diagnosis, medicines, what next, at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1200 })
      await page.route('**/api/appointments/12/consultation', (route) => route.fulfill({ json: writtenVisit }))
      await page.route('**/api/medicines/describe*', (route) => route.fulfill({ json: [{ name: 'sample azithromycin 500mg tablet', listed: true, composition: 'Azithromycin 500 mg', in_stock: 5, combination: false, type: 'Tablet' }] }))
      await page.route('**/api/users/*/s*', (route) => route.fulfill({ status: 404, json: {} }))
      // Opened to be looked at: the print window does not open by itself.
      await open(page, '/visits/12/print?view=1', 'Sample Venkata Ramana Murthy')
      const sheet = page.locator('.rxp-sheet')
      // A complaint is a line of plain words, not the pad's own way of keeping it.
      await expect(sheet.getByText('for 5 days, at night, moderate')).toBeVisible()
      await expect(sheet.getByText('Frequency: At night')).toHaveCount(0)
      // A frequency written as counts is also said in words; one that is not is left as written.
      await expect(sheet.getByRole('row', { name: /Sample Cough Syrup/ })).toContainText('Morning · Afternoon · Night (1-1-1)')
      await expect(sheet.getByRole('row', { name: /Sample Paracetamol/ })).toContainText('SOS')
      await expect(sheet.getByText('Azithromycin 500 mg', { exact: true })).toBeVisible()
      await expect(sheet.locator('.rxp-review')).toContainText('Thursday, 10 Dec 2026')
      await expect(sheet.locator('.rxp-dx')).toContainText('ICD-10 J20.9')
      // The file saved from the print window is named after the patient and the day.
      await expect(page).toHaveTitle(/^Prescription - .*Sample Venkata Ramana Murthy - /)
      await expect(page.getByRole('button', { name: 'Save as PDF' })).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true)
      await expect(page).toHaveScreenshot(`prescription-print-${width}.png`, { fullPage: true })

      // On paper a prescription a few lines too long for its page is set in slightly smaller letters, to stay on one.
      await page.emulateMedia({ media: 'print' })
      await expect(page.locator('.rxp-bar')).toBeHidden()
      const fit = Number(await sheet.evaluate((el) => (el as HTMLElement).style.getPropertyValue('--fit')))
      expect(fit).toBeGreaterThanOrEqual(0.8)
      expect(fit).toBeLessThanOrEqual(1)
    })
  }
})

test.describe('Setup → Complaint list', () => {
  for (const width of [1280, 380]) {
    test(`lists the pad’s complaints by system and opens one to reword it, at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      const kept = { complaints: [{ name: 'Heel pain', system: 'Bones and joints', ask: 'Morning or evening? After walking?', say: ['first steps'] }, { name: 'Fever', system: 'General', ask: 'How many days? Chills?', say: [] }], hidden: ['Weakness'] }
      const sent: (typeof kept)[] = []
      await page.route('**/api/complaint-list', (route) => {
        if (route.request().method() !== 'PUT') return route.fulfill({ json: kept })
        sent.push(route.request().postDataJSON())
        return route.fulfill({ json: sent[sent.length - 1] })
      })
      await page.goto('/admin?tab=complaints')
      await expect(page.getByRole('heading', { name: 'Complaint list' })).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      await installStripShown(page, width)
      await expect(page.getByText('Added by us')).toBeVisible()
      await expect(page.getByRole('button', { name: 'Put Weakness back on the list' })).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true)
      await expect(page).toHaveScreenshot(`complaint-list-${width}.png`)

      await page.getByRole('button', { name: 'Edit Fever' }).click()
      const form = page.getByRole('group', { name: 'Edit Fever' })
      await form.getByLabel('What to ask the patient').fill('Since when? High or low?')
      await form.getByRole('button', { name: 'Save' }).click()
      await expect.poll(() => sent.length).toBe(1)
      expect(sent[0].complaints).toContainEqual({ name: 'Fever', system: 'General', ask: 'Since when? High or low?', say: [] })
      await expect(page.getByText('Ask: Since when? High or low?')).toBeVisible()
    })
  }

  test('a change to the hospital’s list reaches the visit pad: the complaint is offered and its question asked', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.route('**/api/doctor/library*', (route) => route.fulfill({ json: { ...padLibrary, hospital_complaints: { complaints: [{ name: 'Heel pain', system: 'Bones and joints', ask: 'Morning or evening? After walking?', say: ['first steps'] }], hidden: ['Fever'] } } }))
    await open(page, '/visits/12', 'Sample Venkata Ramana Murthy')
    await page.getByLabel('Complaint 1', { exact: true }).focus()
    const list = page.getByRole('group', { name: 'Complaints by system' })
    await expect(list.getByRole('button', { name: 'Heel pain' })).toBeVisible()
    await expect(list.getByRole('button', { name: 'Fever', exact: true })).toHaveCount(0)
    await list.getByRole('button', { name: 'Heel pain' }).click()
    await page.getByLabel('About Heel pain').focus()
    await expect(page.getByText(/^Ask: Morning or evening\? After walking\?/)).toBeVisible()
    await expect(page.getByRole('button', { name: 'first steps', exact: true })).toBeVisible()
  })
})

test.describe('a visit written on paper, read later', () => {
  const sale = { id: 9, bill_no: 'P00009', at: '2026-11-02 12:05', from_prescription: false, medicines: [{ name: 'Sample Telmisartan 40mg Tablet', quantity: 30 }, { name: 'Sample Vitamin D3 60K Capsule', quantity: 4 }] }

  for (const width of [1280, 380]) {
    test(`the patient card shows beside the visit the tests and the pharmacy medicines of its day, at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.route('**/api/patients/1/overview', (route) =>
        route.fulfill({
          json: {
            ...overview,
            pharmacy_bills: [{ id: 9, bill_no: 'P00009', sold_at: sale.at, total: 640, due: 0, ipd_transfer: 0 }],
            day_records: {
              lab: [{ id: 41, order_no: 'L000041', at: `${TODAY} 10:10`, from_pad: false, tests: [{ name: 'Complete Blood Picture', stage: 'reported', outside: false, abnormal: 0 }, { name: 'Fasting Blood Sugar', stage: 'booked', outside: false, abnormal: 0 }] }],
              pharmacy: [sale],
            },
          },
        }),
      )
      await open(page, '/patients/1', 'Sample Lakshmi Devi')
      const visits = page.locator('section, .card').filter({ has: page.getByRole('heading', { name: /^Visits/ }) }).last()
      await expect(visits.getByText('Complete Blood Picture, Fasting Blood Sugar')).toBeVisible()
      await expect(visits.getByText('Sample Telmisartan 40mg Tablet × 30, Sample Vitamin D3 60K Capsule × 4')).toBeVisible()
      expect(await page.evaluate(() => [...document.querySelectorAll('.visit-day-line')].filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1).length)).toBe(0)
      await visits.scrollIntoViewIfNeeded()
      await expect(visits).toHaveScreenshot(`patient-card-visit-day-${width}.png`)
    })
  }

  test('the case history has the pharmacy bill of the day in its place among the visits and the lab orders', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.route('**/api/patients/1/case-history', (route) =>
      route.fulfill({
        json: {
          patient: overview.patient, papers_waiting: 0,
          events: [
            { kind: 'pharmacy', key: 's9', at: sale.at, pharmacy: sale },
            { kind: 'lab', key: 'l40', at: '2026-11-02 11:20', lab: { id: 40, order_no: 'L000040', status: 'completed', tests: [{ name: 'Serum Creatinine', reported: true, results: [{ parameter: 'Creatinine', value: '0.9', unit: 'mg/dL', flag: null }] }] } },
          ],
        },
      }),
    )
    await page.route('**/api/patients/1/trends', (route) => route.fulfill({ json: { tests: [], vitals: [] } }))
    await page.route('**/api/patients/1/health', (route) => route.fulfill({ json: { sections: [], can_edit: false } }))
    await open(page, '/patients/1/history', 'Sample Lakshmi Devi')
    await page.getByRole('button', { name: /^Case history/ }).click()
    const bill = page.locator('.timeline .kind-pharmacy')
    await expect(bill.getByText('Medicines bought at our pharmacy')).toBeVisible()
    await expect(bill.getByText('Sample Telmisartan 40mg Tablet')).toBeVisible()
    await expect(page.getByRole('button', { name: /^Pharmacy 1$/ })).toBeVisible()
    await expect(page.locator('.timeline')).toHaveScreenshot('case-history-pharmacy.png')
  })
})
