import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { ClaudeAdapter, DesktopList } from '@acc/adapters'
import { ActionRouter, Engine } from '@acc/service'
import { tabView } from '../../packages/service/src/tab'
import { event, makeWorld, question } from '../helpers'

const desktopId = (number: number) => `local_00000000-0000-4000-8000-00000000000${number}`
const later = 60_000

/** Chat "a" asked something, and then Claude Desktop stopped its program. Chat "b" is on the screen. */
async function makeSleepingChat() {
  const world = await makeWorld()
  const { adapter, engine, router, session, sync } = world
  const opened: string[] = []
  let openResult = { ok: true, detail: '' }
  const real = new ClaudeAdapter('pc', () => 'no-such-program')
  Object.assign(adapter, { capabilities: real.capabilities.bind(real), open: async (target: { desktopId: string }) => { opened.push(target.desktopId); return openResult } })
  sync('a', { desktopId: desktopId(1), turnId: 't1', events: [event('a', 'turn.started', { turnId: 't1', text: 'Build it' }), event('a', 'turn.completed', { turnId: 't1', answer: 'It is ready.\n\nDo you want me to publish the page?', reason: 'answer' })] })
  sync('b', { desktopId: desktopId(2) })
  engine.saveSession({ ...session('a'), bridgeSeenAt: Date.now() - later, execution: 'idle' })
  engine.lastSync = Date.now()
  engine.refreshConnections(new Set())
  const card = () => world.cards('a').find(item => item.kind === 'decision')!
  const answer = (more = {}) => router.submit({ sessionId: session('a').id, cardId: card().id, revision: card().revision, text: 'Yes, go on', key: `answer-${Math.random()}`, back: 'b', ...more })
  const action = () => [...router.actions.values()].at(-1)!
  const wakeUp = (more = {}) => sync('a', { desktopId: desktopId(1), bootId: 7, events: [event('a', 'session.started', { cwd: '/repo', desktopId: desktopId(1) })], ...more })
  return { ...world, opened, card, answer, action, wakeUp, failToOpen: () => { openResult = { ok: false, detail: 'No app for this link' } } }
}

describe('an answer to a chat that sleeps', () => {
  test('the tab shows the choices, and says what a press does', async () => {
    const { engine } = await makeSleepingChat()
    const card = tabView(engine, 'b').asks.find(item => !item.isOwn)!
    expect(card.canReply).toBe(true)
    expect(card.choices.length).toBeGreaterThan(0)
    expect(card.note).toContain('It sleeps now')
  })

  test('opens the chat, gives the answer to its new program, and then shows the chat of the user again', async () => {
    const { answer, action, card, opened, wakeUp, sync } = await makeSleepingChat()
    expect(answer()).toMatchObject({ ok: true })
    expect(card()).toMatchObject({ state: 'sending', stateNote: 'Opening the chat' })
    expect(opened).toEqual([desktopId(1)])
    const { actions } = wakeUp()
    expect(actions.map(item => item.payload)).toEqual([{ type: 'message', text: 'Yes, go on', expectedTurnId: 't1' }])
    sync('a', { bootId: 7, received: [action().id], results: [{ id: action().id, ok: true, error: '' }] })
    expect(opened).toHaveLength(1)
    sync('a', { bootId: 7, received: [action().id], turnId: 't2', events: [event('a', 'turn.started', { turnId: 't2', text: 'Yes, go on' })] })
    expect(action().status).toBe('resolved')
    expect(card().state).toBe('resolved')
    expect(opened).toEqual([desktopId(1), desktopId(2)])
  })

  test('the chat is opened one time, and there is time for a slow start', async () => {
    const { answer, action, opened, router } = await makeSleepingChat()
    answer()
    router.checkTimeouts(Date.now() + 45_000)
    expect(action().status).toBe('queued')
    expect(opened).toHaveLength(1)
    router.checkTimeouts(Date.now() + 100_000)
    expect(action()).toMatchObject({ status: 'failed', error: 'The chat did not take the answer. Open it and answer there.' })
    expect(opened).toHaveLength(1)
  })

  test('without a chat to go back to, the opened chat stays on the screen', async () => {
    const { answer, action, opened, wakeUp, sync } = await makeSleepingChat()
    answer({ back: undefined })
    wakeUp()
    sync('a', { bootId: 7, received: [action().id], turnId: 't2', events: [event('a', 'turn.started', { turnId: 't2', text: 'Yes, go on' })] })
    expect(opened).toEqual([desktopId(1)])
  })

  test('says it when the chat cannot be opened', async () => {
    const { answer, action, card, failToOpen } = await makeSleepingChat()
    failToOpen()
    answer()
    await Promise.resolve()
    expect(action()).toMatchObject({ status: 'failed', error: 'The chat could not be opened: No app for this link' })
    expect(card().state).toBe('failed')
  })

  test('a program that stops just before the press is started again too', async () => {
    const { answer, action, engine, session, sync, router, opened } = await makeSleepingChat()
    sync('a', { desktopId: desktopId(1) })
    answer()
    expect(opened).toEqual([])
    engine.saveSession({ ...session('a'), bridgeSeenAt: Date.now() - later })
    router.checkTimeouts()
    expect(opened).toEqual([desktopId(1)])
    expect(action().status).toBe('queued')
  })
})

