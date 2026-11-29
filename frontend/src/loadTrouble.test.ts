import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { api, clearLoadTrouble, onLoadTrouble, shownOnScreen } from './api'

/** Addresses the pretend server does not answer; every other load works. */
const down = new Set<string>()
const usual = api.defaults.adapter
let since: number | null = null
let stop: () => void = () => undefined

beforeEach(() => {
  down.clear()
  api.defaults.adapter = async (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
    if (down.has(config.url ?? '')) throw new AxiosError('No answer', AxiosError.ERR_NETWORK, config)
    return { data: [], status: 200, statusText: 'OK', headers: {}, config }
  }
  stop = onLoadTrouble((at) => (since = at))
})
afterEach(() => {
  stop()
  clearLoadTrouble()
  api.defaults.adapter = usual
})

const load = (url: string, extra = {}) => api.get(url, extra).catch(() => undefined)

describe('the app-wide notice that something did not load', () => {
  it('stays while the list that failed has not loaded, whatever else loads, and goes once that list does', async () => {
    down.add('/lab/settings')
    await load('/lab/settings')
    expect(since).not.toBeNull()
    // Something else loading is no sign that the list arrived.
    await load('/doctors')
    expect(since).not.toBeNull()
    down.clear()
    await load('/lab/settings')
    expect(since).toBeNull()
  })

  it('leaves out a load the screen reports itself and a check made in the background', async () => {
    down.add('/lab/orders')
    down.add('/me')
    await load('/lab/orders', shownOnScreen)
    await load('/me', { quiet: true })
    expect(since).toBeNull()
  })

  it('is cleared for a new screen', async () => {
    down.add('/front-desk/follow-ups')
    await load('/front-desk/follow-ups')
    expect(since).not.toBeNull()
    clearLoadTrouble()
    expect(since).toBeNull()
  })
})
