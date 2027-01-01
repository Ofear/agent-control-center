import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { ClaudeAdapter, DesktopList, FactsReader } from '@acc/adapters'
import { chatsBelow, childrenOf, inFamilies, parentsOf, type ChatFacts, type ChatPullRequest } from '@acc/core'
import { familyFacts, openPullRequests, pullRequestList } from '../../packages/service/src/family'
import { addStates } from '../../packages/service/src/pull-requests'
import { tabView } from '../../packages/service/src/tab'
import { costView, dayOf, startOfDays } from '../../packages/service/src/usage'
import { event, makeWorld, question } from '../helpers'

const chat = (id: string, parentId: string | null = null) => ({ id, parentId })
const all = (...chats: ReturnType<typeof chat>[]) => new Map(chats.map(item => [item.id, item]))
const names = (list: { item: { id: string }; level: number }[]) => list.map(({ item, level }) => `${'-'.repeat(level)}${item.id}`)

describe('families of chats', () => {
  const family = all(chat('a'), chat('b', 'a'), chat('c', 'b'), chat('d', 'a'), chat('x'), chat('lost', 'gone'))

  test('a child of a child belongs to the family too', () => {
    expect(names(chatsBelow('a', childrenOf(family.values())))).toEqual(['-b', '--c', '-d'])
    expect(parentsOf(family.get('c')!, family).map(item => item.id)).toEqual(['b', 'a'])
    expect(parentsOf(family.get('lost')!, family)).toEqual([])
  })

  test('a list keeps its order, and children stand below their parent', () => {
    expect(names(inFamilies([family.get('x')!, family.get('c')!, family.get('a')!, family.get('d')!], family))).toEqual(['x', 'a', '-c', '-d'])
    expect(names(inFamilies([family.get('c')!, family.get('x')!], family))).toEqual(['c', 'x'])
  })

  test('a circle does not hang, and no chat is shown two times', () => {
    const circle = all(chat('a', 'c'), chat('b', 'a'), chat('c', 'b'), chat('self', 'self'))
    expect(chatsBelow('a', childrenOf(circle.values())).map(({ item }) => item.id)).toEqual(['b', 'c'])
    expect(inFamilies([...circle.values()], circle).map(({ item }) => item.id).sort()).toEqual(['a', 'b', 'c', 'self'])
  })
})

describe('the parent from Claude Desktop', () => {
  const desktopId = (number: number) => `local_00000000-0000-4000-8000-00000000000${number}`
  const write = (folder: string, number: number, more: object) => writeFileSync(join(folder, `${desktopId(number)}.json`), JSON.stringify({ sessionId: desktopId(number), cliSessionId: `chat-${number}`, cwd: '/repo', createdAt: number, lastActivityAt: number, title: `Chat ${number}`, ...more }))

  test('is the chat that started it, under its newest id, until the user moves it to the top level', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'acc-families-'))
    write(folder, 1, { priorCliSessionIds: ['chat-old'] })
    write(folder, 2, { spawnedFrom: { sessionId: desktopId(1), sideSession: true } })
    write(folder, 3, { spawnedFrom: { sessionId: desktopId(2), sideSession: true, userFork: true }, forkedFromSessionId: desktopId(2) })
    write(folder, 4, { spawnedFrom: { sessionId: desktopId(1), sideSession: true }, lineageDetached: true })
    write(folder, 5, { spawnedFrom: { sessionId: desktopId(9), sideSession: true } })
    write(folder, 6, { spawnedFrom: 'broken' })
    const found = await new ClaudeAdapter('pc', () => 'no-such-program', new DesktopList(() => folder)).discover()
    expect(Object.fromEntries(found.map(item => [item.nativeId, item.parentId]))).toEqual({ 'chat-1': null, 'chat-2': 'chat-1', 'chat-3': 'chat-2', 'chat-4': null, 'chat-5': null, 'chat-6': null })
  })
})

const pr = (number: number, more: Partial<ChatPullRequest> = {}): ChatPullRequest => ({ url: `https://github.com/acme/family/pull/${number}`, repo: 'acme/family', number, title: '', state: 'open', note: '', isOwn: true, ...more })
const facts = (cost: number, prs: ChatPullRequest[] = [], more: Partial<ChatFacts> = {}): ChatFacts => ({ startedAt: 1, turns: 1, lastMessage: '', models: [], tokens: { total: cost * 10, written: cost, fresh: 0, reread: 0 }, cost, isCostPartial: false, prs, links: [], ...more })

