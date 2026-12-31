import { appendFileSync, mkdirSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, test } from 'vitest'
import { ClaudeAdapter, costOf, DesktopList, FactsReader } from '@acc/adapters'
import { findUrls, goalLine, readLink, readPullRequestUrl, type ChatPullRequest } from '@acc/core'
import { addStates } from '../../packages/service/src/pull-requests'

const oldFolder = process.env.CLAUDE_CONFIG_DIR
let folder = ''
/** Each test has its own chats, because the program remembers where the files are. */
let run = 0
const id = (number: number) => `00000000-0000-4000-8000-${String(run * 100 + number).padStart(12, '0')}`
const time = (minute: number) => new Date(Date.UTC(2026, 11, 30, 10, minute)).toISOString()

beforeEach(() => {
  run += 1
  process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'acc-facts-'))
  folder = join(process.env.CLAUDE_CONFIG_DIR, 'projects', '-repo')
  mkdirSync(folder, { recursive: true })
})
afterAll(() => { process.env.CLAUDE_CONFIG_DIR = oldFolder })

let count = 0
const user = (text: string, minute: number, more = {}) => ({ type: 'user', uuid: `u${count += 1}`, timestamp: time(minute), cwd: '/repo', message: { role: 'user', content: text }, ...more })
const agent = (messageId: string, text: string, minute: number, usage = {}, model = 'claude-opus-5-6') => ({ type: 'assistant', uuid: `a${count += 1}`, timestamp: time(minute), message: { id: messageId, model, role: 'assistant', content: [{ type: 'text', text }], usage: { input_tokens: 100, output_tokens: 1000, cache_read_input_tokens: 10_000, cache_creation_input_tokens: 0, ...usage } } })
const toText = (lines: object[]) => lines.map(line => JSON.stringify(line) + '\n').join('')
const save = (chat: number, lines: object[]) => writeFileSync(join(folder, `${id(chat)}.jsonl`), toText(lines))
const summary = (older: number) => user(`This session is being continued from a previous conversation. Read the full transcript at: /home/me/.claude/projects/-repo/${id(older)}.jsonl`, 5, { isCompactSummary: true })
const noDesktop = () => new ClaudeAdapter('pc', () => 'no-such-program', new DesktopList(() => null))
const goalOf = async (chat: number) => (await noDesktop().discover()).find(session => session.nativeId === id(chat))!.goal

describe('the first request of a chat', () => {
  test('hidden notes before the words of the user do not hide them', async () => {
    save(1, [user('<system-reminder>\nNo folder was chosen.\n</system-reminder>\nBuild the order page', 1), user('Now test it', 2)])
    expect(await goalOf(1)).toBe('Build the order page')
  })

  test('after a step back, the request comes from the older file', async () => {
    save(1, [user('Build the order page', 1), agent('m1', 'Done', 2)])
    save(2, [summary(1), user('Make it blue', 6)])
    save(3, [summary(2), user('And bigger', 7)])
    expect([await goalOf(2), await goalOf(3)]).toEqual(['Build the order page', 'Build the order page'])
    expect((await noDesktop().discover()).map(session => session.title)).toEqual(['Build the order page', 'Build the order page', 'Build the order page'])
  })

  test('when the older file is gone, a later message is not shown as the first request', async () => {
    save(2, [summary(1), user('Make it blue', 6)])
    expect(await goalOf(2)).toBe('')
  })

  test('two files that name each other do not hang', async () => {
    save(1, [summary(2), user('One', 6)])
    save(2, [summary(1), user('Two', 6)])
    expect(await goalOf(1)).toBe('')
  })

  test('a first message with a big picture is found', async () => {
    const picture = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(900_000) } }
    save(1, [user('', 1, { message: { role: 'user', content: [picture, { type: 'text', text: 'Copy this design' }] } }), user('Now test it', 2)])
    expect(await goalOf(1)).toBe('Copy this design')
  })

  test('a command keeps its words, and a command that changes a setting is skipped', async () => {
    save(1, [user('<command-name>/model</command-name><command-args>opus</command-args>', 1), user('<command-message>review</command-message><command-name>/review</command-name><command-args>the login page</command-args>', 2)])
    expect(await goalOf(1)).toBe('/review the login page')
  })

  test('is one short line, and files keep only their name', () => {
    expect(goalLine('@"/home/me/My files/spec v2.md" Make this.\n\nThen test it')).toBe('spec v2.md Make this. Then test it')
    expect(goalLine('```markdown\n# Build "Shop"\n```')).toBe('Build "Shop"')
    expect(goalLine('https://github.com/acme/shop/issues/4 fix this')).toBe('https://github.com/acme/shop/issues/4 fix this')
    expect(goalLine('Look at C:\\work\\shop\\app.ts and/or packages/web')).toBe('Look at app.ts and/or packages/web')
    expect([goalLine('/model opus'), goalLine('/review the page'), goalLine('/graphify'), goalLine('')]).toEqual(['', '/review the page', '/graphify', ''])
    expect(goalLine('Add /api/orders/list to the server, see /home/me/work/plan and ~/a/b')).toBe('Add /api/orders/list to the server, see plan and b')
    expect(goalLine('word '.repeat(100)).length).toBeLessThanOrEqual(140)
  })
})

