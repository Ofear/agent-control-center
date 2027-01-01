import { expect, mock, test } from 'claude-code/testing'
import { costText, shortNumber } from './tab'

const pane = (placement = 'dock') => ({
  plugin: 'control-center', component: 'Pane', requestId: 'control-center', surface: 'desktop',
  props: { title: 'Control Center', isFocused: false, bodyColumns: 60, placement, scroll: { offset: 0, bodyRows: 40 }, view: {} },
}) as any

const card = (id: string, more = {}) => ({ id, sessionId: `s-${id}`, revision: 1, name: `Chat ${id}`, goal: 'Build the shop', title: `Question ${id}?`, text: 'Why I ask', age: '5 min', foot: 'Shop', isDanger: false, note: '', briefing: { about: 'A page', done: ['Ready'], wants: 'Pick one' }, isBriefing: false, isOwn: false, canReply: true, canOpen: true, choices: [{ id: 'q0', label: 'Yes', text: 'Fast', isBest: true }, { id: 'q1', label: 'No', text: '', isBest: false }], ...more })
const chat = (id: string, more = {}) => ({ id, name: `Chat ${id}`, note: '', place: '', age: '1 h', tone: 'calm', isOwn: false, canOpen: true, ...more })

const pr = (number: number, more = {}) => ({ url: `https://github.com/acme/shop/pull/${number}`, repo: 'acme/shop', number, title: 'Orders', state: 'open', note: 'checks passed', isOwn: true, ...more })
const numbers = (more = {}) => ({ startedAt: 1, turns: 34, lastMessage: 'Use the old address', models: ['claude-opus-5-6'], tokens: { total: 278_400_000, written: 2_100_000, fresh: 1, reread: 1 }, cost: 130.9, isCostPartial: false, prs: [], links: [], ...more })

type Options = { entrypoint?: string; isOff?: boolean; closed?: string[]; hasProgram?: boolean; view?: any; reply?: (path: string, body: any) => any; hasNode?: boolean; facts?: any; limits?: any[] }

/** The engine and the running program, both made up. */
function makeWorld(on: any, { entrypoint = 'claude-desktop', isOff = false, closed = [], hasProgram = true, view = { asks: [card('a'), card('b')], looks: [], recent: [chat('c')], running: 1, chats: 3 }, reply = () => ({ ok: true }), hasNode = true, facts = numbers(), limits = [] }: Options = {}) {
  const seen = { opened: 0, programs: [] as string[], calls: [] as { path: string; body: any }[], facts: [] as string[], isOpen: true }
  const clock = mock.clock(on)
  const saved: Record<string, unknown> = { 'is-off': isOff, 'closed-chats': closed }
  on('store.get', (_: any, e: any) => ({ value: saved[e.key] }))
  on('store.set', (_: any, e: any) => { saved[e.key] = e.value; return { value: undefined } })
  mock.env(on, { HOME: '/home/me', CLAUDE_CODE_ENTRYPOINT: entrypoint })
  on('command.register', () => ({ value: { command: 'control-center' } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'own' }))
  on('session.usage', () => ({ value: { rateLimits: limits } }))
  on('ui.open', () => { seen.opened += 1; return { value: { isPlaced: true } } })
  on('ui.close', () => ({ value: undefined }))
  on('fs.read', (_: any, e: any) => ({ value: String(e.path).endsWith('bridge.json') ? JSON.stringify({ url: 'http://127.0.0.1:4870', token: 't', roots: [] }) : '{}' }))
  on('fs.stat', () => ({ value: hasProgram ? { isFile: true } : null }))
  on('fs.write', () => ({ value: undefined }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_ROOT: '/plugin' } }))
  on('process.run', (_: any, e: any) => {
    const args = (e.args ?? e.command ?? e.argv) as string[]
    if (args.includes('--version')) return { value: { exitCode: 0, stdout: hasNode ? 'v24.1.0' : 'v18.0.0', stderr: '' } }
    seen.programs.push(args.slice(2).join(' '))
    return { value: { exitCode: 0, stdout: 'ok', stderr: '' } }
  })
  on('http.fetch', async (_: any, e: any) => {
    const path = new URL(e.url).pathname
    const body = JSON.parse(e.body ?? e.init?.body ?? '{}')
    if (!seen.isOpen) throw new Error('closed')
    if (path === '/bridge/sync') return { value: { ok: true, status: 200, text: '{"policy":null,"actions":[]}' } }
    if (path === '/bridge/tab/facts') {
      seen.facts.push(body.id)
      return facts ? { value: { ok: true, status: 200, text: JSON.stringify(facts) } } : { value: { ok: false, status: 404, text: '' } }
    }
    if (path !== '/bridge/tab') seen.calls.push({ path, body })
    return { value: { ok: true, status: 200, text: JSON.stringify(path === '/bridge/tab' ? view : await reply(path, body)) } }
  })
  return { seen, clock, saved, show: (next: any) => { view = next } }
}
const start = ($: any) => $.session.start({ cwd: '/work', surface: null, isInteractive: false })