/** Chat "a" started "b", and "b" started "c". Chat "x" stands alone. */
async function makeFamily() {
  const world = await makeWorld(['a', 'b', 'c', 'x'])
  const { engine, session } = world
  engine.saveSession({ ...session('b'), parentId: session('a').id })
  engine.saveSession({ ...session('c'), parentId: session('b').id })
  return world
}

describe('the numbers of a family', () => {
  test('are the sum of all its chats, and each pull request is there one time', async () => {
    const { adapter, engine, session } = await makeFamily()
    const known: Record<string, ChatFacts> = { a: facts(1, [pr(1, { isOwn: false })]), b: facts(2, [pr(1), pr(2)], { isCostPartial: true }), c: facts(4, [pr(2)]), x: facts(100) }
    Object.assign(adapter, { facts: async (id: string) => known[id] })
    const found = await familyFacts(engine, session('a').id, false)
    expect(found).toMatchObject({ chats: 3, cost: 7, isCostPartial: true, tokens: { total: 70, written: 7 } })
    expect(found.prs.map(item => [item.number, item.isOwn, item.from])).toEqual([[1, true, 'b'], [2, true, 'b']])
    expect((await familyFacts(engine, session('b').id, false)).cost).toBe(6)
  })

  test('one chat without a file does not stop the others', async () => {
    const { adapter, engine, session } = await makeFamily()
    Object.assign(adapter, { facts: async (id: string) => { if (id === 'b') throw new Error('gone'); return facts(1) } })
    expect(await familyFacts(engine, session('a').id, false)).toMatchObject({ chats: 3, cost: 2, isCostPartial: true })
  })

  test('the tab shows who started a chat, and the chats below it', async () => {
    const { engine, sync, session } = await makeFamily()
    sync('b', { events: [event('b', 'question.asked', { requestId: 'q', questions: [question()] })], open: ['q'] })
    engine.saveSession({ ...session('c'), isListed: false })
    const card = tabView(engine, 'x').asks[0]!
    expect(card).toMatchObject({ startedBy: { name: 'a' }, below: [], hiddenBelow: 1, family: 'started by a' })
    expect(tabView(engine, 'x').recent.map(item => [item.name, item.level])).toEqual(expect.arrayContaining([['a', 0], ['b', 1], ['x', 0]]))
  })
})

test('a grandchild does not stand below the wrong chat when its parent is archived', async () => {
  const { engine, sync, session } = await makeFamily()
  engine.saveSession({ ...session('x'), parentId: session('a').id })
  engine.saveSession({ ...session('b'), isListed: false })
  sync('a', { events: [event('a', 'question.asked', { requestId: 'q', questions: [question()] })], open: ['q'] })
  const card = tabView(engine, 'x').asks[0]!
  expect(card.below.map(item => [item.name, item.level]).sort()).toEqual([['c', 0], ['x', 0]])
  expect(card).toMatchObject({ hiddenBelow: 1, family: '2 chats below' })
})

