import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { createServer, type Server } from 'node:https'
import { join } from 'node:path'
import { chromium, expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'

// Tailscale is replaced by a small https server that does the same: it takes the calls of the phone and gives them to the page with the same Host.
const address = 'https://pc.example.ts.net:4390'
const tlsPort = 4391
const home = process.env.ACC_TEST_HOME!
test.skip(process.platform === 'win32', 'needs openssl and a script as a program')

let proxy: Server
let browser: Browser
let phone: BrowserContext
let isComputerOff = false
let isUpdateBroken = false
test.beforeAll(async () => {
  const [key, cert] = ['key.pem', 'cert.pem'].map(name => join(home, name))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=pc.example.ts.net', '-keyout', key!, '-out', cert!], { stdio: 'ignore' })
  proxy = createServer({ key: readFileSync(key!), cert: readFileSync(cert!) }, (incoming, answer) => {
    if (isComputerOff) return void answer.writeHead(502).end()
    if (isUpdateBroken && incoming.url === '/') return void answer.writeHead(200, { 'content-type': 'text/html' }).end('<script type="module" src="/assets/not-there.js"></script>')
    const call = httpRequest({ host: '127.0.0.1', port: 4390, path: incoming.url, method: incoming.method, headers: incoming.headers }, reply => { answer.writeHead(reply.statusCode!, reply.headers); reply.pipe(answer); reply.on('close', () => { if (!reply.complete) answer.destroy() }) })
    call.on('error', () => answer.writeHead(502).end())
    answer.on('close', () => call.destroy())
    incoming.pipe(call)
  })
  await new Promise<void>(resolve => proxy.listen(tlsPort, '127.0.0.1', resolve))
  browser = await chromium.launch({ channel: 'chromium', args: ['--ignore-certificate-errors', `--host-resolver-rules=MAP pc.example.ts.net:4390 127.0.0.1:${tlsPort}`] })
})
test.afterAll(async () => { await browser.close(); proxy.closeAllConnections(); proxy.close() })
test.beforeEach(async () => {
  isComputerOff = false
  isUpdateBroken = false
  phone = await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true, ignoreHTTPSErrors: true, userAgent: 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/150.0 Mobile Safari/537.36' })
})
test.afterEach(() => phone.close())

async function openSettings(page: Page) {
  const { local } = JSON.parse(readFileSync(join(home, 'example/keys.json'), 'utf8'))
  const { code } = await (await page.request.get('/local/code', { headers: { authorization: `Bearer ${local}` } })).json()
  await page.goto(`/?code=${code}`)
  await page.getByRole('button', { name: 'Settings' }).click()
}
async function newCode(page: Page) {
  await openSettings(page)
  const turnOn = page.getByRole('button', { name: 'Turn on phone access', exact: true })
  const add = page.getByRole('button', { name: 'Add a phone' })
  await expect(turnOn.or(add)).toBeVisible()
  if (await turnOn.isVisible()) await turnOn.click()
  await add.click()
  return (await page.locator('.code').textContent())!
}
async function connectPhone(page: Page) {
  const code = await newCode(page)
  const app = await phone.newPage()
  const problems: string[] = []
  app.on('pageerror', error => problems.push(error.message))
  await app.goto(`${address}/?code=${code.replace('-', '')}`)
  await expect(app.locator('.note').first()).toBeVisible()
  return { app, problems }
}

test('add a phone with the link, answer a question on it, and remove it again', async ({ page }) => {
  const { app, problems } = await connectPhone(page)
  await expect(page.locator('.phone-code')).toHaveCount(0)
  await expect(page.locator('.phones')).toContainText('Android phone')
  expect(app.url()).toBe(`${address}/`)

  await app.getByRole('button', { name: 'Show all', exact: true }).tap()
  await app.locator('.home .point', { hasText: 'Which date' }).first().tap()
  await expect(app.locator('.sheet h2')).toBeInViewport()
  await expect(app.locator('.top')).toBeHidden()
  await app.locator('.choice').first().tap()
  await expect(app.locator('.status').first()).toBeVisible()

  await page.locator('.phones').getByRole('button', { name: 'Remove' }).first().click()
  await expect(app.getByLabel('Code from the computer')).toBeVisible({ timeout: 10_000 })
  await expect(app.locator('.note')).toHaveCount(0)
  expect(problems).toEqual([])
})

test('type the code by hand', async ({ page }) => {
  const code = await newCode(page)
  const app = await phone.newPage()
  await app.goto(address)
  const box = app.getByLabel('Code from the computer')
  await box.fill('AAAA-AAAA')
  await app.getByRole('button', { name: 'Connect this phone' }).tap()
  await expect(app.getByRole('alert')).toContainText('press "Add a phone" again')
  await box.fill(code.toLowerCase())
  await app.getByRole('button', { name: 'Connect this phone' }).tap()
  await expect(app.locator('.note').first()).toBeVisible()
})

test('the Back button closes one layer at a time', async ({ page }) => {
  const { app } = await connectPhone(page)
  await app.getByRole('button', { name: 'All chats' }).tap()
  await app.locator('tr[data-session]').first().tap()
  await expect(app.locator('.sheet')).toBeVisible()
  await app.evaluate(() => history.back())
  await expect(app.locator('.sheet')).toHaveCount(0)
  await expect(app.locator('.table')).toBeVisible()
  await app.evaluate(() => history.back())
  await expect(app.locator('.headline')).toBeVisible()
  await app.locator('.note').first().tap()
  await app.getByRole('button', { name: 'Close', exact: true }).tap()
  await expect.poll(() => app.evaluate(() => history.state?.depth ?? 0)).toBe(0)
  await app.getByRole('button', { name: 'one by one' }).tap()
  await expect(app.locator('.focus .sheet')).toBeVisible()
  await app.evaluate(() => history.back())
  await expect(app.locator('.headline')).toBeVisible()
  await expect.poll(() => app.evaluate(() => history.state?.depth ?? 0)).toBe(0)
})

test('the phone can install it, and it opens also when the computer is off', async ({ page }) => {
  const { app } = await connectPhone(page)
  const session = await phone.newCDPSession(app)
  await app.evaluate(() => navigator.serviceWorker.ready)
  const fromTheTest = ['in-incognito', 'not-from-secure-origin'] // A test window is private, and its certificate is made up.
  const { installabilityErrors } = await session.send('Page.getInstallabilityErrors')
  expect(installabilityErrors.filter(error => !fromTheTest.includes(error.errorId))).toEqual([])
  expect((await session.send('Page.getAppManifest')).errors).toEqual([])
  await app.reload()
  await expect(app.locator('.note').first()).toBeVisible()

  isComputerOff = true
  await app.reload()
  await expect(app.getByText('The computer does not answer')).toBeVisible()
  isComputerOff = false
  await expect(app.locator('.note').first()).toBeVisible({ timeout: 10_000 })

  isUpdateBroken = true
  await app.reload()
  isUpdateBroken = false
  isComputerOff = true
  await app.reload()
  await expect(app.getByText('The computer does not answer')).toBeVisible()
})

const tapMessage = (app: Page, cardId: string) => app.evaluate(id => { navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { cardId: id } })) }, cardId)
const isDecision = (item: any) => item.kind === 'decision' && ['new', 'presented'].includes(item.state)