test('the tab opens by itself in Claude Desktop, one time', async ($, on) => {
  const { seen } = makeWorld(on)
  await start($)
  await start($)
  expect(seen.opened).toBe(1)
})

test('it does not open by itself in a terminal', async ($, on) => {
  const { seen } = makeWorld(on, { entrypoint: 'cli' })
  await start($)
  expect(seen.opened).toBe(0)
})

test('it stays closed in new chats after "stop"', async ($, on) => {
  const { seen } = makeWorld(on, { isOff: true })
  await start($)
  expect(seen.opened).toBe(0)
})

test('the tab starts the program without a browser window, and shows the chats', async ($, on) => {
  const { seen, clock } = makeWorld(on)
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  expect(seen.programs).toEqual(['--background --no-open'])
  expect((await ui.find({ type: 'Text', text: /chats wait for you/ }))?.text).toBe('2 chats wait for you')
  expect(await ui.find({ type: 'Button', key: 'card-a' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'chat-c' })).toBeDefined()
  await ui.unmount()
})

test('a choice goes to the chat that asked', async ($, on) => {
  const { seen, clock } = makeWorld(on)
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  await ui.press({ key: 'card-b' })
  await ui.press({ key: 'b:q1' })
  await clock.advance(100)
  expect(seen.calls).toHaveLength(1)
  expect(seen.calls[0]).toMatchObject({ path: '/bridge/tab/answer', body: { sessionId: 's-b', cardId: 'b', revision: 1, optionId: 'q1', confirmed: false } })
  await ui.unmount()
})

test('an own answer is sent as text', async ($, on) => {
  const { seen, clock } = makeWorld(on)
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  await ui.press({ key: 'card-a' })
  await ui.input({ key: 'own-a', text: 'Use blue', kind: 'submit' } as any)
  await clock.advance(100)
  expect(seen.calls[0]!.body).toMatchObject({ cardId: 'a', text: 'Use blue' })
  await ui.unmount()
})

test('a big change asks one time more', async ($, on) => {
  const { seen, clock } = makeWorld(on, { reply: (_, body) => (body.confirmed ? { ok: true } : { ok: false, code: 'confirm', message: 'This can change a lot' }) })
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  await ui.press({ key: 'card-a' })
  await ui.press({ key: 'a:q0' })
  await clock.advance(100)
  expect(await ui.find({ type: 'Text', text: /Yes, send/ })).toBeDefined()
  await ui.press({ key: 'a:q0' })
  await clock.advance(100)
  expect(seen.calls.map(call => call.body.confirmed)).toEqual([false, true])
  await ui.unmount()
})

test('a closed program is told, and one button starts it', async ($, on) => {
  const { seen, clock } = makeWorld(on)
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  seen.isOpen = false
  await clock.advance(9000)
  expect(await ui.find({ type: 'Text', text: /It is closed/ })).toBeDefined()
  seen.isOpen = true
  await ui.press({ key: 'start' })
  await clock.advance(100)
  expect(seen.programs).toHaveLength(2)
  expect(await ui.find({ type: 'Text', text: /chats wait for you/ })).toBeDefined()
  await ui.unmount()
})

