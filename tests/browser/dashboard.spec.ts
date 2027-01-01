import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'

const problems: string[] = []
test.beforeEach(async ({ page, request }) => {
  problems.length = 0
  page.on('pageerror', error => problems.push(error.message))
  page.on('console', message => { if (message.type() === 'error') problems.push(message.text()) })
  const { local } = JSON.parse(readFileSync(join(process.env.ACC_TEST_HOME!, 'example/keys.json'), 'utf8'))
  const { code } = await (await request.get('/local/code', { headers: { authorization: `Bearer ${local}` } })).json()
  await page.goto(`/?code=${code}`)
  await expect(page.locator('.note').first()).toBeVisible()
})
test.afterEach(() => expect(problems).toEqual([]))

const view = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click()
const places = (page: Page) => page.locator('.react-flow__node-cluster').evaluateAll(nodes => Object.fromEntries(nodes.map(node => [node.getAttribute('data-id'), (node as HTMLElement).style.transform])))
const settings = (page: Page, change: object) => page.evaluate(body => fetch('/api/settings', { method: 'POST', headers: { 'x-control-center': localStorage.getItem('control-center-key')! }, body: JSON.stringify(body) }).then(() => {}), change)

test('example data is clearly marked', async ({ page }) => {
  await expect(page.getByText('EXAMPLE DATA')).toBeVisible()
})

test('500 sessions: filter and zoom keep the map in place and keep the selection', async ({ page }) => {
  await view(page, 'Map')
  await expect(page.locator('.filter-count')).toHaveText('500 chats')
  await page.locator('.bubble').first().click()
  const title = await page.locator('.sheet h2').textContent()
  const before = await places(page)
  await page.getByRole('searchbox').fill('timeline')
  await expect(page.locator('.bubble.dim').first()).toBeVisible()
  expect(await places(page)).toEqual(before)
  await page.getByRole('searchbox').fill('')
  await page.locator('.react-flow__controls-zoomin').click()
  await expect(page.locator('.sheet h2')).toHaveText(title!)
  await expect(page.locator('.bubble.on')).toHaveCount(1)
})

test('the table finds one of 500 sessions, and draws only a few rows', async ({ page }) => {
  await view(page, 'All chats')
  expect(await page.locator('tr[data-session]').count()).toBeLessThan(60)
  await page.getByRole('searchbox').fill('failed hospital')
  await page.locator('tr[data-session]').first().click()
  await expect(page.locator('.sheet h2')).toBeVisible()
})

test('frontend only: the backend plan is red, the answer arrives, and the plan leaves the map', async ({ page }) => {
  await page.locator('.home .point', { hasText: 'compact profile' }).click()
  await view(page, 'Project impact')
  await expect(page.locator('.part-card.out', { hasText: 'Backend API' })).toContainText('planned')
  await view(page, 'Links')
  const backend = page.locator('.part-node', { hasText: 'Backend API' })
  await expect(backend).toHaveClass(/planned.*out|out.*planned/)
  await expect(page.locator('.part-node', { hasText: 'Frontend' }).first()).toHaveClass(/actual/)
  const tests = page.locator('.part-node', { hasText: 'Tests' })
  await expect(tests).toHaveClass(/downstream/)
  await expect(tests).not.toHaveClass(/actual|out/)
  await expect(page.locator('.goal')).toContainText('Change the patient profile layout to be more compact')
  await page.locator('.choice-box.main .choice').click()
  await expect(page.locator('.status.resolved')).toContainText('Keep the approved scope')
  await expect(backend).not.toHaveClass(/planned/)
})

test('a read-only session offers a copy, not a send', async ({ page }) => {
  await view(page, 'All chats')
  await page.getByLabel('Last active').selectOption('live')
  await page.getByRole('searchbox').fill('protocol')
  for (const row of await page.locator('tr[data-session]').all()) {
    await row.click()
    if (await page.locator('.sheet').getByText('read-only session').count()) break
  }
  await expect(page.locator('.sheet').getByText('Example of a read-only session')).toBeVisible()
  await expect(page.getByPlaceholder('Send a message to this session')).toHaveCount(0)
})