describe('the numbers of a chat', () => {
  test('an answer with several lines counts one time', async () => {
    save(1, [user('Build it', 1), agent('m1', 'First part', 2), agent('m1', 'Second part', 2), agent('m2', 'End', 3)])
    const facts = await new FactsReader().read([id(1)])
    expect(facts).toMatchObject({ turns: 1, models: ['claude-opus-5-6'], isCostPartial: false, tokens: { written: 2000, fresh: 200, reread: 20_000, total: 22_200 }, startedAt: Date.parse(time(1)) })
    expect(facts.cost).toBeCloseTo((200 * 4 + 2000 * 20 + 20_000 * 0.2) / 1e6, 10)
  })

  test('only words of the user are turns', async () => {
    save(1, [
      user('Build it', 1), user('A hidden note', 1, { isMeta: true }), summary(9), user('<task-notification>x</task-notification>', 2), user('[Request interrupted by user]', 2), user('From another chat', 2, { origin: { kind: 'peer' } }),
      user('', 3, { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'https://github.com/acme/shop/pull/99' }] } }),
      { type: 'attachment', uuid: 'q1', timestamp: time(4), attachment: { type: 'queued_command', prompt: 'And make it blue', source_uuid: 's1' } },
      { type: 'attachment', uuid: 'q2', timestamp: time(5), attachment: { type: 'queued_command', prompt: 'From another chat', origin: { kind: 'peer' } } },
      user('<cross-session-message from="x">Hi</cross-session-message>', 6), user('<command-name>/model</command-name><command-args>haiku</command-args>', 7),
    ])
    expect(await new FactsReader().read([id(1)])).toMatchObject({ turns: 2, prs: [], lastMessage: 'And make it blue' })
  })

  test('helper agents cost too, but their texts are not turns or links', async () => {
    save(1, [user('Build it', 1), agent('m1', 'Ok', 2)])
    const helpers = join(folder, id(1), 'subagents', 'deep')
    mkdirSync(helpers, { recursive: true })
    writeFileSync(join(helpers, 'agent-1.jsonl'), toText([user('Look at https://github.com/acme/shop/pull/7', 2), agent('m2', 'Seen', 3)]))
    expect(await new FactsReader().read([id(1)])).toMatchObject({ turns: 1, tokens: { written: 2000 }, prs: [] })
  })

  test('a copy of a chat counts only its own part, and older files of a chat count too', async () => {
    save(1, [user('Build it', 1), agent('m1', 'Ok', 2)])
    save(2, [user('Build it', 1), agent('m1', 'Ok', 2), user('Other way', 10), agent('m2', 'Ok', 11)])
    const reader = new FactsReader()
    expect(await reader.read([id(2)], Date.parse(time(9)))).toMatchObject({ turns: 1, lastMessage: 'Other way', tokens: { written: 1000 } })
    expect((await reader.read([id(1), id(2)])).tokens.written).toBe(2000)
  })

  test('new lines are added to the numbers, also when a line was only half written', async () => {
    save(1, [user('Build it', 1), agent('m1', 'Ok', 2)])
    const path = join(folder, `${id(1)}.jsonl`)
    const next = JSON.stringify(agent('m2', 'שלום 👋', 3))
    appendFileSync(path, next.slice(0, 60))
    const reader = new FactsReader()
    expect((await reader.read([id(1)])).tokens.written).toBe(1000)
    appendFileSync(path, next.slice(60) + '\n')
    expect((await reader.read([id(1)])).tokens.written).toBe(2000)
    save(1, [user('New', 1)])
    expect((await reader.read([id(1)])).tokens.written).toBe(0)
    save(3, [user('A longer file takes the place of the old one', 1), agent('m9', 'Ok', 2), agent('m10', 'Ok', 3), agent('m11', 'Ok', 4)])
    renameSync(join(folder, `${id(3)}.jsonl`), path)
    expect((await reader.read([id(1)])).tokens.written).toBe(3000)
    save(1, [user('The same file is written again, and it is longer than before', 1), ...[1, 2, 3, 4, 5].map(number => agent(`n${number}`, 'Ok', 2))])
    expect((await reader.read([id(1)])).tokens.written).toBe(5000)
  })

  test('two reads at the same time do not count two times', async () => {
    save(1, [user('Build it', 1), agent('m1', 'Ok', 2)])
    const reader = new FactsReader()
    const both = await Promise.all([reader.read([id(1)]), reader.read([id(1)])])
    expect(both.map(facts => facts.tokens.written)).toEqual([1000, 1000])
  })

  test('an empty or unknown chat gives zeros', async () => {
    expect(await new FactsReader().read([id(5)])).toMatchObject({ turns: 0, cost: 0, startedAt: 0, prs: [], links: [] })
  })

  test('the price fits the model, the kind of saved text, the speed and the length', () => {
    const million = 1_000_000
    expect(costOf('claude-opus-5-6[1m]', { input_tokens: million })).toBe(4)
    expect(costOf('claude-haiku-4-5-20251001', { output_tokens: million })).toBe(5)
    expect(costOf('claude-sonnet-5-6', { cache_creation_input_tokens: 2 * million, cache_creation: { ephemeral_1h_input_tokens: million } })).toBe(6.5)
    expect(costOf('claude-fable-5-2', { cache_read_input_tokens: million })).toBe(0.2)
    expect(costOf('claude-opus-5-5', { output_tokens: million, speed: 'fast' })).toBe(40)
    expect(costOf('claude-haiku-5-5', { input_tokens: 100_000 })).toBeCloseTo(0.01)
    expect(costOf('claude-haiku-5-5', { input_tokens: 200_000 })).toBeCloseTo(0.1)
    expect(costOf('claude-haiku-4-5', { server_tool_use: { web_search_requests: 3 } })).toBeCloseTo(0.03)
    expect(costOf('claude-new-9', { input_tokens: 5 })).toBeNull()
  })

  test('says when a model has no known price', async () => {
    save(1, [user('Build it', 1), agent('m1', 'Ok', 2, {}, 'claude-new-9')])
    expect(await new FactsReader().read([id(1)])).toMatchObject({ isCostPartial: true, cost: 0 })
  })
})

