import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { DesktopList } from '@acc/adapters'
import { isInList, noFilters } from '../../packages/dashboard/src/filters'

const idOf = (number: number) => `local_00000000-0000-4000-8000-00000000000${number}`
function makeDesktop() {
  const folder = mkdtempSync(join(tmpdir(), 'acc-desktop-'))
  mkdirSync(join(folder, 'account/team'), { recursive: true })
  let time = 1000
  const save = (number: number, change: object, team = 'account/team') => {
    mkdirSync(join(folder, team), { recursive: true })
    const file = join(folder, team, `${idOf(number)}.json`)
    writeFileSync(file, JSON.stringify({ sessionId: idOf(number), cliSessionId: `cli-${number}`, title: `Name ${number}`, isArchived: false, lastActivityAt: number, ...change }))
    utimesSync(file, time, time)
    time += 1
    return file
  }
  return { folder, save, list: new DesktopList(() => folder) }
}

test('a session has the name and the archive state from Claude Desktop', async () => {
  const { save, list } = makeDesktop()
  save(1, { isStarred: true })
  save(2, { isArchived: true })
  const found = await list.read()
  expect(found.get('cli-1')).toMatchObject({ desktopId: idOf(1), title: 'Name 1', isListed: true, isPinned: true })
  expect(found.get('cli-2')).toMatchObject({ isListed: false })
  save(1, { title: 'Other name', isArchived: true })
  expect((await list.read()).get('cli-1')).toMatchObject({ title: 'Other name', isListed: false })
})

test('runs of a scheduled task are not listed, only the newest one when it waits', async () => {
  const { save, list } = makeDesktop()
  const waits = { lastAssistantUuid: 'u', postTurnSummary: { summarizes_uuid: 'u', status_category: 'blocked', needs_action: 'pick one' } }
  save(1, { scheduledTaskId: 'daily', createdAt: 1, ...waits })
  save(2, { scheduledTaskId: 'daily', createdAt: 2, ...waits })
  save(3, { scheduledTaskId: 'weekly', createdAt: 3, ...waits })
  save(4, { scheduledTaskId: 'weekly', createdAt: 4 })
  save(5, { scheduledTaskId: 'daily', createdAt: 5, personWroteAfterStart: true })
  save(6, { scheduledTaskId: 'gone', scheduledTaskDeleted: true })
  save(7, {})
  const found = await list.read()
  expect([1, 2, 3, 4, 5, 6, 7].filter(number => found.get(`cli-${number}`)!.isListed)).toEqual([5, 6, 7])
  save(8, { scheduledTaskId: 'daily', createdAt: 100, ...waits })
  save(9, { scheduledTaskId: 'daily', createdAt: 50, ...waits })
  const later = await list.read()
  expect([5, 8, 9].filter(number => later.get(`cli-${number}`)!.isListed)).toEqual([5, 8])
})

test('after /clear only the newest part is in the list', async () => {
  const { save, list } = makeDesktop()
  save(1, { cliSessionId: 'new', priorCliSessionIds: ['old', 'new'] })
  const found = await list.read()
  expect(found.get('new')?.isListed).toBe(true)
  expect(found.get('old')).toMatchObject({ desktopId: idOf(1), isListed: false })
})

test('the same session in two accounts counts one time, and the newest file wins', async () => {
  const { save, list } = makeDesktop()
  save(1, { lastActivityAt: 9, title: 'Newest' }, 'b/team')
  save(1, { lastActivityAt: 5, title: 'Older' }, 'a/team')
  const found = await list.read()
  expect(found.size).toBe(1)
  expect(found.get('cli-1')?.title).toBe('Newest')
})

test('only the account that Claude Desktop uses now counts', async () => {
  const { folder, save } = makeDesktop()
  const base = join(folder, 'claude-code-sessions')
  save(1, { isArchived: true }, 'claude-code-sessions/me/now')
  save(1, { isArchived: false }, 'claude-code-sessions/me/before')
  save(2, {}, 'claude-code-sessions/me/before')
  writeFileSync(join(folder, 'config.json'), JSON.stringify({ lastKnownAccountUuid: 'me', lastActiveOrgUuid: 'now' }))
  const found = await new DesktopList(() => base).read()
  expect([...found.keys()]).toEqual(['cli-1'])
  expect(found.get('cli-1')?.isListed).toBe(false)
})

test('the note "blocked" counts only for the last turn', async () => {
  const { save, list } = makeDesktop()
  const note = { status_category: 'blocked', needs_action: 'run the command', status_detail: 'Fix is ready', summarizes_uuid: 'm1' }
  save(1, { postTurnSummary: note, lastAssistantUuid: 'm1' })
  save(2, { postTurnSummary: note, lastAssistantUuid: 'm2' })
  save(3, { postTurnSummary: { ...note, status_category: 'completed' }, lastAssistantUuid: 'm1' })
  const found = await list.read()
  expect(found.get('cli-1')?.needs).toEqual({ action: 'run the command', detail: 'Fix is ready' })
  expect([found.get('cli-2')?.needs, found.get('cli-3')?.needs]).toEqual([null, null])
})

test('a half written file keeps the last good state, and a deleted file leaves the list', async () => {
  const { save, list } = makeDesktop()
  const file = save(1, {})
  await list.read()
  const text = readFileSync(file, 'utf8')
  writeFileSync(file, text.slice(0, 20))
  expect((await list.read()).get('cli-1')?.title).toBe('Name 1')
  rmSync(file)
  expect((await list.read()).size).toBe(0)
})

test('without Claude Desktop nothing is found', async () => {
  expect((await new DesktopList(() => null).read()).size).toBe(0)
  expect((await new DesktopList(() => '/not/here').read()).size).toBe(0)
})

test('archived sessions show up only in the full list', () => {
  const archived = { isListed: false } as Parameters<typeof isInList>[0]
  expect(isInList(archived, noFilters)).toBe(false)
  expect(isInList(archived, { ...noFilters, list: 'all' })).toBe(true)
})