test('new cards never take the focus while the user types', async ({ page }) => {
  await settings(page, { autoOpen: 'all' })
  await page.locator('.sheet').waitFor()
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  const box = page.getByRole('searchbox')
  await box.focus()
  for (const letter of 'patient profile') { await page.keyboard.type(letter); await page.waitForTimeout(90) }
  await expect(box).toBeFocused()
  await expect(box).toHaveValue('patient profile')
  await settings(page, { autoOpen: 'off' })
})

test('keys move through the cards, and typing in the answer box is not a shortcut', async ({ page }) => {
  await page.keyboard.press('j')
  const first = await page.locator('.sheet h2').textContent()
  await page.keyboard.press('j')
  await expect(page.locator('.sheet .line').first()).toBeVisible()
  await page.keyboard.press('k')
  await expect(page.locator('.sheet h2')).toHaveText(first!)
  const row = page.locator('.home .point', { hasText: 'How often should a failed import' }).first()
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('button', { name: 'Show all', exact: true }).click()
  await row.click()
  await page.getByLabel('Your own answer').fill('Try 1 time, then 2 more')
  await page.keyboard.press('Enter')
  await expect(page.locator('.status.resolved')).toContainText('Try 1 time, then 2 more')
})

test('number keys do nothing while the settings are open', async ({ page }) => {
  await page.locator('.home .point', { hasText: 'Which date should the timeline use' }).first().click()
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.keyboard.press('1')
  await page.waitForTimeout(600)
  await page.keyboard.press('Escape')
  await expect(page.locator('.sheet .status')).toHaveCount(0)
  await expect(page.locator('.sheet .choice-box')).toHaveCount(3)
})

test('several choices are sent together', async ({ page }) => {
  await page.getByRole('button', { name: 'Show all', exact: true }).click()
  await page.locator('.home .point', { hasText: 'Which checks should run' }).first().click()
  await page.getByLabel(/Totals/).check()
  await page.getByLabel(/Names/).check()
  await page.getByRole('button', { name: 'Send the answers' }).click()
  await expect(page.locator('.status.resolved')).toContainText('Totals, Names')
})

test('the scope editor saves a new version with its history', async ({ page }) => {
  await view(page, 'All chats')
  await page.getByRole('searchbox').fill('visit timeline')
  await page.locator('tr[data-session]').first().click()
  await page.getByRole('button', { name: 'Set a scope' }).click()
  await page.getByLabel('Frontend: allow').check()
  await page.getByLabel('Database: never').check()
  await page.getByRole('button', { name: 'Approve this scope' }).click()
  await expect(page.getByText('Only: Frontend')).toBeVisible()
  await expect(page.getByText('Never: Database')).toBeVisible()
  await page.getByRole('button', { name: 'History' }).click()
  await expect(page.getByText('Version 1', { exact: true })).toBeVisible()
})

test('eight open tabs still work', async ({ page, context }) => {
  for (let count = 0; count < 7; count += 1) {
    const tab = await context.newPage()
    await tab.goto('/')
    await expect(tab.locator('.note').first()).toBeVisible()
    await tab.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden' }); document.dispatchEvent(new Event('visibilitychange')) })
  }
  await page.locator('.note').first().click()
  await page.getByRole('tab', { name: 'Activity' }).click()
  await expect(page.locator('.details .facts-list li').first()).toBeVisible()
})

test('a page without the key waits between its tries', async ({ page, browser }) => {
  const other = await (await browser.newContext()).newPage()
  let count = 0
  other.on('request', () => { count += 1 })
  await other.goto(page.url())
  await expect(other.getByText('Please start the dashboard again')).toBeVisible()
  await other.waitForTimeout(1500)
  expect(count).toBeLessThan(12)
  await other.context().close()
})

