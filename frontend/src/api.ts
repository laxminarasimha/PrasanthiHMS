import axios, { AxiosError, type AxiosResponse } from 'axios'
import { loadEnded, loadStarted } from './loading'
import { stopNoticesHere } from './pushDevice'

const TOKEN_KEY = 'hms_token'

export const getToken = () => localStorage.getItem(TOKEN_KEY)
export const setToken = (token: string | null) => {
  if (token) return localStorage.setItem(TOKEN_KEY, token)
  localStorage.removeItem(TOKEN_KEY)
  // Whoever was remembered as signed in goes with the token.
  localStorage.removeItem(USER_KEY)
}

/** Where the signed-in person's details are kept, so the next page load need not wait to ask who they are. */
export const USER_KEY = 'hms_user'

// All requests go to /api, which Vite proxies to Laravel in development
// and the web server routes to Laravel in production.
export const api = axios.create({
  baseURL: '/api',
  headers: { Accept: 'application/json' },
  // A request that gets no answer gives up after a minute, so a screen is never left on "Saving…" for good.
  timeout: 60_000,
})

api.interceptors.request.use((config) => {
  const token = getToken()
  if (token) config.headers.Authorization = `Bearer ${token}`
  // Sending a scanned paper or writing a backup can honestly take longer on a slow line.
  if (config.data instanceof FormData || config.url?.startsWith('/backups')) config.timeout = 300_000
  return config
})

// A button pressed twice sends the same thing twice. While the first is still on its way, the second is not sent:
// it waits for the first one's answer and gets that. So a double click on "Record" or "Save" can never enter anything twice,
// on any screen, whether or not the button greys out.
const send = axios.getAdapter(api.defaults.adapter)
const onTheWay = new Map<string, Promise<AxiosResponse>>()
api.defaults.adapter = (config) => {
  const method = (config.method ?? 'get').toLowerCase()
  if (method === 'get') {
    // A screen is still loading while something it asked for is on its way. Writing a backup takes minutes and
    // is not part of opening any screen.
    if (config.url?.startsWith('/backups')) return send(config)
    const ask = loadStarted()
    return send(config).finally(() => loadEnded(ask))
  }
  if (typeof config.data !== 'string') return send(config)
  const key = `${method} ${config.url} ${config.data}`
  const first = onTheWay.get(key)
  if (first) return first
  const sent = send(config).finally(() => onTheWay.delete(key))
  onTheWay.set(key, sent)
  return sent
}

declare module 'axios' {
  interface AxiosRequestConfig {
    /**
     * The screen says itself when this load fails (a note over its list, with the time it is from and Try again, see
     * freshness.ts), so the app-wide notice leaves it out.
     */
    shownOnScreen?: boolean
    /** A check made in the background (who is signed in, the To do count): a failed one is not news on any screen. */
    quiet?: boolean
  }
}

/** For a load whose failure the screen shows itself: `api.get(url, { params, ...shownOnScreen })`. */
export const shownOnScreen = { shownOnScreen: true } as const

// Many screens simply stay empty when the list they asked for does not arrive, which looks the same as "nothing
// here". So a failed load is also reported here, and the app says so in one place. Each address that failed is
// remembered until a load of that same address works again (or the person moves to another screen), so a
// background check that worked can never hide a list that did not arrive, nor one that failed leave the notice up
// beside a list that did.
type TroubleListener = (since: number | null) => void
const troubleListeners = new Set<TroubleListener>()
const failing = new Map<string, number>()
const tellTrouble = () => {
  const since = failing.size ? Math.min(...failing.values()) : null
  troubleListeners.forEach((tell) => tell(since))
}
export const onLoadTrouble = (listener: TroubleListener) => {
  troubleListeners.add(listener)
  listener(failing.size ? Math.min(...failing.values()) : null)
  return () => {
    troubleListeners.delete(listener)
  }
}
/** A new screen starts with a clean slate: what failed on the last one is not this one's business. */
export const clearLoadTrouble = () => {
  if (!failing.size) return
  failing.clear()
  tellTrouble()
}
const isRead = (method?: string) => (method ?? 'get').toLowerCase() === 'get'
const addressOf = (url?: string) => (url ?? '').split('?')[0]

// The server refusing something as "not allowed" usually means this person's permissions were changed while they
// were signed in. Whoever keeps the signed-in person's details listens here and asks the server afresh, so the
// menus and buttons catch up at once instead of at the next reload.
const refusedListeners = new Set<() => void>()
export const onRefused = (listener: () => void) => {
  refusedListeners.add(listener)
  return () => {
    refusedListeners.delete(listener)
  }
}

api.interceptors.response.use(
  (response) => {
    if (isRead(response.config.method) && failing.delete(addressOf(response.config.url))) tellTrouble()
    return response
  },
  (error: AxiosError) => {
    // An expired or revoked token sends the user back to the sign-in page. First this device stops showing their
    // notifications, so the next person to use it is not shown them. The server is not asked: it no longer knows who
    // is asking, and it forgets the device the next time it tries to send to it.
    if (error.response?.status === 401 && getToken()) {
      setToken(null)
      void stopNoticesHere()
        .catch(() => undefined)
        .then(() => window.location.assign('/login'))
    }
    if (error.response?.status === 403) refusedListeners.forEach((tell) => tell())
    // No answer at all, or the server itself failing. A refusal (not allowed, not found) is the screen's own business.
    const config = error.config
    if (!axios.isCancel(error) && isRead(config?.method) && (!error.response || error.response.status >= 500) && !config?.quiet && !config?.shownOnScreen) {
      failing.set(addressOf(config?.url), Date.now())
      tellTrouble()
    }
    return Promise.reject(error)
  },
)

export type FieldErrors = Record<string, string>

/** Turns a Laravel validation response into one message per field. */
export function fieldErrors(error: unknown): FieldErrors {
  const data = (error as AxiosError<{ errors?: Record<string, string[]>; message?: string }>).response?.data
  if (data?.errors) {
    return Object.fromEntries(Object.entries(data.errors).map(([field, messages]) => [field, messages[0]]))
  }
  // No reply at all: the internet or the server is down, or the answer was lost on the way back.
  // For something being saved that is not the same as "not saved", so the message does not claim it.
  if (!(error as AxiosError).response) {
    const reading = ((error as AxiosError).config?.method ?? 'get').toLowerCase() === 'get'
    return {
      _: reading
        ? 'Could not reach the server. Check the internet connection and try again.'
        : 'No reply came back from the server, so this may or may not have been saved. Check the internet connection, then look whether it is there before entering it again.',
    }
  }
  return { _: data?.message ?? 'Something went wrong. Please try again.' }
}