test('a message opens its question also when the app does not know the question yet', async ({ page }) => {
  const { app } = await connectPhone(page)
  let hidden: any = null
  await app.route('**/api/stream', route => route.fulfill({ body: '' }))
  await app.route('**/api/state', async route => {
    const answer = await route.fetch({ url: 'http://127.0.0.1:4390/api/state' })
    const state = await answer.json()
    hidden ??= state.cards.find(isDecision)
    if (!isKnown) state.cards = state.cards.filter((item: any) => item.id !== hidden.id)
    await route.fulfill({ response: answer, json: state })
  })
  let isKnown = false
  await app.reload()
  await expect(app.locator('.note').first()).toBeVisible()
  await tapMessage(app, hidden.id)
  await expect(app.locator('.sheet')).toHaveCount(0)
  isKnown = true
  await expect(app.locator('.sheet h2')).toHaveText(hidden.title, { timeout: 10_000 })
})

test('a message opens its question also when the settings are open, and Back still works', async ({ page }) => {
  const { app } = await connectPhone(page)
  const card = await app.evaluate(async () => (await (await fetch('/api/state', { headers: { 'x-control-center': localStorage.getItem('control-center-key')! } })).json()).cards)
  const { id, title } = card.find(isDecision)
  for (let round = 0; round < 5; round += 1) {
    await app.getByRole('button', { name: 'Settings' }).tap()
    await expect(app.getByRole('dialog')).toBeVisible()
    await tapMessage(app, id)
    await app.waitForTimeout(300)
    await expect(app.locator('.sheet h2')).toHaveText(title)
    await expect(app.getByRole('dialog')).toHaveCount(0)
    await app.evaluate(() => history.back())
    await expect(app.locator('.sheet')).toHaveCount(0)
    await expect.poll(() => app.evaluate(() => history.state?.depth ?? 0)).toBe(0)
  }
})