test('a hidden tab still gets news at once', async ({ page, context }) => {
  const hidden = await context.newPage()
  await hidden.goto('/')
  await view(hidden, 'Map')
  await view(page, 'Map')
  await expect(hidden.locator('.cluster').first()).toBeVisible()
  await hidden.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden' }); document.dispatchEvent(new Event('visibilitychange')) })
  await hidden.waitForTimeout(500)
  await page.locator('.bubble').first().click()
  await page.getByRole('button', { name: 'Edit name and group' }).click()
  await page.getByLabel('Name', { exact: true }).fill('News for the hidden tab')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(hidden.locator('.bubble', { hasText: 'News for the hidden tab' })).toBeVisible({ timeout: 3000 })
})

test('speed with 500 sessions', async ({ page }) => {
  const start = Date.now()
  await page.reload()
  await page.locator('.note').first().waitFor()
  const load = Date.now() - start
  await view(page, 'Map')
  await page.locator('.bubble').first().waitFor()
  const times = await page.evaluate(async () => {
    const box = document.querySelector<HTMLInputElement>('input[type=search]')!
    const write = (text: string) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, text); box.dispatchEvent(new Event('input', { bubbles: true })) }
    const frame = () => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve)))
    const all: number[] = []
    for (let round = 0; round < 40; round += 1) { const begin = performance.now(); write(round % 2 ? '' : `voice ${round}`); await frame(); all.push(performance.now() - begin) }
    return all.sort((a, b) => a - b)
  })
  const p95 = times[Math.floor(times.length * 0.95)]!
  console.log(`load ${load} ms, search p95 ${Math.round(p95)} ms`)
  expect(load).toBeLessThan(2000)
  expect(p95).toBeLessThan(150)
})

test('home: what waits comes first, then the last active chats, and every chat is only in one group', async ({ page }) => {
  await expect(page.locator('.headline h2')).toHaveText(/^\d+ chats wait for you$/)
  await expect(page.getByRole('region', { name: 'Last active' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'To look at' })).toBeVisible()
  const ids = await page.locator('.home [data-session]').evaluateAll(rows => rows.map(row => row.getAttribute('data-session')))
  expect(new Set(ids).size).toBe(ids.length)
  await page.getByRole('button', { name: /running chats/ }).click()
  await expect(page.locator('.filter-count')).toContainText('of 500 chats')
  await expect(page.locator('tr[data-session]').first()).toContainText('Running')
})

test('one by one: the next point opens after "Next", and the way back works', async ({ page }) => {
  await page.getByRole('button', { name: /one by one/ }).click()
  await expect(page.locator('.steps')).toContainText(/1 of \d+/)
  const first = await page.locator('.sheet .where').textContent()
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await expect(page.locator('.steps')).toContainText(/2 of \d+/)
  await expect(page.locator('.sheet .where')).not.toHaveText(first!)
  await page.getByRole('button', { name: 'Back to home' }).click()
  await expect(page.locator('.headline')).toBeVisible()
})

/** Loads the page state again with a change, and stops the live changes. */
async function changeState(page: Page, change: (state: any) => void) {
  await page.route('**/api/stream', route => route.fulfill({ body: '' }))
  await page.route('**/api/state', async route => { const answer = await route.fetch(); const state = await answer.json(); change(state); await route.fulfill({ response: answer, json: state }) })
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
}

test('a filter of the table never hides a waiting chat on Home', async ({ page }) => {
  const headline = await page.locator('.headline h2').textContent()
  await view(page, 'All chats')
  await page.getByLabel('Project').selectOption({ index: 3 })
  await page.getByLabel('State').selectOption('Running')
  await view(page, 'Home')
  await expect(page.locator('.headline h2')).toHaveText(headline!)
  await page.getByRole('searchbox').fill('no such chat')
  await expect(page.locator('.headline h2')).toHaveText(/^0 of \d+ waiting chats fit your search$/)
})