describe('pull requests and links', () => {
  test('own pull requests come first, and the links of the user before the links of the agent', async () => {
    save(1, [
      user('See https://acme.slack.com/archives/C1/p1798700000000000?thread_ts=1 and https://acme.atlassian.net/browse/SHOP-12.', 1),
      agent('m1', 'Like [this](https://github.com/acme/shop/pull/8) and https://github.com/acme/shop/issues/3, or https://example.com/x', 2),
      { type: 'pr-link', prNumber: 9, prUrl: 'https://github.com/acme/shop/pull/9', timestamp: time(3) },
      agent('m2', 'Ready: https://github.com/acme/shop/pull/9/files', 4),
    ])
    const { prs, links } = await new FactsReader().read([id(1)])
    expect(prs.map(pr => [pr.number, pr.isOwn])).toEqual([[9, true], [8, false]])
    expect(links.map(link => link.kind)).toEqual(['Slack', 'Issue', 'Issue'])
    expect(links.map(link => link.label).slice(1)).toEqual(['SHOP-12', 'shop #3'])
    expect(links[0]!.label).toMatch(/^Message of \d+ Dec \d\d:\d\d$/)
  })

  test('Claude Desktop knows more pull requests and their state', async () => {
    const list = mkdtempSync(join(tmpdir(), 'acc-list-'))
    save(1, [user('Build it', 1), agent('m1', 'https://github.com/acme/shop/pull/9 and https://github.com/acme/shop/pull/8', 2)])
    writeFileSync(join(list, 'local_00000000-0000-4000-8000-000000000001.json'), JSON.stringify({ sessionId: 'local_00000000-0000-4000-8000-000000000001', cliSessionId: id(1), cwd: '/repo', createdAt: 5, lastActivityAt: 9, title: 'Shop', prs: [{ url: 'https://github.com/acme/shop/pull/9', state: 'MERGED' }, { url: 'javascript:alert(1)', state: 'OPEN' }, null] }))
    const adapter = new ClaudeAdapter('pc', () => 'no-such-program', new DesktopList(() => list))
    await adapter.discover()
    expect((await adapter.facts(id(1))).prs.map(pr => [pr.number, pr.state, pr.isOwn])).toEqual([[9, 'merged', true], [8, 'unknown', false]])
  })

  test('issues of two repositories with the same name are two links', async () => {
    save(1, [user('https://github.com/acme/shop/issues/3 and https://github.com/other/shop/issues/3 and https://github.com/acme/shop/issues/3#note', 1)])
    expect((await new FactsReader().read([id(1)])).links).toHaveLength(2)
  })

  test('only work pages are links, and only real pull request addresses count', () => {
    expect(['https://evil-slack.com/archives/C1/p1', 'http://acme.slack.com/archives/C1', 'https://github.com/acme/shop', 'https://acme.slack.com/'].map(readLink)).toEqual([null, null, null, null].map((_, index) => (index === 1 ? readLink('http://acme.slack.com/archives/C1') : null)))
    expect(readLink('https://linear.app/acme/issue/ENG-5/fix-it')).toMatchObject({ kind: 'Issue', label: 'ENG-5' })
    expect(readLink('https://acme.atlassian.net/jira/software/projects/SHOP/boards/1?selectedIssue=SHOP-7')).toMatchObject({ label: 'SHOP-7' })
    expect(readPullRequestUrl('https://github.com/acme/shop/pull/12#issue-1')).toEqual({ repo: 'acme/shop', number: 12, url: 'https://github.com/acme/shop/pull/12' })
    expect(readPullRequestUrl('https://github.com.evil.com/acme/shop/pull/12')).toBeNull()
    expect(findUrls('(https://a.com/x), "https://b.com/y". http://no.com')).toEqual(['https://a.com/x', 'https://b.com/y'])
  })

  const pr = (number: number, more: Partial<ChatPullRequest> = {}): ChatPullRequest => ({ url: `https://github.com/acme/shop/pull/${number}`, repo: 'acme/shop', number, title: '', state: 'open', note: '', isOwn: true, ...more })
  const answer = (more = {}) => ({ pullRequest: { title: 'Orders', state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', reviewDecision: null, commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] }, ...more } })

  test('the state of today comes from GitHub, in one question', async () => {
    const questions: string[] = []
    const ask = async (query: string) => { questions.push(query); return JSON.stringify({ data: { p0: answer(), p1: answer({ isDraft: true, commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] } }), p2: answer({ state: 'MERGED' }), p3: null, p4: answer({ mergeable: 'CONFLICTING', reviewDecision: 'REVIEW_REQUIRED', commits: { nodes: [{ commit: { statusCheckRollup: null } }] } }) } }) }
    const list = [pr(101), pr(102), pr(103), pr(104, { state: 'merged' }), pr(105)]
    const states = await addStates(list, ask, 1_000_000)
    expect(states.map(({ number, state, note }) => [number, state, note])).toEqual([[101, 'open', 'checks passed'], [102, 'draft', 'checks failed'], [105, 'open', 'has a conflict, needs a review'], [103, 'merged', ''], [104, 'merged', '']])
    expect(states[0]!.title).toBe('Orders')
    await addStates(list.slice(0, 3), ask, 1_000_500)
    expect(questions).toHaveLength(1)
    await addStates(list.slice(0, 1), ask, 1_100_000)
    expect(questions).toHaveLength(2)
  })

  test('many pull requests are asked in small groups, and a merged one is asked one time', async () => {
    const questions: string[] = []
    const ask = async (query: string) => { questions.push(query); return JSON.stringify({ data: Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`p${index}`, answer({ state: 'MERGED' })])) }) }
    const list = Array.from({ length: 25 }, (_, index) => pr(300 + index))
    expect((await addStates(list, ask, 1_000_000)).every(({ state }) => state === 'merged')).toBe(true)
    expect(questions).toHaveLength(3)
    await addStates(list, ask, 9_000_000)
    expect(questions).toHaveLength(3)
  })

  test('without GitHub, the last known state stays', async () => {
    expect(await addStates([pr(201, { state: 'merged' })], () => Promise.reject(new Error('no gh')))).toEqual([pr(201, { state: 'merged' })])
    expect(await addStates([pr(202)], async () => 'not json')).toEqual([pr(202)])
    expect(await addStates([], () => { throw new Error('must not ask') })).toEqual([])
  })
})
