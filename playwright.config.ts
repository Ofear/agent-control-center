import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from '@playwright/test'

// The messages of the tests are real. Without the desktop bus of Linux, the browsers keep them inside, so the person at the computer sees no pop-up.
process.env.DBUS_SESSION_BUS_ADDRESS = 'disabled:'
process.env.ACC_TEST_HOME ??= mkdtempSync(join(tmpdir(), 'acc-browser-'))
export default defineConfig({
  testDir: 'tests/browser', globalTeardown: './tests/browser/clean-up.ts', workers: 1, timeout: 30_000, reporter: 'list',
  use: { actionTimeout: 5000, viewport: { width: 1600, height: 950 }, baseURL: 'http://127.0.0.1:4390' },
  webServer: { command: 'node dist/service.mjs --fixtures --no-open', url: 'http://127.0.0.1:4390/health', env: { ACC_HOME: process.env.ACC_TEST_HOME, ACC_PORT: '4390', ACC_TAILSCALE: join(import.meta.dirname, 'tests/fake-tailscale.mjs'), FAKE_TAILSCALE: join(process.env.ACC_TEST_HOME, 'tailscale.json') } },
})