test('after an answer, "next" goes on from the same place', async ({ page }) => {
  await page.keyboard.press('f')
  for (let count = 0; count < 30 && !(await page.locator('.sheet .choice-box').count()); count += 1) await page.keyboard.press('j')
  const place = Number((await page.locator('.steps').textContent())!.match(/(\d+) of/)![1])
  await page.locator('.choice-box .choice').first().click()
  await expect(page.locator('.status')).toBeVisible()
  await page.keyboard.press('j')
  await expect(page.locator('.steps')).toContainText(`${place} of`)
  await page.keyboard.press('Escape')
  await expect(page.locator('.headline')).toBeVisible()
})

test('a half written answer stays after other cards, and when the chat cannot take it for a moment', async ({ page }) => {
  await page.getByRole('button', { name: 'Show all', exact: true }).click()
  await page.locator('.home .point', { hasText: 'Which date should the timeline use' }).first().click()
  const box = page.getByLabel('Your own answer')
  await box.fill('Use the new da')
  await page.keyboard.press('Escape')
  await page.keyboard.press('j')
  await page.keyboard.press('k')
  await expect(box).toHaveValue('Use the new da')
  await box.focus()
  await changeState(page, state => { for (const session of state.sessions) session.capabilities = { ...session.capabilities, reply: false } })
  await expect(page.getByText('Your text stays here')).toBeVisible()
  await expect(box).toBeFocused()
  await page.keyboard.press('End')
  await page.keyboard.type('te is safer')
  await expect(box).toHaveValue('Use the new date is safer')
  await expect(page.locator('.toast')).toHaveCount(0)
})

test('a long question is shown in full', async ({ page }) => {
  const long = 'The import stopped in the middle. '.repeat(6) + 'Should I delete the old rows first?'
  await changeState(page, state => { const card = state.cards.find((item: any) => item.questions.length === 1 && ['new', 'presented'].includes(item.state)); card.questions[0].question = long; card.title = `${long.slice(0, 130)}…` })
  await page.getByRole('button', { name: 'Show all', exact: true }).click()
  await page.locator('.home .point', { hasText: 'The import stopped' }).click()
  await expect(page.locator('.sheet').getByText('Should I delete the old rows first?')).toBeVisible()
})

test('"later" and "done" can be taken back', async ({ page }) => {
  for (const name of ['Later (1 hour)', 'Mark as done']) {
    await page.locator('.note').first().click()
    const title = await page.locator('.sheet .where').textContent()
    await page.getByRole('button', { name }).click()
    await expect(page.locator('.sheet .where')).not.toHaveText(title!)
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect(page.locator('.sheet .where')).toHaveText(title!)
    await expect(page.locator('.steps')).toContainText(/1 of/)
    await page.keyboard.press('Escape')
  }
})

test('the keyboard follows the panel, and comes back', async ({ page }) => {
  const note = page.locator('.note').first()
  await note.focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.side')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(note).toBeFocused()
  await page.getByRole('button', { name: 'Settings' }).click()
  for (let count = 0; count < 45; count += 1) await page.keyboard.press('Tab')
  expect(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement?.closest('[role=dialog]'))).toBe(true)
})

test('text on the notes is easy to read, in light and dark', async ({ page }) => {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await page.waitForTimeout(300) // The colour of a note changes slowly.
    const worst = await page.evaluate(() => {
      const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
      const lightOf = (color: string) => { canvas.fillStyle = color; canvas.fillRect(0, 0, 1, 1); const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map(value => { const part = value / 255; return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! }
      return Math.min(...[...document.querySelectorAll('.note')].flatMap(note => [...note.querySelectorAll('strong, .note-top b, .note-foot')].map(part => { const [a, b] = [lightOf(getComputedStyle(note).backgroundColor), lightOf(getComputedStyle(part).color)]; return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) })))
    })
    expect(worst, colorScheme).toBeGreaterThan(4.5)
  }
})