describe('the open pull requests of all chats', () => {
  test('a pull request of two chats is one line, and a merged one leaves the list after the answer of GitHub', async () => {
    const { adapter, engine, session } = await makeFamily()
    engine.saveSession({ ...session('b'), lastEventAt: Date.now() + 5000 })
    adapter.pullRequests = () => [{ nativeId: 'a', pr: pr(11) }, { nativeId: 'b', pr: pr(11) }, { nativeId: 'x', pr: pr(12) }, { nativeId: 'x', pr: pr(13, { state: 'merged' }) }, { nativeId: 'unknown', pr: pr(14) }]
    expect(openPullRequests(engine).map(item => [item.pr.number, item.chats.map(found => found.name)])).toEqual([[11, ['b', 'a']], [12, ['x']]])
    const answer = (more: object) => ({ pullRequest: { title: 'T', state: 'OPEN', isDraft: false, viewerDidAuthor: true, mergeable: 'MERGEABLE', reviewDecision: null, commits: { nodes: [] }, ...more } })
    await addStates([pr(11), pr(12)], async () => JSON.stringify({ data: { p0: answer({ state: 'MERGED' }), p1: answer({ viewerDidAuthor: false }) } }))
    expect(openPullRequests(engine).map(item => [item.pr.number, item.pr.step, item.pr.isMine])).toEqual([[12, 'merge', false]])
  })

  const answerOf = (more: object) => ({ pullRequest: { title: 'T', state: 'OPEN', isDraft: false, viewerDidAuthor: true, mergeable: 'MERGEABLE', reviewDecision: null, commits: { nodes: [] }, ...more } })
  const gitHub = (...answers: (object | null)[]) => { const questions: string[] = []; return { questions, ask: async (query: string) => { questions.push(query); return JSON.stringify({ data: Object.fromEntries(answers.map((more, index) => [`p${index}`, more && answerOf(more)])) }) } } }

  test('a newer state from Claude Desktop is stronger than an old answer of GitHub', async () => {
    const { adapter, engine } = await makeFamily()
    adapter.pullRequests = () => [{ nativeId: 'a', pr: pr(21) }]
    await pullRequestList(engine, true, gitHub({}).ask)
    expect(openPullRequests(engine)).toHaveLength(1)
    adapter.pullRequests = () => [{ nativeId: 'a', pr: pr(21, { state: 'merged' }) }]
    expect(openPullRequests(engine)).toEqual([])
    adapter.pullRequests = () => [{ nativeId: 'a', pr: pr(21) }, { nativeId: 'b', pr: pr(21, { state: 'merged' }) }]
    expect(openPullRequests(engine)).toEqual([])
  })

  test('a pull request that was closed and is open again comes back', async () => {
    const { adapter, engine } = await makeFamily()
    adapter.pullRequests = () => [{ nativeId: 'a', pr: pr(22) }]
    expect((await pullRequestList(engine, true, gitHub({ state: 'CLOSED' }).ask)).count).toBe(0)
    expect((await pullRequestList(engine, true, gitHub({}).ask)).count).toBe(1)
  })

  test('each press asks GitHub, and the list says how many got no answer', async () => {
    const { adapter, engine } = await makeFamily()
    adapter.pullRequests = () => [{ nativeId: 'a', pr: pr(23) }, { nativeId: 'b', pr: pr(23) }, { nativeId: 'x', pr: pr(24) }]
    const { ask, questions } = gitHub({}, null)
    expect(await pullRequestList(engine, true, ask)).toMatchObject({ count: 2, unanswered: 1 })
    const again = await pullRequestList(engine, true, ask)
    expect(questions).toHaveLength(2)
    expect(again.groups.map(group => [group.title, group.items.length])).toEqual([['Can be merged', 1], ['State not known', 1]])
    expect(await pullRequestList(engine, false)).toMatchObject({ count: 2, unanswered: 0 })
  })

  test('the next step comes from checks, conflicts and reviews', async () => {
    const states: [string, object][] = [
      ['merge', { commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] }, reviewDecision: 'APPROVED' }], ['fix', { commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] } }], ['fix', { mergeable: 'CONFLICTING', isDraft: true }],
      ['fix', { reviewDecision: 'CHANGES_REQUESTED' }], ['wait', { commits: { nodes: [{ commit: { statusCheckRollup: { state: 'PENDING' } } }] } }], ['wait', { reviewDecision: 'REVIEW_REQUIRED' }], ['draft', { isDraft: true, reviewDecision: 'REVIEW_REQUIRED' }],
    ]
    const data = Object.fromEntries(states.map(([, more], index) => [`p${index}`, { pullRequest: { title: 'T', state: 'OPEN', isDraft: false, viewerDidAuthor: true, mergeable: 'MERGEABLE', reviewDecision: null, commits: { nodes: [] }, ...more } }]))
    const found = await addStates(states.map((_, index) => pr(500 + index)), async () => JSON.stringify({ data }))
    expect(found.sort((a, b) => a.number - b.number).map(item => item.step)).toEqual(states.map(([step]) => step))
  })
})

