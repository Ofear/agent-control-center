import { afterEach, expect, test, vi } from 'vitest'
import { ClaudeAdapter } from '@acc/adapters'
import { event, makeWorld } from '../helpers'

/** Three answers to three sleeping chats, in many random orders. This plays Claude Desktop: a program starts only after its chat was on the screen for 3 seconds. */
const names = ['a', 'b', 'c', 'viewer']
const sleepers = names.slice(0, 3)
const desktopId = (name: string) => `local_00000000-0000-4000-8000-00000000000${names.indexOf(name) + 1}`
const rounds = 200
const seconds = 420

afterEach(() => { vi.useRealTimers() })

function randomNumbers(seed: number) {
  let last = seed * 7919
  return () => (last = (last * 48_271) % 2_147_483_647) / 2_147_483_647
}

type Plan = { sendAt: number; hasWayBack: boolean; startAfter: number; takeAfter: number; turnAfter: number; isTypedFirst: boolean }
function makePlan(random: () => number): Plan {
  const slow = (normal: number, late: number, never = Infinity) => { const dice = random(); return dice < 0.15 ? never : dice < 0.4 ? late : normal }
  return { sendAt: Math.floor(random() * 20), hasWayBack: random() < 0.7, startAfter: slow(3 + random() * 8, 60), takeAfter: slow(1, 22, 22), turnAfter: slow(1, 30), isTypedFirst: random() < 0.1 }
}

async function play(seed: number) {
  const random = randomNumbers(seed)
  vi.useFakeTimers({ now: 1_800_000_000_000 + seed })
  const world = await makeWorld(names)
  const { adapter, engine, router, session, sync } = world
  const opened: { name: string; at: number }[] = []
  const real = new ClaudeAdapter('pc', () => 'no-such-program')
  const start = Date.now()
  Object.assign(adapter, { capabilities: real.capabilities.bind(real), open: async (target: { desktopId: string }) => { opened.push({ name: names.find(name => desktopId(name) === target.desktopId)!, at: (Date.now() - start) / 1000 }); return { ok: true, detail: '' } } })
  for (const name of names) sync(name, { desktopId: desktopId(name) })
  for (const name of sleepers) engine.saveSession({ ...session(name), bridgeSeenAt: start - 60_000, execution: 'idle' })
  engine.lastSync = start
  engine.refreshConnections(new Set())

  const plans = Object.fromEntries(sleepers.map(name => [name, makePlan(random)]))
  const programs: Record<string, { bootId: number; received: string[]; takenAt: number | null; hasTyped: boolean; isTold: boolean; isWorking: boolean }> = {}
  const given: Record<string, number> = { a: 0, b: 0, c: 0 }
  for (let second = 0; second < seconds; second += 1) {
    vi.setSystemTime(start + second * 1000)
    for (const name of sleepers) if (plans[name]!.sendAt === second) router.submit({ sessionId: session(name).id, text: `Go on, ${name}`, key: `answer-${name}`, back: plans[name]!.hasWayBack ? 'viewer' : undefined })
    const screen = opened.at(-1)
    if (screen && screen.name !== 'viewer' && !programs[screen.name] && second - screen.at >= plans[screen.name]!.startAfter) programs[screen.name] = { bootId: second + 1, received: [], takenAt: null, hasTyped: false, isTold: false, isWorking: false }
    sync('viewer', { desktopId: desktopId('viewer') })
    for (const [name, program] of Object.entries(programs)) {
      const { takeAfter, turnAfter, isTypedFirst } = plans[name]!
      const events = []
      const results = []
      if (isTypedFirst && !program.hasTyped) { program.hasTyped = true; events.push(event(name, 'turn.started', { turnId: `typed-${name}`, text: 'My own words' })) }
      if (program.takenAt !== null && !program.isTold && second >= program.takenAt + takeAfter) { program.isTold = true; results.push({ id: `answer-${name}`, ok: true, error: '' }) }
      if (program.takenAt !== null && !program.isWorking && second >= program.takenAt + takeAfter + turnAfter) { program.isWorking = true; events.push(event(name, 'turn.started', { turnId: `turn-${name}`, text: `Go on, ${name}` })) }
      const { actions } = sync(name, { desktopId: desktopId(name), bootId: program.bootId, received: [...program.received], events, results })
      for (const action of actions) { given[name]! += 1; program.received.push(action.id); program.takenAt = second }
    }
    router.checkTimeouts()
    engine.refreshConnections()
    await Promise.resolve()
  }
  const states = sleepers.map(name => router.actions.get(`answer-${name}`)!.status)
  return { plans, given, opened, states }
}

test('no answer is given two times, no chat opens two times, and nothing gets stuck', async () => {
  for (let seed = 1; seed <= rounds; seed += 1) {
    const { plans, given, opened, states } = await play(seed)
    const story = `round ${seed}: ${states.join(', ')} | opened ${opened.map(item => `${item.name}@${item.at}`).join(' ')}`
    for (const name of sleepers) {
      expect(given[name], `given: ${story}`).toBeLessThanOrEqual(1)
      expect(opened.filter(item => item.name === name).length, `opened: ${story}`).toBeLessThanOrEqual(1)
    }
    expect(states.filter(state => ['queued', 'sending'].includes(state)), `stuck: ${story}`).toEqual([])
    const isSimple = Object.values(plans).every(plan => plan.hasWayBack && !plan.isTypedFirst && plan.startAfter < 20 && plan.takeAfter < 5 && plan.turnAfter < 5)
    if (isSimple) expect([states, opened.at(-1)!.name], `way back: ${story}`).toEqual([['resolved', 'resolved', 'resolved'], 'viewer'])
  }
}, 60_000)