test('the last active chats are on the first screen, the newest first', async ({ page }) => {
  await changeState(page, state => {
    const now = Date.now()
    state.cards = state.cards.filter((card: any) => ['new', 'presented'].includes(card.state)).slice(0, 3)
    state.sessions.forEach((session: any, index: number) => Object.assign(session, { execution: 'idle', pinned: index > 5 && index < 14, lastEventAt: now - (index + 1) * 3_600_000 - 60_000 }))
  })
  for (const size of [{ width: 775, height: 1035 }, { width: 1500, height: 950 }]) {
    await page.setViewportSize(size)
    const rows = page.getByRole('region', { name: 'Last active' }).locator('.chat')
    await expect(rows).toHaveCount(10)
    for (let index = 0; index < 8; index += 1) await expect(rows.nth(index)).toBeInViewport({ ratio: 1 })
    expect(await rows.locator('time').allTextContents()).toEqual(Array.from({ length: 10 }, (_, index) => `${index + 1} h ago`))
  }
})

test('the briefing tells the story of the chat, and the message of the agent opens after a click', async ({ page }) => {
  const note = page.locator('.home .note', { hasText: 'Goal:' }).filter({ hasText: 'write the tests for it now' }).first()
  await expect(note).toBeVisible({ timeout: 15_000 })
  await note.click()
  const briefing = page.getByRole('region', { name: 'Briefing' })
  await expect(briefing).toContainText('What this is about')
  await expect(briefing).toContainText('Not done: the page was not opened in a real browser.')
  await expect(briefing.locator('.wants')).toContainText('Do you want me to write the tests for it now?')
  await expect(page.locator('.said')).toHaveCount(0)
  await page.getByRole('button', { name: 'Show the last message of the agent' }).click()
  await expect(page.locator('.said')).toContainText('The first part works.')
})

test('a card shows the goal, the last message of the user, the numbers, the pull requests and the links', async ({ page }) => {
  await page.locator('.home .note').first().click()
  const sheet = page.locator('.sheet')
  await expect(sheet.locator('.goal')).toHaveText(/^Goal: \w+/)
  await expect(sheet.locator('.numbers')).toContainText(/Turns\d+Tokens[\d.]+M/)
  await expect(sheet.locator('.numbers')).toContainText(/Cost at API prices\$[\d.]+/)
  await expect(sheet.locator('.pr.merged')).toHaveCount(2)
  await expect(sheet.locator('.prs', { hasText: 'checks failed' }).or(sheet.locator('.prs', { hasText: '1 check failed' }))).toBeVisible()
  await expect(sheet.getByRole('link', { name: /^DEMO-\d+$/ })).toHaveAttribute('href', /atlassian\.net\/browse\/DEMO-/)
  await sheet.getByRole('button', { name: 'Show your last message' }).click()
  await expect(sheet.locator('.said').first()).toContainText('keep the old address of the page')
})

test('families: a chat shows who started it and what it started, and the lists put children below', async ({ page }) => {
  await view(page, 'All chats')
  const rows = page.locator('tr[data-session]')
  await expect(page.locator('tr[data-session="example-0000"]')).toBeAttached()
  const order = await rows.evaluateAll(items => items.map(item => item.getAttribute('data-session')))
  const at = order.indexOf('example-0000')
  expect(order.slice(at + 1, at + 4).sort()).toContain('example-0020')
  await page.locator('tr[data-session="example-0000"]').click()
  const family = page.locator('.sheet .family')
  await expect(family.locator('li')).toHaveCount(3)
  await expect(page.locator('.sheet')).toContainText(/All 4 chats together: [\d.]+M tokens, \$\d+/)
  await family.locator('button').first().click()
  await page.locator('.sheet').getByText('Started by').getByRole('button').click()
  await expect(page.locator('.sheet .family li')).toHaveCount(3)
})

test('all open pull requests are in one list, and a chat opens from it', async ({ page }) => {
  await view(page, 'Pull requests')
  await expect(page.locator('.home h2')).toHaveText('12 open pull requests')
  await expect(page.locator('.group h3').first()).toHaveText(/^Can be merged \(\d\)$/)
  await expect(page.locator('.group h3').last()).toHaveText(/^From other people/)
  await page.getByLabel('Search chats').fill('301')
  await expect(page.locator('.open-prs li')).toHaveCount(1)
  await page.locator('.pr-chats button').click()
  await expect(page.locator('.sheet h2')).toBeVisible()
})