test('without Node.js the tab says what to install', async ($, on) => {
  const { seen, clock } = makeWorld(on, { hasNode: false })
  seen.isOpen = false
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  expect(await ui.find({ type: 'Text', text: /needs Node\.js 22\.13/ })).toBeDefined()
  await ui.unmount()
})

test('a small tab shows only the number', async ($, on) => {
  const { clock } = makeWorld(on)
  await start($)
  const ui = await $.ui.mount(pane('widget'))
  await clock.advance(100)
  expect((await ui.findAll({ type: 'Button' })).length).toBe(0)
  expect(await ui.find({ type: 'Text', text: /2 chats wait for you/ })).toBeDefined()
  await ui.unmount()
})

test('in a terminal the command opens the browser', async ($, on) => {
  const { seen } = makeWorld(on, { entrypoint: 'cli' })
  await start($)
  await $.command.run({ command: 'control-center', args: '' } as any)
  expect(seen.opened).toBe(0)
  expect(seen.programs).toEqual(['--background'])
})

test('"stop" closes the program, and the next chat opens no tab', async ($, on) => {
  const { seen, saved } = makeWorld(on)
  await start($)
  await $.command.run({ command: 'control-center', args: 'stop' } as any)
  expect(seen.programs).toEqual(['--stop'])
  expect(saved['is-off']).toBe(true)
})

const world = (asks: any[]) => ({ asks, looks: [], recent: [], running: 0, chats: 3 })

test('a new card does not close the card where the user writes', async ($, on) => {
  const { clock, show } = makeWorld(on)
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  await ui.press({ key: 'card-a' })
  show(world([card('new'), card('a'), card('b')]))
  await clock.advance(3000)
  expect(await ui.find({ type: 'Input', key: 'own-a' })).toBeDefined()
  expect(await ui.find({ type: 'Input', key: 'own-new' })).toBeUndefined()
  await ui.unmount()
})

test('after "stop", a tab that is drawn for the first time does not start the program', async ($, on) => {
  const { seen, clock } = makeWorld(on, { isOff: true })
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  expect(seen.programs).toEqual([])
  await ui.unmount()
})

test('a "Yes" for the old text does not send the new text', async ($, on) => {
  const { seen, clock, show } = makeWorld(on, { reply: (_, body) => (body.confirmed ? { ok: true } : { ok: false, code: 'confirm', message: 'This can change a lot' }) })
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  await ui.press({ key: 'card-a' })
  await ui.press({ key: 'a:q0' })
  show(world([card('a', { revision: 2 })]))
  await clock.advance(3000)
  await ui.press({ key: 'a:q0' })
  await clock.advance(100)
  expect(seen.calls.map(call => [call.body.revision, call.body.confirmed])).toEqual([[1, false], [2, false]])
  await ui.unmount()
})

test('two cards of one chat count as one chat', async ($, on) => {
  const { clock } = makeWorld(on, { view: world([card('a'), card('b', { sessionId: 's-a' })]) })
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  expect(await ui.find({ type: 'Text', text: /^1 chat waits for you/ })).toBeDefined()
  await ui.unmount()
})

test('a start problem is not shown when the chats are there', async ($, on) => {
  const { clock } = makeWorld(on, { hasNode: false })
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  expect(await ui.find({ type: 'Text', text: /needs Node/ })).toBeUndefined()
  await ui.unmount()
})

test('a tab that the user closed does not come back in the same chat', async ($, on) => {
  const { seen } = makeWorld(on, { closed: ['own'] })
  await start($)
  expect(seen.opened).toBe(0)
})

test('"stop" without the program inside says what to do', async ($, on) => {
  const { seen } = makeWorld(on, { hasProgram: false, entrypoint: 'cli' })
  await start($)
  const result = await $.command.run({ command: 'control-center', args: 'stop' } as any)
  expect((result as any).text).toContain('Close the window of the program')
  expect(seen.opened).toBe(0)
})

test('after an answer no other card opens under the mouse', async ($, on) => {
  const { seen, clock, show } = makeWorld(on, { reply: () => { show(world([card('b')])); return { ok: true } } })
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  await ui.press({ key: 'card-a' })
  await ui.press({ key: 'a:q0' })
  await clock.advance(3000)
  expect(seen.calls).toHaveLength(1)
  expect(await ui.find({ type: 'Button', key: 'card-b' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'b:q0' })).toBeUndefined()
  await ui.unmount()
})

