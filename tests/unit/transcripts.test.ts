import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, test } from 'vitest'
import { currentMessages, listChats, readMessages } from '../../packages/adapters/src/transcripts'

const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`
const user = (uuid: string, parentUuid: string | null, text: string, more = {}) => ({ type: 'user', uuid, parentUuid, timestamp: '2026-01-01T10:00:00.000Z', cwd: '/work/app', gitBranch: 'main', message: { role: 'user', content: text }, ...more })
const claude = (uuid: string, parentUuid: string | null, text: string, more = {}) => ({ ...user(uuid, parentUuid, ''), type: 'assistant', message: { id: `answer-${uuid}`, content: [{ type: 'text', text }] }, ...more })
const ids = (lines: object[]) => currentMessages(lines as never).messages.map(message => message.uuid)

let folder: string
const save = (number: number, lines: object[], project = 'work-app') => {
  mkdirSync(join(folder, 'projects', project), { recursive: true })
  const path = join(folder, 'projects', project, `${id(number)}.jsonl`)
  writeFileSync(path, lines.map(line => JSON.stringify(line)).join('\n') + '\n')
  return path
}
beforeEach(() => { folder = process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'acc-')) })

test('after a rewind only the new branch is left', () => {
  expect(ids([user('a', null, 'Hi'), claude('b', 'a', 'old'), user('c', 'b', 'old'), claude('d', 'a', 'new')])).toEqual(['a', 'd'])
})

test('tools that ran at the same time stay, with their results', () => {
  const same = { message: { id: 'one', content: [{ type: 'tool_use', name: 'Read' }] } }
  const lines = [user('a', null, 'Hi'), claude('b', 'a', '', same), claude('c', 'b', '', same), user('r1', 'b', '', { sourceToolAssistantUUID: 'b' }), user('r2', 'c', '', { sourceToolAssistantUUID: 'c' }), claude('d', 'r1', 'done')]
  expect(ids(lines)).toEqual(['a', 'b', 'c', 'r1', 'r2', 'd'])
})

test('hidden notes, helpers and summaries are left out, and a message typed during the work is shown', () => {
  const typed = { type: 'attachment', uuid: 'q', parentUuid: 'a', attachment: { type: 'queued_command', prompt: 'Also the footer', source_uuid: 'typed' } }
  const lines = [user('a', null, 'Hi'), typed, user('m', 'q', 'note', { isMeta: true }), user('s', 'm', 'summary', { isCompactSummary: true }), claude('b', 's', 'ok'), claude('x', 'b', 'helper', { isSidechain: true })]
  expect(ids(lines)).toEqual(['a', 'typed', 'b'])
  expect(currentMessages(lines as never).messages[1]).toMatchObject({ type: 'user', message: { content: 'Also the footer' } })
})

test('the text before a /compact is still there', () => {
  expect(ids([user('a', null, 'Hi'), claude('b', 'a', 'one'), { type: 'system', uuid: 'cut', parentUuid: null, logicalParentUuid: 'b' }, user('c', 'cut', 'Next')])).toEqual(['a', 'b', 'c'])
})

test('a big file is read from its end, also when a letter or a line is cut in two', async () => {
  const long = 'é'.repeat(700_000)
  save(1, Array.from({ length: 12 }, (_, at) => (at % 2 ? claude : user)(`m${at}`, at ? `m${at - 1}` : null, `${at} ${long}`)))
  const last = await readMessages(id(1), 5)
  expect(last.map(message => message.uuid)).toEqual(['m7', 'm8', 'm9', 'm10', 'm11'])
  expect((await readMessages(id(1), 100)).length).toBe(12)
  expect((last[1]!.message as { content: string }).content).toBe(`8 ${long}`)
  expect(await readMessages(id(9), 5)).toEqual([])
})

test('the list: own title first, then the title from Claude, then the first request', async () => {
  save(1, [user('a', null, '<local-command-caveat>x</local-command-caveat>'), user('b', 'a', 'Fix the login'), { type: 'ai-title', aiTitle: 'Login fix' }, { type: 'custom-title', customTitle: 'My login' }])
  save(2, [user('a', null, 'Fix it'), { type: 'ai-title', aiTitle: 'Small fix' }, { type: 'relocated', relocatedCwd: '/work/moved' }])
  save(3, [user('a', null, 'Only this')])
  save(4, [{ type: 'mode' }])
  const chats = Object.fromEntries((await listChats()).map(chat => [chat.id, chat]))
  expect(chats[id(1)]).toMatchObject({ title: 'My login', firstPrompt: 'Fix the login', cwd: '/work/app', branch: 'main', startedAt: Date.parse('2026-01-01T10:00:00Z') })
  expect(chats[id(2)]).toMatchObject({ title: 'Small fix', cwd: '/work/moved' })
  expect(chats[id(3)]!.title).toBe('Only this')
  expect(chats[id(4)]).toBeUndefined()
})

test('a changed file is read again, and of two copies the newest counts', async () => {
  utimesSync(save(1, [user('a', null, 'Old')]), 1000, 1000)
  expect((await listChats())[0]!.title).toBe('Old')
  save(1, [user('a', null, 'Newer')], 'other-folder')
  expect((await listChats()).map(chat => chat.title)).toEqual(['Newer'])
})