describe('a chat that took the answer but does not start', () => {
  async function makeStuckChat() {
    const world = await makeSleepingChat()
    world.sync('a', { desktopId: desktopId(1), bootId: 1 })
    world.answer()
    world.sync('a', { bootId: 1 })
    world.sync('a', { bootId: 1, received: [world.action().id], results: [{ id: world.action().id, ok: true, error: '' }] })
    return world
  }

  test('is opened after some seconds, and later the card comes back', async () => {
    const { action, card, opened, router } = await makeStuckChat()
    router.checkTimeouts(Date.now() + 2000)
    expect(opened).toEqual([])
    router.checkTimeouts(Date.now() + 9000)
    expect(opened).toEqual([desktopId(1)])
    router.checkTimeouts(Date.now() + 9000 + 61_000)
    expect(action().status).toBe('uncertain')
    expect(card().state).toBe('uncertain')
  })

  test('a chat that works on something else is left alone', async () => {
    const { action, engine, session, opened, router } = await makeStuckChat()
    engine.saveSession({ ...session('a'), execution: 'running' })
    router.checkTimeouts(Date.now() + 500_000)
    expect(opened).toEqual([])
    expect(action().status).toBe('acknowledged')
  })
})

describe('several answers', () => {
  /** Chats "a" and "c" sleep, "b" is on the screen. */
  async function makeTwoSleepers() {
    const world = await makeWorld(['a', 'b', 'c'])
    const { adapter, engine, router, session, sync } = world
    const opened: string[] = []
    const real = new ClaudeAdapter('pc', () => 'no-such-program')
    Object.assign(adapter, { capabilities: real.capabilities.bind(real), open: async (target: { desktopId: string }) => { opened.push(target.desktopId); return { ok: true, detail: '' } } })
    for (const [index, name] of ['a', 'b', 'c'].entries()) sync(name, { desktopId: desktopId(index + 1) })
    for (const name of ['a', 'c']) engine.saveSession({ ...session(name), bridgeSeenAt: Date.now() - later, execution: 'idle' })
    engine.lastSync = Date.now()
    engine.refreshConnections(new Set())
    const send = (name: string, back?: string) => router.submit({ sessionId: session(name).id, text: `Go on, ${name}`, key: `message-${name}`, back })
    const work = (name: string, number: number) => {
      sync(name, { desktopId: desktopId(number), bootId: 7 })
      sync(name, { bootId: 7, received: [`message-${name}`], results: [{ id: `message-${name}`, ok: true, error: '' }] })
      sync(name, { bootId: 7, received: [`message-${name}`], turnId: 't9', events: [event(name, 'turn.started', { turnId: 't9', text: `Go on, ${name}` })] })
    }
    return { ...world, opened, send, work }
  }

  test('open one chat after the other, and the chat of the user comes back at the end', async () => {
    const { opened, send, work, router } = await makeTwoSleepers()
    send('a', 'b')
    send('c', 'b')
    router.checkTimeouts(Date.now() + 40_000)
    expect(opened).toEqual([desktopId(1)])
    expect(router.actions.get('message-c')!.status).toBe('queued')
    work('a', 1)
    expect(opened).toEqual([desktopId(1), desktopId(3)])
    work('c', 3)
    expect(opened).toEqual([desktopId(1), desktopId(3), desktopId(2)])
    expect([...router.actions.values()].map(action => action.status)).toEqual(['resolved', 'resolved'])
  })

  test('when the first chat does not start, the second one still gets its turn', async () => {
    const { opened, send, router } = await makeTwoSleepers()
    send('a', 'b')
    send('c', 'b')
    router.checkTimeouts(Date.now() + 91_000)
    router.checkTimeouts(Date.now() + 92_000)
    expect(router.actions.get('message-a')!.status).toBe('failed')
    expect(router.actions.get('message-c')!.status).toBe('queued')
    expect(opened).toEqual([desktopId(1), desktopId(3)])
  })

  test('the screen does not jump back when the user works in the opened chat', async () => {
    const { opened, send, sync, router } = await makeTwoSleepers()
    send('a', 'b')
    sync('a', { desktopId: desktopId(1), bootId: 7 })
    sync('a', { bootId: 7, received: ['message-a'], turnId: 't5', events: [event('a', 'turn.started', { turnId: 't5', text: 'My own words' }, Date.now() + 2)], results: [{ id: 'message-a', ok: true, error: '' }] })
    router.checkTimeouts(Date.now() + 1000)
    sync('a', { bootId: 7, received: ['message-a'], turnId: 't6', events: [event('a', 'turn.started', { turnId: 't6', text: 'Go on, a' }, Date.now() + 5)] })
    expect(router.actions.get('message-a')!.status).toBe('resolved')
    expect(opened).toEqual([desktopId(1)])
  })

  test('after a restart, an old answer opens nothing', async () => {
    const { db, engine, send, sync, session } = await makeTwoSleepers()
    engine.saveSession({ ...session('a'), bridgeSeenAt: Date.now() })
    send('a')
    sync('a', { desktopId: desktopId(1), bootId: 7 })
    sync('a', { bootId: 7, received: ['message-a'], results: [{ id: 'message-a', ok: true, error: '' }] })
    const opened: string[] = []
    const again = new Engine(db, { ...engine.adapter, open: async (target: { desktopId: string }) => { opened.push(target.desktopId); return { ok: true, detail: '' } } } as never, 'pc')
    const router = new ActionRouter(again)
    expect(router.actions.get('message-a')!.status).toBe('uncertain')
    router.checkTimeouts(Date.now() + 9000)
    router.checkTimeouts(Date.now() + 5 * 86_400_000)
    expect(opened).toEqual([])
  })

  test('a command that starts no turn is not a problem', async () => {
    const { opened, engine, router, sync, session } = await makeTwoSleepers()
    engine.saveSession({ ...session('a'), bridgeSeenAt: Date.now() })
    router.submit({ sessionId: session('a').id, text: '/compact', key: 'message-a' })
    sync('a', { desktopId: desktopId(1), bootId: 7 })
    sync('a', { bootId: 7, received: ['message-a'], results: [{ id: 'message-a', ok: true, error: '' }] })
    router.checkTimeouts(Date.now() + 9000)
    router.checkTimeouts(Date.now() + 90_000)
    expect(opened).toEqual([])
    expect(router.actions.get('message-a')!.status).toBe('acknowledged')
  })
})

