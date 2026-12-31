import { chmodSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test, vi } from 'vitest'
import { realpathSync } from 'node:fs'
import { ClaudeAdapter, desktopFolderOf, DesktopList, isSpareFolder, programPathsOf, windowsFolders } from '@acc/adapters'
import { Database, Engine } from '@acc/service'
import { listChats } from '../../packages/adapters/src/transcripts'
import { findPlace } from '../../packages/service/src/git'
import { tabView } from '../../packages/service/src/tab'
import { event, makeWorld, snapshot } from '../helpers'

const hour = 3_600_000
const day = 24 * hour
const askedAt = () => Date.now() - 2 * day
const answer = (name: string, at: number, text = 'The page is ready. Which colour do you want?') => event(name, 'turn.completed', { turnId: `turn-${name}`, answer: text, reason: 'answer' }, at)
const needs = { action: 'pick a colour', detail: 'The page needs a colour' }

describe('the first look after an install or a restart', () => {
  test('opening a chat again does not make it look new', async () => {
    const { engine, sync, session } = await makeWorld([])
    const at = askedAt()
    await engine.takeSnapshots([snapshot('a', { updatedAt: at, live: { status: 'idle' } })])
    sync('a', { events: [event('a', 'session.started', { cwd: '/repo' }), event('a', 'session.state', { status: 'idle' })] })
    expect(session('a').lastEventAt).toBe(at)
    sync('a', { events: [event('a', 'turn.started', { turnId: 't', text: 'Go on' })] })
    expect(Date.now() - session('a').lastEventAt).toBeLessThan(5000)
  })

  test('a wrong time from an older version is corrected', async () => {
    const db = new Database(':memory:')
    const first = await makeWorld([], db)
    await first.engine.takeSnapshots([snapshot('a', { updatedAt: Date.now(), live: null })])
    const at = askedAt()
    const { engine, session } = await makeWorld([], db)
    await engine.takeSnapshots([snapshot('a', { updatedAt: at, live: null })])
    expect(session('a').lastEventAt).toBe(at)
  })

  test('a chat that was opened again still waits with its last question', async () => {
    const { engine, adapter, sync, cards } = await makeWorld([])
    const at = askedAt()
    const item = snapshot('a', { updatedAt: at, live: { status: 'idle' } })
    await engine.takeSnapshots([item])
    sync('a', { events: [event('a', 'session.started', { cwd: '/repo' }), event('a', 'session.state', { status: 'idle' })] })
    adapter.events = [answer('a', at)]
    await engine.readQuietSessions([item])
    expect(cards('a')).toMatchObject([{ title: 'The page is ready. Which colour do you want?', state: 'new', createdAt: at }])
    expect(tabView(engine, 'b').asks).toMatchObject([{ age: '2 d', canReply: true }])
    adapter.events = [answer('a', at, 'Another old text. Is this read again?')]
    sync('a', { events: [event('a', 'turn.started', { turnId: 'next', text: 'Blue' })] })
    await engine.readQuietSessions([{ ...item, updatedAt: Date.now() }])
    expect(cards('a').filter(card => card.state === 'new')).toEqual([])
  })

  test('a closed chat that Claude Desktop marks as waiting is shown for one week', async () => {
    const { engine, adapter, cards } = await makeWorld([])
    const items = [snapshot('a', { updatedAt: askedAt(), live: null, needs }), snapshot('b', { updatedAt: Date.now() - 8 * day, live: null, needs }), snapshot('c', { updatedAt: askedAt(), live: null, needs, isListed: false }), snapshot('d', { updatedAt: askedAt(), live: null })]
    await engine.takeSnapshots(items)
    adapter.events = ['a', 'b', 'c', 'd'].map(name => answer(name, askedAt(), 'The page is ready. Tell me the colour.'))
    await engine.readQuietSessions(items)
    engine.takeNeeds(items)
    expect(['a', 'b', 'c', 'd'].map(name => cards(name).map(card => card.title))).toEqual([['Pick a colour'], [], [], []])
    engine.refreshConnections()
    expect(cards('a')[0]!.state).toBe('new')
    engine.updateCard(cards('a')[0]!.id, { state: 'resolved', stateNote: 'You closed it' })
    await engine.readQuietSessions(items)
    engine.takeNeeds(items)
    expect(cards('a').map(card => card.state)).toEqual(['resolved'])
  })

  test('a run of a scheduled task stays in the list while it needs the user, and a run with the mod is always there', async () => {
    const { engine, sync, session } = await makeWorld(['newest', 'older', 'live'])
    const take = (name: string, taskRun: 'newest' | 'older') => engine.takeSnapshots([snapshot(name, { live: null, isListed: false, taskRun })])
    await take('live', 'older')
    expect(session('live').isListed).toBe(false)
    sync('live')
    await take('live', 'older')
    expect(session('live').isListed).toBe(true)
    for (const name of ['newest', 'older']) {
      sync(name, { events: [answer(name, Date.now() - 1000)] })
      engine.saveSession({ ...session(name), bridgeSeenAt: null })
      await take(name, name as 'newest')
    }
    expect([session('newest').isListed, session('older').isListed]).toEqual([true, false])
    engine.updateCard(`${session('newest').id}|text|turn-newest`, { state: 'resolved' })
    await take('newest', 'newest')
    expect(session('newest').isListed).toBe(false)
  })

  test('a new result moves its card up', async () => {
    const { sync, cards } = await makeWorld(['a'])
    const work = (turn: string, at: number) => sync('a', { events: [event('a', 'turn.started', { turnId: turn, text: 'Go' }, at), event('a', 'file.changed', { path: `/repo/${turn}.ts`, tool: 'Edit' }, at + 1), event('a', 'turn.completed', { turnId: turn, answer: 'Ready.', reason: 'answer' }, at + 2)] })
    const now = Date.now()
    work('one', now - 5000)
    work('two', now - 1000)
    expect(cards('a').filter(card => card.kind === 'review').map(card => card.createdAt)).toEqual([now - 998])
  })

  test('closing a chat keeps its question, and a question that an older version closed comes back', async () => {
    const db = new Database(':memory:')
    const { engine, sync, cards } = await makeWorld(['a'], db)
    sync('a', { events: [answer('a', Date.now() - 1000)] })
    sync('a', { events: [event('a', 'session.ended', {})] })
    expect(cards('a').map(card => card.state)).toEqual(['new'])
    engine.updateCard(cards('a')[0]!.id, { state: 'obsolete', stateNote: 'The session ended' })
    expect((await makeWorld(['a'], db)).cards('a').map(card => card.state)).toEqual(['new'])
  })

  test('an answered question does not come back from an old note of Claude Desktop', async () => {
    const { engine, adapter, sync, cards } = await makeWorld([])
    const item = snapshot('a', { updatedAt: askedAt(), live: null, needs })
    await engine.takeSnapshots([item])
    adapter.events = [answer('a', askedAt())]
    const look = async () => { await engine.readQuietSessions([item]); engine.takeNeeds([item]) }
    await look()
    expect(cards('a').map(card => card.state)).toEqual(['new'])
    sync('a', { events: [event('a', 'turn.started', { turnId: 'next', text: 'Blue' })] })
    await look()
    expect(cards('a').map(card => card.state)).toEqual(['obsolete'])
    sync('a', { events: [event('a', 'session.ended', {})] })
    engine.saveSession({ ...engine.sessions.get(engine.idOf('a'))!, bridgeSeenAt: null })
    adapter.events = []
    item.updatedAt = Date.now()
    await look()
    expect(cards('a').map(card => card.state)).toEqual(['obsolete'])
  })

  test('a question that was answered while the program was closed goes away', async () => {
    const db = new Database(':memory:')
    const first = await makeWorld([], db)
    const waiting = snapshot('a', { updatedAt: askedAt(), live: null, needs })
    await first.engine.takeSnapshots([waiting])
    first.adapter.events = [answer('a', askedAt())]
    await first.engine.readQuietSessions([waiting])
    expect(first.cards('a').map(card => card.state)).toEqual(['new'])
    const { engine, adapter, cards } = await makeWorld([], db)
    const done = snapshot('a', { updatedAt: Date.now(), live: null, needs: null })
    await engine.takeSnapshots([done])
    adapter.events = [event('a', 'turn.completed', { turnId: 'later', answer: 'It is blue now.', reason: 'answer' })]
    await engine.readQuietSessions([done])
    expect(cards('a').map(card => card.state)).toEqual(['obsolete'])
  })

  test('a newer question that nobody told is found when the chat is opened again', async () => {
    const db = new Database(':memory:')
    const first = await makeWorld(['a'], db)
    first.sync('a', { events: [answer('a', Date.now() - 5 * hour, 'Which size?')] })
    const { engine, adapter, sync, cards } = await makeWorld([], db)
    const item = snapshot('a', { updatedAt: Date.now() - hour, live: { status: 'idle' } })
    await engine.takeSnapshots([item])
    sync('a', { events: [event('a', 'session.started', { cwd: '/repo' })] })
    adapter.events = [event('a', 'turn.completed', { turnId: 'missed', answer: 'Which colour?', reason: 'answer' }, item.updatedAt)]
    await engine.readQuietSessions([item])
    expect(cards('a').map(card => [card.title, card.state])).toEqual([['Which size?', 'obsolete'], ['Which colour?', 'new']])
  })

  test('the end of a turn that the mod already told makes no second card', async () => {
    const { engine, adapter, sync, cards } = await makeWorld(['a'])
    const at = Date.now()
    sync('a', { events: [answer('a', at)] })
    engine.updateCard(cards('a')[0]!.id, { state: 'resolved', stateNote: 'You closed it' })
    adapter.events = [event('a', 'turn.completed', { turnId: 'other-name', answer: 'The page is ready. Which colour do you want?', reason: 'answer' }, at - 200)]
    await engine.readQuietSessions([snapshot('a', { updatedAt: at + 100, live: { status: 'idle' } })])
    expect(cards('a').map(card => card.state)).toEqual(['resolved'])
  })

  test('the question of a script, and of a chat after /clear, does not stay', async () => {
    const { sync, cards } = await makeWorld(['a', 'b'])
    sync('a', { events: [event('a', 'session.started', { cwd: '/repo', entrypoint: 'sdk-cli' }), answer('a', Date.now())] })
    sync('b', { events: [answer('b', Date.now())] })
    sync('a', { events: [event('a', 'session.ended', {})] })
    sync('b', { events: [event('b', 'session.ended', { reason: 'replaced' })] })
    expect([...cards('a'), ...cards('b')].map(card => card.state)).toEqual(['obsolete', 'obsolete'])
  })

  test('the time of a chat that just closed does not jump back', async () => {
    const { engine, adapter, session } = await makeWorld([])
    const old = snapshot('a', { updatedAt: askedAt(), live: { status: 'idle' } })
    await engine.takeSnapshots([old])
    adapter.events = [answer('a', Date.now())]
    await engine.readQuietSessions([old])
    const newest = session('a').lastEventAt
    await engine.takeSnapshots([{ ...old, live: null }])
    expect(session('a').lastEventAt).toBe(newest)
  })
})

