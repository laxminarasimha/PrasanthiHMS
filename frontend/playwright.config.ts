import { defineConfig } from '@playwright/test'

/**
 * Visual tests for the web app: `npm run test:visual`. They open the real screens in Google Chrome at the widths the
 * hospital's screens have, with the server's answers made up (e2e/fakeServer.ts), and check that nothing is cut off,
 * that lists, tabs and windows behave, and that each screen still looks as it did (pictures in e2e/*-snapshots).
 * After a change to how a screen should look: `npm run test:visual -- --update-snapshots`, then look at the new
 * pictures before committing them.
 *
 * Uses the Chrome installed on the computer (no browser download); PW_CHANNEL=chromium uses Playwright's own instead.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  fullyParallel: true,
  reporter: [['list']],
  expect: {
    toHaveScreenshot: { maxDiffPixels: 150, animations: 'disabled', caret: 'hide' },
  },
  use: {
    baseURL: 'http://127.0.0.1:5199',
    channel: process.env.PW_CHANNEL ?? 'chrome',
    timezoneId: 'Asia/Kolkata',
    locale: 'en-IN',
    trace: 'off',
  },
  webServer: {
    command: 'npx vite --port 5199 --strictPort --host 127.0.0.1',
    url: 'http://127.0.0.1:5199',
    reuseExistingServer: true,
    timeout: 60_000,
  },
})