describe('texts that start with a slash', () => {
  const send = (world: Awaited<ReturnType<typeof makeSleepingChat>>, text: string) => world.answer({ text })
  const take = ({ sync, action }: Awaited<ReturnType<typeof makeSleepingChat>>) => { sync('a', { desktopId: desktopId(1), bootId: 7 }); sync('a', { bootId: 7, received: [action().id], results: [{ id: action().id, ok: true, error: '' }] }) }

  test('after a command without a turn, the chat of the user comes back at once', async () => {
    const world = await makeSleepingChat()
    send(world, '/compact')
    take(world)
    world.router.checkTimeouts()
    expect(world.opened).toEqual([desktopId(1), desktopId(2)])
  })

  test('an answer that starts with a path is a normal answer', async () => {
    const world = await makeSleepingChat()
    world.sync('a', { desktopId: desktopId(1), bootId: 7 })
    send(world, '/home/me/x.ts is wrong, fix it')
    take(world)
    world.router.checkTimeouts(Date.now() + 9000)
    expect(world.opened).toEqual([desktopId(1)])
    world.router.checkTimeouts(Date.now() + 80_000)
    expect(world.action().status).toBe('uncertain')
  })
})

test('an answer from the page does not become the goal of a chat without a known goal', async () => {
  const { engine, router, session, sync } = await makeWorld()
  engine.saveSession({ ...session('a'), goal: '', turnAt: 0 })
  sync('a')
  router.submit({ sessionId: session('a').id, text: 'Yes', key: 'answer-yes' })
  sync('a')
  sync('a', { received: ['answer-yes'], turnId: 't1', events: [event('a', 'turn.started', { turnId: 't1', text: 'Yes' })] })
  expect(router.actions.get('answer-yes')!.status).toBe('resolved')
  expect(session('a').goal).toBe('')
})