test('costs: 7 or 30 days, each project, and each family', async ({ page }) => {
  await view(page, 'Costs')
  await expect(page.locator('.home h2')).toHaveText(/^\$[\d,]+ in 7 days$/)
  await expect(page.locator('.bars li')).toHaveCount(7)
  await page.getByRole('button', { name: '30 days' }).click()
  await expect(page.locator('.bars li')).toHaveCount(30)
  await expect(page.locator('.cost-lines').first()).toContainText('clinic-app')
  await page.locator('.bars li').last().focus()
  await page.keyboard.press('ArrowLeft')
  await expect(page.locator('.bars li').nth(28)).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.locator('.bars li').nth(28)).not.toBeFocused()
  await page.getByLabel('Search chats').fill('infrastructure')
  await expect(page.locator('.cost-lines').first().locator('tbody tr')).toHaveCount(1)
  await page.getByLabel('Search chats').fill('')
  await page.locator('.cost-lines').last().locator('button').first().click()
  await expect(page.locator('.sheet h2')).toBeVisible()
})

test('project impact: the parts that change come first, the others are closed, and a chat opens from its part', async ({ page }) => {
  await view(page, 'Project impact')
  await expect(page.locator('.impact-list h2')).toHaveText(/parts? changes? now/)
  const card = page.locator('.part-card').first()
  await expect(card.locator('.part-chats li').first()).toContainText(/changed|planned/)
  const quiet = page.locator('.quiet-parts')
  if (await quiet.count()) await expect(quiet.locator('summary')).toContainText('without a change')
  await card.locator('.part-name').click()
  await expect(page.locator('.part-panel')).toBeVisible()
  await card.locator('.part-chats .link').first().click()
  await expect(page.locator('.sheet h2')).toBeVisible()
  await expect(page.getByText('Shows one chat')).toBeVisible()
})

test('the map shows groups with active chats, and the old ones after a click', async ({ page }) => {
  await page.route('**/api/state', async route => {
    const answer = await route.fetch()
    const state = await answer.json()
    for (const session of state.sessions.filter((item: any) => item.connection !== 'live').slice(0, 3)) session.featureOverride = 'Forgotten work'
    await route.fulfill({ response: answer, json: state })
  })
  await page.reload()
  await view(page, 'Map')
  await expect(page.locator('.bubble').first()).toBeVisible()
  await expect(page.locator('.cluster', { hasText: 'Forgotten work' })).toHaveCount(0)
  await page.getByRole('button', { name: /Show \d+ groups? where nothing runs/ }).click()
  await expect(page.getByRole('button', { name: /Hide \d+ groups?/ })).toBeVisible()
})

for (const width of [380, 700, 875, 1600]) {
  test(`nothing is cut at ${width} pixels`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    for (const name of ['Home', 'All chats', 'Pull requests', 'Costs', 'Map', 'Project impact']) {
      await view(page, name)
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), name).toBeLessThanOrEqual(0)
      if (name === 'Project impact') expect(await page.locator('.impact-list').evaluate(list => list.scrollWidth - list.clientWidth)).toBeLessThanOrEqual(0)
      if (name === 'Project impact' && width === 380) {
        await page.locator('.part-name').first().click()
        expect((await page.locator('.part-panel').boundingBox())!.width).toBeGreaterThan(360)
        await page.locator('.part-panel').getByRole('button', { name: 'Close' }).click()
      }
    }
    await view(page, 'Home')
    const notes = await page.locator('.note').evaluateAll(items => items.map(item => { const box = item.getBoundingClientRect(); const own = item.parentElement!.getBoundingClientRect(); return box.right - own.right }))
    expect(Math.max(...notes)).toBeLessThanOrEqual(1)
    await page.locator('.note').first().click()
    await expect(page.locator('.sheet h2')).toBeInViewport()
  })
}