test('an answer is sent also while another chat opens', async ($, on) => {
  let finishOpen = () => {}
  const isOpened = new Promise<void>(resolve => { finishOpen = resolve })
  const { seen, clock } = makeWorld(on, { reply: path => (path.endsWith('/open') ? isOpened.then(() => ({ ok: true })) : { ok: true }) })
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  const opening = ui.press({ key: 'chat-c' })
  await ui.press({ key: 'card-a' })
  await ui.input({ key: 'own-a', text: 'Use blue', kind: 'submit' } as any)
  await clock.advance(100)
  expect(seen.calls.map(call => call.path)).toEqual(['/bridge/tab/open', '/bridge/tab/answer'])
  finishOpen()
  await opening
  await ui.unmount()
})

test('the way back shows all chats again', async ($, on) => {
  const { clock } = makeWorld(on)
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  await ui.press({ key: 'card-b' })
  expect(await ui.find({ type: 'Button', key: 'card-a' })).toBeUndefined()
  await ui.press({ key: 'back' })
  expect(await ui.find({ type: 'Button', key: 'card-a' })).toBeDefined()
  await ui.unmount()
})

test('with many waiting chats the rest is behind one button', async ($, on) => {
  const { clock } = makeWorld(on, { view: world(Array.from({ length: 10 }, (_, place) => card(`n${place}`))) })
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  expect(await ui.find({ type: 'Button', key: 'card-n9' })).toBeUndefined()
  await ui.press({ key: 'all' })
  expect(await ui.find({ type: 'Button', key: 'card-n9' })).toBeDefined()
  await ui.unmount()
})

test('without the program inside, "Start it" says what to do', async ($, on) => {
  const { seen, clock } = makeWorld(on, { hasProgram: false })
  seen.isOpen = false
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  expect(await ui.find({ type: 'Text', text: /Start the Agent Control Center program/ })).toBeDefined()
  await ui.unmount()
})

test('an old problem goes away when the chats change', async ($, on) => {
  const { clock, show } = makeWorld(on, { reply: () => ({ ok: false, code: 'stale', message: 'The card changed' }) })
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  await ui.press({ key: 'card-a' })
  await ui.press({ key: 'a:q0' })
  await clock.advance(100)
  expect(await ui.find({ type: 'Text', text: /The card changed/ })).toBeDefined()
  show(world([]))
  await clock.advance(3000)
  expect(await ui.find({ type: 'Text', text: /The card changed/ })).toBeUndefined()
  await ui.unmount()
})

test('the briefing comes first, and the message of the agent after a press', async ($, on) => {
  const { clock } = makeWorld(on)
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  await ui.press({ key: 'card-a' })
  expect(await ui.find({ type: 'Text', text: /^A page$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Pick one$/ })).toBeDefined()
  expect(await ui.find({ type: 'Markdown', key: 'text-a' })).toBeUndefined()
  await ui.press({ key: 'message' })
  expect(await ui.find({ type: 'Markdown', key: 'text-a' })).toBeDefined()
  await ui.unmount()
})

test('a card without a briefing asks for one, and shows the message until it is ready', async ($, on) => {
  const { seen, clock } = makeWorld(on, { view: world([card('a', { briefing: null, isBriefing: true })]) })
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  await ui.press({ key: 'card-a' })
  await clock.advance(100)
  expect(seen.calls).toEqual([{ path: '/bridge/tab/card', body: { id: 'a', do: 'brief' } }])
  expect(await ui.find({ type: 'Text', text: /Writing a short briefing/ })).toBeDefined()
  expect(await ui.find({ type: 'Markdown', key: 'text-a' })).toBeDefined()
  await ui.unmount()
})