describe('what cannot be woken', () => {
  const capabilities = (more: object) => new ClaudeAdapter('pc', () => 'no-such-program').capabilities({ nativeId: 'x', desktopId: desktopId(1), isBridgeLive: false, ...more })

  test('a terminal chat, and a chat whose program runs without the mod', () => {
    expect(capabilities({}).wake).toBe(true)
    expect(capabilities({ desktopId: null }).wake).toBeFalsy()
    expect(capabilities({ isRunning: true }).wake).toBeFalsy()
    expect(capabilities({ desktopId: '../../x' }).wake).toBeFalsy()
    expect(capabilities({ hasMod: false }).wake).toBeFalsy()
  })

  test('the old id of a chat after a step back', async () => {
    const list = mkdtempSync(join(tmpdir(), 'acc-list-'))
    writeFileSync(join(list, `${desktopId(1)}.json`), JSON.stringify({ sessionId: desktopId(1), cliSessionId: 'new', priorCliSessionIds: ['old'], cwd: '/repo', createdAt: 5, lastActivityAt: 9, title: 'Shop' }))
    const adapter = new ClaudeAdapter('pc', () => 'no-such-program', new DesktopList(() => list))
    await adapter.discover()
    const wakes = (nativeId: string) => adapter.capabilities({ nativeId, desktopId: desktopId(1), isBridgeLive: false }).wake
    expect([wakes('new'), wakes('old')]).toEqual([true, undefined])
  })

  test('a question dialog ended together with its program', async () => {
    const { engine, sync, session, router, cards } = await makeSleepingChat()
    sync('a', { desktopId: desktopId(1), events: [event('a', 'question.asked', { requestId: 'q', questions: [question()] })], open: ['q'] })
    const card = cards('a').find(item => item.requestId === 'q')!
    engine.saveSession({ ...session('a'), capabilities: { ...session('a').capabilities, reply: false, wake: true } })
    expect(router.submit({ sessionId: card.sessionId, cardId: card.id, revision: card.revision, optionId: 'q0', key: 'question-1' })).toMatchObject({ ok: false, code: 'unsupported' })
  })
})