describe('the costs of the last days', () => {
  const now = new Date(2027, 0, 31, 15, 0).getTime()

  test('belong to a day, a project, and the first chat of a family', async () => {
    const { adapter, engine } = await makeFamily()
    const at = (day: number, hour = 12) => new Date(2027, 0, day, hour).getTime()
    adapter.costs = async () => [{ nativeId: 'a', at: at(31), cost: 1 }, { nativeId: 'c', at: at(30, 23), cost: 2 }, { nativeId: 'c', at: at(25, 0), cost: 4 }, { nativeId: 'x', at: at(31), cost: 8 }, { nativeId: 'stranger', at: at(31), cost: 16 }, { nativeId: 'x', at: at(31), cost: null }]
    const view = await costView(engine, 7, now)
    expect(view.days.map(item => [item.day, item.cost])).toEqual([['2027-01-25', 4], ['2027-01-26', 0], ['2027-01-27', 0], ['2027-01-28', 0], ['2027-01-29', 0], ['2027-01-30', 2], ['2027-01-31', 25]])
    expect(view).toMatchObject({ total: 31, isPartial: true })
    expect(view.families.map(line => [line.name, line.cost, line.chats])).toEqual([['Other chats and scripts', 16, 1], ['x', 8, 1], ['a', 7, 2]])
    expect(view.projects.map(line => [line.name, line.cost, line.chats])).toEqual([['Other chats and scripts', 16, 1], ['repo', 15, 3]])
  })

  test('the home folder is "No project", in one line', async () => {
    const { adapter, engine, session } = await makeFamily()
    for (const [name, id] of [['a', homedir()], ['x', '/']] as const) { engine.projects.set(id, { id, root: id, label: 'No project', aiSummaries: false, mappedAt: null }); engine.saveSession({ ...session(name), projectId: id }) }
    adapter.costs = async () => [{ nativeId: 'a', at: now, cost: 1 }, { nativeId: 'x', at: now, cost: 2 }]
    expect((await costView(engine, 7, now)).projects).toMatchObject([{ name: 'No project', cost: 3, chats: 2 }])
  })

  test('a day is a day of this computer, and the first day is a whole day', () => {
    expect(dayOf(new Date(2027, 0, 5, 23, 59).getTime())).toBe('2027-01-05')
    expect(startOfDays(7, now)).toBe(new Date(2027, 0, 25).getTime())
    expect(startOfDays(1, now)).toBe(new Date(2027, 0, 31).getTime())
  })

  test('a clock change does not lose a day', () => {
    const before = process.env.TZ
    process.env.TZ = 'Asia/Jerusalem'
    const daysOf = async (time: number) => { const { adapter, engine } = await makeFamily(); adapter.costs = async () => []; return (await costView(engine, 7, time)).days.map(item => item.day.slice(5)) }
    return Promise.all([daysOf(new Date(2027, 2, 27, 0, 30).getTime()), daysOf(new Date(2027, 10, 1, 23, 30).getTime())]).then(([spring, autumn]) => {
      expect(spring).toEqual(['03-21', '03-22', '03-23', '03-24', '03-25', '03-26', '03-27'])
      expect(autumn).toEqual(['10-26', '10-27', '10-28', '10-29', '10-30', '10-31', '11-01'])
    }).finally(() => { if (before === undefined) delete process.env.TZ; else process.env.TZ = before })
  })

  test('an answer that a copy holds again counts one time, for the first chat', async () => {
    const before = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'acc-costs-'))
    const folder = join(process.env.CLAUDE_CONFIG_DIR, 'projects', '-repo')
    mkdirSync(folder, { recursive: true })
    const id = (number: number) => `00000000-0000-4000-9000-00000000000${number}`
    const line = (message: string, time: number) => JSON.stringify({ type: 'assistant', uuid: message, timestamp: new Date(time).toISOString(), message: { id: message, model: 'claude-opus-5-6', content: [], usage: { output_tokens: 50_000 } } }) + '\n'
    writeFileSync(join(folder, `${id(1)}.jsonl`), line('old', now - 9 * 86_400_000) + line('m1', now))
    writeFileSync(join(folder, `${id(2)}.jsonl`), line('m1', now) + line('m2', now))
    const answers = await new FactsReader().answersOf([id(1), id(2)], now - 86_400_000)
    expect(answers).toEqual([{ id: id(1), at: now, cost: 1 }, { id: id(2), at: now, cost: 1 }])
    process.env.CLAUDE_CONFIG_DIR = before
  })
})