test('an open card shows the goal, the numbers, the pull requests and the links', async ($, on) => {
  const links = [{ url: 'https://acme.atlassian.net/browse/SHOP-1', kind: 'Issue', label: 'SHOP-1' }]
  const { seen, clock } = makeWorld(on, { facts: numbers({ prs: [pr(1), pr(2, { state: 'merged', note: '', isOwn: false })], links }), limits: [{ kind: 'five_hour', percentUsed: 23.6 }, { kind: 'seven_day', percentUsed: 41 }, { kind: 'other', percentUsed: 5 }] })
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  expect(await ui.find({ type: 'Text', text: 'Your plan: 24% of 5 hours, 41% of the week used' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Goal: Build the shop' })).toBeDefined()
  await ui.press({ key: 'card-a' })
  await clock.advance(100)
  expect(seen.facts).toEqual(['s-a', 's-a'])
  expect(await ui.find({ type: 'Text', text: 'Goal: Build the shop' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '34 turns · 278M tokens (2.1M written) · about $131 at API prices, inside your plan · opus-5-6' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '2 pull requests' })).toBeDefined()
  expect(await ui.find({ type: 'Link', text: /shop #1/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'only mentioned' })).toBeDefined()
  expect(await ui.find({ type: 'Link', text: /SHOP-1/ })).toBeDefined()
})

test('many pull requests are behind a button', async ($, on) => {
  const { clock } = makeWorld(on, { facts: numbers({ prs: Array.from({ length: 12 }, (_, index) => pr(index + 1)) }) })
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  await ui.press({ key: 'card-a' })
  await clock.advance(100)
  expect(await ui.find({ type: 'Link', text: /shop #9/ })).toBeUndefined()
  await ui.press({ key: 'links' })
  expect(await ui.find({ type: 'Link', text: /shop #12/ })).toBeDefined()
})

test('without the numbers, the card still works', async ($, on) => {
  const { seen, clock } = makeWorld(on, { facts: null })
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  await ui.press({ key: 'card-a' })
  await clock.advance(100)
  expect(await ui.find({ type: 'Text', text: 'The numbers of this chat could not be read.' })).toBeDefined()
  await ui.press({ key: 'a:q0' })
  expect(seen.calls.at(-1)).toMatchObject({ path: '/bridge/tab/answer', body: { optionId: 'q0', back: 'own' } })
})

test('the last message of the user is above the one of the agent', async ($, on) => {
  const { clock } = makeWorld(on)
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  await ui.press({ key: 'card-a' })
  await clock.advance(100)
  expect(await ui.find({ type: 'Markdown', text: 'Use the old address' })).toBeUndefined()
  await ui.press({ key: 'own-message' })
  expect(await ui.find({ type: 'Markdown', text: 'Use the old address' })).toBeDefined()
  await ui.press({ key: 'own-message' })
  expect(await ui.find({ type: 'Markdown', text: 'Use the old address' })).toBeUndefined()
})

test('short numbers and the cost read well', () => {
  expect([12, 950, 4200, 999_400, 999_700, 278_400_000, 999_600_000].map(shortNumber)).toEqual(['12', '950', '4.2K', '999K', '1M', '278M', '1B'])
  expect([{ cost: 0, isCostPartial: true }, { cost: 0.001, isCostPartial: false }, { cost: 4.5, isCostPartial: false }, { cost: 130.9, isCostPartial: true }].map(costText)).toEqual(['cost not known', 'less than $0.01 at API prices', 'about $4.50 at API prices', 'more than $131 at API prices'])
})

test('a card shows who started the chat, and its own chats with their sum', async ($, on) => {
  const below = [chat('k1', { level: 0, tone: 'ask' }), chat('k2', { level: 1 })]
  const family = { chats: 4, cost: 212.4, isCostPartial: false, tokens: { total: 560_000_000 }, prs: [pr(1), pr(7, { from: 'Chat k2' })] }
  const { seen, clock } = makeWorld(on, { view: world([card('a', { startedBy: { id: 'boss', name: 'The boss' }, below, hiddenBelow: 1, family: 'started by The boss · 2 chats below, 1 waits' })]), facts: numbers({ prs: [pr(1)] }), reply: (path: string) => (path === '/bridge/tab/family' ? family : { ok: true }) })
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  expect(await ui.find({ type: 'Text', text: 'Shop · started by The boss · 2 chats below, 1 waits' })).toBeDefined()
  await ui.press({ key: 'card-a' })
  await clock.advance(100)
  expect(await ui.find({ type: 'Text', text: '3 chats started from here' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'All 4 chats together: 560M tokens · about $212 at API prices · 1 of them archived' })).toBeDefined()
  expect(await ui.find({ type: 'Link', text: /shop #7/ })).toBeDefined()
  await ui.press({ key: 'parent' })
  expect(seen.calls.at(-1)).toEqual({ path: '/bridge/tab/open', body: { id: 'boss' } })
})

test('the list of all open pull requests starts with what the user can do', async ($, on) => {
  const item = (number: number, more = {}) => ({ pr: pr(number, more), chats: [{ id: `c${number}`, name: `Chat of ${number}` }] })
  const list = { count: 3, unanswered: 1, groups: [{ title: 'Can be merged', items: [item(2)] }, { title: 'State not known', items: [item(1), item(3)] }] }
  const { seen, clock } = makeWorld(on, { view: { ...world([card('a')]), prs: 4 }, reply: (path: string) => (path === '/bridge/tab/prs' ? list : { ok: true }) })
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  await ui.press({ key: 'prs' })
  await clock.advance(100)
  expect(seen.calls.filter(call => call.path === '/bridge/tab/prs').map(call => call.body.withStates)).toEqual([false, true])
  for (const text of ['3 open pull requests', 'Can be merged (1)', 'State not known (2)', 'GitHub gave no state for 1 of them. Your login may not see these repositories.']) expect(await ui.find({ type: 'Text', text })).toBeDefined()
  await ui.press({ key: 'pr-chat-https://github.com/acme/shop/pull/2' })
  expect(seen.calls.at(-1)).toEqual({ path: '/bridge/tab/open', body: { id: 'c2' } })
  await ui.press({ key: 'back' })
  expect(await ui.find({ type: 'Button', key: 'card-a' })).toBeDefined()
})

test('a list that cannot be read is not an empty list', async ($, on) => {
  const { clock } = makeWorld(on, { view: { ...world([card('a')]), prs: 4 }, reply: (path: string) => { if (path === '/bridge/tab/prs') throw new Error('broken'); return { ok: true } } })
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  await ui.press({ key: 'prs' })
  await clock.advance(100)
  expect(await ui.find({ type: 'Text', text: 'The list could not be read.' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^0 open/ })).toBeUndefined()
})

test('a slow list does not touch another card, and the user can come back to it', async ($, on) => {
  const waiting: (() => void)[] = []
  const list = { count: 0, unanswered: 0, groups: [] }
  const { clock } = makeWorld(on, { view: { ...world([card('a')]), prs: 4 }, reply: (path: string) => (path === '/bridge/tab/prs' ? new Promise(resolve => waiting.push(() => resolve(list))) : path === '/bridge/tab/answer' ? { ok: false, code: 'stale', message: 'This question changed.' } : { ok: true }) })
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  await ui.press({ key: 'prs' })
  await ui.press({ key: 'back' })
  await ui.press({ key: 'prs' })
  waiting[0]!()
  await clock.advance(100)
  expect(await ui.find({ type: 'Text', text: /gave no answer|could not be read/ })).toBeUndefined()
  await ui.press({ key: 'back' })
  await ui.press({ key: 'card-a' })
  await ui.press({ key: 'a:q0' })
  await clock.advance(100)
  for (const go of waiting) go()
  await clock.advance(100)
  expect(await ui.find({ type: 'Text', text: 'This question changed.' })).toBeDefined()
})

test('the sum of a family is there also when all its chats are archived', async ($, on) => {
  const family = { chats: 3, cost: 20, isCostPartial: false, tokens: { total: 1_000_000 }, prs: [] }
  const { clock } = makeWorld(on, { view: world([card('a', { below: [], hiddenBelow: 2 })]), reply: (path: string) => (path === '/bridge/tab/family' ? family : { ok: true }) })
  await start($)
  const ui = await $.ui.mount(pane())
  await clock.advance(100)
  await ui.press({ key: 'card-a' })
  await clock.advance(100)
  expect(await ui.find({ type: 'Text', text: 'All 3 chats together: 1M tokens · about $20 at API prices · 2 of them archived' })).toBeDefined()
})