describe('thousands of chats', () => {
  test('the first look takes the running, the waiting and the newest chats before the old ones', async () => {
    const seen: string[] = []
    const { engine } = await makeWorld([], undefined, async cwd => { seen.push(cwd); return { root: cwd, project: '/repo', isGit: true } })
    const old = Array.from({ length: 450 }, (_, place) => snapshot(`old-${place}`, { cwd: `/repo/${place}`, updatedAt: 1000 + place, live: null }))
    const items = [...old, snapshot('newest', { cwd: '/repo/newest', updatedAt: Date.now(), live: null }), snapshot('waits', { cwd: '/repo/waits', updatedAt: askedAt(), live: null, needs }), snapshot('runs', { cwd: '/repo/runs', updatedAt: 5 })]
    items.push(snapshot('waited', { cwd: '/repo/waited', updatedAt: 6, live: null, needs }))
    const states: [number, boolean][] = []
    const take = engine.takeSnapshots.bind(engine)
    engine.takeSnapshots = async (part, all) => { states.push([part.length, engine.isReading]); await take(part, all); expect(engine.sessions.get(engine.idOf('runs'))!.connection).toBe('live') }
    await engine.look(items)
    expect(seen.slice(0, 4)).toEqual(['/repo/runs', '/repo/waits', '/repo/newest', '/repo/449'])
    expect(states).toEqual([[200, true], [200, true], [54, true]])
    expect(engine.isReading).toBe(false)
    expect(engine.sessions.size).toBe(454)
    states.length = 0
    await engine.look(items)
    expect(states).toEqual([[454, false]])
  })

  test('a look that fails in the middle does not say "still reading", and a new turn is not older after the first look', async () => {
    const { engine, sync, session } = await makeWorld([])
    engine.takeNeeds = () => { throw new Error('stop') }
    await expect(engine.look(Array.from({ length: 201 }, (_, place) => snapshot(`a${place}`)))).rejects.toThrow('stop')
    expect(engine.isReading).toBe(false)
    const sizes: number[] = []
    engine.takeNeeds = part => { sizes.push(part.length) }
    await engine.look(Array.from({ length: 201 }, (_, place) => snapshot(`a${place}`)))
    expect(sizes).toEqual([200, 1])
    const other = await makeWorld([])
    await other.engine.ensureSession({ nativeId: 'n', cwd: '/repo' })
    const now = Date.now()
    other.sync('n', { events: [event('n', 'turn.started', { turnId: 't', text: 'Go' }, now)] })
    await other.engine.takeSnapshots([snapshot('n', { updatedAt: now - 25_000 })])
    expect(other.session('n').lastEventAt).toBe(now)
  })

  test('a check before the first look does not close the cards of running chats', async () => {
    const db = new Database(':memory:')
    const first = await makeWorld(['a'], db)
    first.sync('a', { events: [event('a', 'plan.proposed', { requestId: 'p', plan: 'Do it' })] })
    const engine = new Engine(db, first.adapter, 'pc')
    const states = () => [...engine.cards.values()].map(card => [card.state, card.revision])
    engine.refreshConnections()
    engine.checkSilence()
    expect(states()).toEqual([['new', 1]])
    await engine.look([snapshot('a', { live: { status: 'waiting', waitingFor: 'plan review' } })])
    engine.refreshConnections()
    expect(states()).toEqual([['new', 1]])
  })

  test('Git is not started for a folder that is deleted', async () => {
    const place = await findPlace('/work/app/.claude/worktrees/gone')
    expect(place).toEqual({ root: '/work/app/.claude/worktrees/gone', project: '/work/app', isGit: false })
  })
})