test('a phone that comes back gets the tip for messages again', async ({ page }) => {
  await phone.grantPermissions(['notifications'], { origin: address })
  const { app } = await connectPhone(page)
  await expect(app.getByRole('button', { name: 'Turn on messages' })).toBeVisible()
  await app.locator('.tip').getByRole('button', { name: 'Not now' }).tap()
  await expect(app.locator('.tip')).toHaveCount(0)
})

test('a message opens the right question', async ({ page }) => {
  const { app } = await connectPhone(page)
  await phone.grantPermissions(['notifications'], { origin: address })
  const worker = phone.serviceWorkers()[0] ?? (await phone.waitForEvent('serviceworker'))
  await app.evaluate(() => navigator.serviceWorker.ready)
  const card = await app.evaluate(async () => {
    const state = await (await fetch('/api/state', { headers: { 'x-control-center': localStorage.getItem('control-center-key')! } })).json()
    return state.cards.find((item: any) => item.kind === 'decision' && item.state === 'new')
  })
  const shown = await worker.evaluate(async ({ id, title }) => {
    const scope = self as any
    scope.dispatchEvent(new scope.PushEvent('push', { data: JSON.stringify({ title: 'Import', body: title, cardId: id }) }))
    for (let tries = 0; tries < 50; tries += 1) {
      const [message] = await scope.registration.getNotifications()
      if (message) return { title: message.title, body: message.body, cardId: message.data.cardId }
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  }, card)
  expect(shown).toEqual({ title: 'Import', body: card.title, cardId: card.id })

  await app.evaluate(id => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { cardId: id } })), card.id)
  await expect(app.locator('.sheet h2')).toHaveText(card.title)
  const second = await phone.newPage()
  await second.goto(`${address}/?card=${encodeURIComponent(card.id)}`)
  await expect(second.locator('.sheet h2')).toHaveText(card.title)
  expect(second.url()).toBe(`${address}/`)
})

test('the cards do not jump when the phone goes back to Home', async ({ page }) => {
  const { app } = await connectPhone(page)
  const tip = app.locator('.tip')
  await expect(tip).toContainText('Get a message on this phone')
  await app.getByRole('button', { name: 'All chats', exact: true }).tap()
  await app.route('**/api/phones', async route => { await new Promise(resolve => setTimeout(resolve, 1500)); await route.continue().catch(() => {}) })
  await app.getByRole('button', { name: 'Home', exact: true }).tap()
  await expect(app.locator('.note').first()).toBeVisible()
  expect(await tip.count()).toBe(1)
})

for (const width of [320, 390]) {
  test(`every screen fits a phone of ${width} pixels, and its buttons are big enough for a finger`, async ({ page }) => {
    const { app } = await connectPhone(page)
    await app.setViewportSize({ width, height: 700 })
    const check = async (name: string) => {
      expect(await app.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), name).toBeLessThanOrEqual(0)
      const small = await app.evaluate(() => [...document.querySelectorAll('.top button, .home button, .sheet .button, .side-top button, .panel .button')].filter(item => { const box = item.getBoundingClientRect(); return box.width > 0 && box.height < 36 && !item.classList.contains('link') }).map(item => item.textContent))
      expect(small, name).toEqual([])
    }
    for (const name of ['All chats', 'Pull requests', 'Costs', 'Map', 'Project impact', 'Home']) {
      await app.getByRole('button', { name, exact: true }).tap()
      await expect(app.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 })
      await check(name)
    }
    await app.locator('.note').first().tap()
    await check('question')
    await app.getByRole('button', { name: 'Close', exact: true }).tap()
    await app.getByRole('button', { name: 'Settings' }).tap()
    await check('settings')
  })
}