describe('the list of chats', () => {
  const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`
  const message = (type: string, timestamp: string, more = {}) => ({ type, uuid: `${type}-${timestamp}`, timestamp, cwd: '/work', message: { role: type, content: 'Hi' }, ...more })
  function saveChats(chats: Record<number, object[]>) {
    const folder = process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'acc-'))
    mkdirSync(join(folder, 'projects/work'), { recursive: true })
    for (const [number, lines] of Object.entries(chats)) writeFileSync(join(folder, 'projects/work', `${id(Number(number))}.jsonl`), lines.map(line => JSON.stringify(line)).join('\n'))
  }

  test('the time is the time of the last message, not of the file', async () => {
    saveChats({ 1: [message('user', '2026-01-01T10:00:00.000Z'), message('assistant', '2026-01-01T10:05:00.000Z'), { type: 'cost-state' }, { type: 'last-prompt', lastPrompt: 'Hi' }] })
    expect((await listChats())[0]!.updatedAt).toBe(Date.parse('2026-01-01T10:05:00.000Z'))
  })

  test('a big last message does not make the chat look old', async () => {
    saveChats({ 1: [message('user', '2026-01-01T10:00:00.000Z'), message('assistant', '2026-03-01T10:00:00.000Z', { message: { content: 'x'.repeat(300_000) } })] })
    expect((await listChats())[0]!.updatedAt).toBeGreaterThan(Date.parse('2026-03-01T00:00:00.000Z'))
  })

  test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a file that cannot be read now is read the next time', async () => {
    saveChats({ 1: [message('user', '2026-01-01T10:00:00.000Z')] })
    const file = join(process.env.CLAUDE_CONFIG_DIR!, 'projects/work', `${id(1)}.jsonl`)
    chmodSync(file, 0)
    expect(await listChats()).toEqual([])
    chmodSync(file, 0o600)
    expect(await listChats()).toHaveLength(1)
  })

  test('without the list of Claude Desktop, only new chats are listed, and no runs of scripts', async () => {
    const at = (days: number) => new Date(Date.now() - days * day).toISOString()
    saveChats({ 1: [message('user', at(1), { entrypoint: 'sdk-cli' })], 2: [message('user', at(1), { entrypoint: 'cli' })], 3: [message('user', at(2), { entrypoint: 'sdk-cli' }), message('user', at(1), { entrypoint: 'cli' })], 4: [message('user', at(30), { entrypoint: 'cli' })], 5: [message('user', at(1), { cwd: '/data/claude-code-spare/spare-1' })] })
    const adapter = new ClaudeAdapter('pc', () => '/not/here', new DesktopList(() => null))
    expect(Object.fromEntries((await adapter.discover()).map(item => [item.nativeId, item.isListed]))).toEqual({ [id(1)]: false, [id(2)]: true, [id(3)]: true, [id(4)]: false })
    expect(adapter.health().find(item => item.id === 'claude-desktop')).toMatchObject({ ok: false, detail: expect.stringContaining('Not found') })
  })

  test('an empty chat that Claude Desktop keeps ready is not listed, and a chat that is gone leaves the list', async () => {
    expect([isSpareFolder('C:\\Data\\Claude\\claude-code-spare\\spare-1'), isSpareFolder('/work/claude-code-spare-parts')]).toEqual([true, false])
    const { engine, session } = await makeWorld([])
    await engine.ensureSession({ nativeId: 'spare', cwd: '/repo/claude-code-spare/spare-1' })
    expect(session('spare').isListed).toBe(false)
    await engine.look([snapshot('a', { live: null }), snapshot('b')])
    await engine.look([])
    await engine.look([snapshot('b')])
    expect(session('a').isListed).toBe(true)
    vi.useFakeTimers({ now: Date.now() + 6 * 60_000 })
    await engine.look([])
    expect(session('a').isListed).toBe(true)
    await engine.look([snapshot('b')])
    vi.useRealTimers()
    expect([session('a').isListed, session('b').isListed]).toEqual([false, true])
  })
})

describe('the data folder of Claude Desktop', () => {
  test('the path of its claude program tells the folder', () => {
    expect(desktopFolderOf('C:\\Users\\me\\AppData\\Local\\Claude-3p\\claude-code\\2.1.354\\0c55\\claude.exe')).toBe('C:\\Users\\me\\AppData\\Local\\Claude-3p')
    expect(desktopFolderOf('/home/me/.config/Claude/claude-code/2.1.354/claude')).toBe('/home/me/.config/Claude')
    expect(desktopFolderOf('/home/me/.local/bin/claude')).toBe('')
  })

  test.skipIf(process.platform === 'win32')('the system tells the path of a running program', async () => {
    expect((await programPathsOf([process.pid]))!.map(path => realpathSync(path))).toEqual([realpathSync(process.execPath)])
    expect(await programPathsOf([])).toEqual([])
    expect(((await programPathsOf([999_999_999])) ?? []).filter(Boolean)).toEqual([])
  })

  test('the folder of the running Claude Desktop is used, also when the search found another one', async () => {
    const make = (title: string) => {
      const folder = mkdtempSync(join(tmpdir(), 'acc-data-'))
      mkdirSync(join(folder, 'claude-code-sessions/me/team'), { recursive: true })
      const desktopId = 'local_00000000-0000-4000-8000-000000000001'
      writeFileSync(join(folder, `claude-code-sessions/me/team/${desktopId}.json`), JSON.stringify({ sessionId: desktopId, cliSessionId: 'cli-1', title, isArchived: true }))
      return folder
    }
    const [wrong, right] = [make('Wrong'), make('Right')]
    const list = new DesktopList(() => join(wrong, 'claude-code-sessions'))
    expect((await list.read()).get('cli-1')?.title).toBe('Wrong')
    list.learn('/not/here')
    list.learn(right)
    expect((await list.read()).get('cli-1')?.title).toBe('Right')
    const old = make('Old')
    for (const part of ['', '/me', '/me/team']) utimesSync(join(old, `claude-code-sessions${part}`), 1000, 1000)
    list.learn(old)
    expect((await list.read()).get('cli-1')?.title).toBe('Right')
    writeFileSync(join(right, 'config.json'), JSON.stringify({ lastKnownAccountUuid: 'me', lastActiveOrgUuid: 'empty' }))
    mkdirSync(join(right, 'claude-code-sessions/me/empty'))
    expect((await list.read()).get('cli-1')?.isListed).toBe(false)
  })

  test('on Windows the folder with the newest list is used', () => {
    const base = mkdtempSync(join(tmpdir(), 'acc-win-'))
    const roaming = join(base, 'Roaming')
    const local = join(base, 'Local')
    const make = (folder: string, time: number) => { const list = join(folder, 'claude-code-sessions/me/team'); mkdirSync(list, { recursive: true }); for (const part of [list, join(list, '..'), join(list, '../..')]) utimesSync(part, time, time); return folder }
    const store = make(join(local, 'Packages/Claude_abc/LocalCache/Roaming/Claude'), 2000)
    make(join(roaming, 'Claude'), 1000)
    const newest = make(join(local, 'Claude-3p'), 3000)
    mkdirSync(join(roaming, 'Other app'), { recursive: true })
    expect(windowsFolders(roaming, local)).toEqual([newest, store, join(roaming, 'Claude')])
    const otherName = make(join(local, 'Packages/Company.Desktop_xyz/LocalCache/Local/Assistant'), 4000)
    expect(windowsFolders(roaming, local)[0]).toBe(otherName)
    expect(windowsFolders('/not/here', '/not/there')).toEqual([])
    if (process.platform === 'win32' || process.getuid?.() === 0) return
    chmodSync(join(roaming, 'Claude/claude-code-sessions/me'), 0)
    expect(windowsFolders(roaming, local)[0]).toBe(otherName)
    chmodSync(join(roaming, 'Claude/claude-code-sessions/me'), 0o700)
  })
})
