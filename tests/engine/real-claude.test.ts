import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { findClaude } from '@acc/adapters'
import { startFakeModel } from './fake-model'
import { makeFolders, Service, startClaude, until, wait, type Folders } from './world'

const hasClaude = (() => { try { execFileSync(findClaude(), ['--version']); return true } catch { return false } })()
const key = () => crypto.randomUUID()

describe.skipIf(!hasClaude)('the real Claude Code program with the real mod', () => {
  let model: Awaited<ReturnType<typeof startFakeModel>>
  let folders: Folders
  let service: Service
  const open: { stop: () => Promise<void> }[] = []
  const claude = (...args: [cwd?: string, mode?: 'default' | 'plan' | 'bypassPermissions' | 'acceptEdits']) => { const session = startClaude(folders, model.url, ...args); open.push(session); return session }
  const answer = (card: any, reply: object) => service.post('/api/action', { sessionId: card.sessionId, cardId: card.id, revision: card.revision, key: key(), ...reply })
  const connected = async (session: ReturnType<typeof claude>) => { session.say('Hello'); await until('first answer', () => session.texts.length); return until('connected session', async () => { const found = await service.session(session.state.id); return found?.capabilities.reply && found.execution === 'idle' && found }) }

  beforeAll(async () => {
    model = await startFakeModel()
    folders = makeFolders()
    service = new Service(folders, 4400 + Math.floor(Math.random() * 400))
    await service.start()
    await service.post('/api/settings', { approvedRoots: [folders.repo] })
  })
  afterAll(async () => { await Promise.all(open.map(session => session.stop())); await service.stop(); model.stop() })

  test.concurrent('a click answers the right session, and the other session still waits', async () => {
    const [first, second] = [claude(), claude()]
    first.say('ASK_ME'); second.say('ASK_ME')
    const card = await until('card of the first session', () => service.card(first.state.id, 'decision'))
    const other = await until('card of the second session', () => service.card(second.state.id, 'decision'))
    expect(card.title).toBe('Which color?')
    const sent = await answer(card, { optionId: 'q1' })
    expect(sent.ok).toBe(true)
    await until('Claude continues', () => first.texts.some(text => text.includes('Which color?') && text.includes('Blue')))
    await until('action is resolved', async () => (await service.get('/api/state')).actions.find((action: any) => action.id === sent.action.id)?.status === 'resolved')
    expect(second.texts).toEqual([])
    expect((await service.card(second.state.id)).id).toBe(other.id)
    expect((await service.session(first.state.id)).desktopId).toBe('local_00000000-0000-4000-8000-000000000001')
  })

  test.concurrent('a message starts a new turn in an idle session', async () => {
    const session = claude()
    const view = await connected(session)
    expect(view.execution).toBe('idle')
    expect((await service.post('/api/action', { sessionId: view.id, text: 'Please go on', key: key() })).ok).toBe(true)
    await until('new turn', () => session.texts.includes('Heard: Please go on'))
  })

  test.concurrent('a blocked file is not written, an allowed file is', async () => {
    const session = claude(folders.repo, 'acceptEdits')
    const view = await connected(session)
    await service.post('/api/scope', { sessionId: view.id, included: [], excluded: [], includedPaths: ['web/**'], excludedPaths: ['server/**'], exemptions: [], mode: 'enforce', note: '' })
    await wait(1500)
    session.say(`WRITE ${folders.repo}/server/new.ts`)
    await until('blocked answer', () => session.texts.some(text => text.includes('outside the scope')))
    expect(existsSync(join(folders.repo, 'server/new.ts'))).toBe(false)
    expect((await until('scope card', () => service.card(session.state.id, 'scope_violation'))).paths).toEqual(['server/new.ts'])
    session.say(`WRITE ${folders.repo}/web/new.ts`)
    await until('allowed file', () => existsSync(join(folders.repo, 'web/new.ts')))
    await until('changed file in the dashboard', async () => (await service.session(session.state.id)).changedPaths['web/new.ts'] === 'verified')
  })

  test.concurrent.each(['default', 'bypassPermissions'] as const)('with a scope, a command that can change files asks first (mode %s)', async mode => {
    const session = claude(folders.repo, mode)
    const view = await connected(session)
    await service.post('/api/scope', { sessionId: view.id, included: [], excluded: [], includedPaths: ['web/**'], excludedPaths: [], exemptions: [], mode: 'enforce', note: '' })
    await wait(1500)
    session.say(`RUN touch server/${mode}.txt`)
    await until('question to the person', () => session.asked.some(item => item.tool === 'Bash'))
    expect(existsSync(join(folders.repo, `server/${mode}.txt`))).toBe(false)
    expect((await until('permission card', () => service.card(session.state.id, 'permission'))).title).toContain(`touch server/${mode}.txt`)
  })

  test.concurrent('after /clear, questions and answers use the new session', async () => {
    const session = claude()
    const old = await connected(session)
    await service.post('/api/scope', { sessionId: old.id, included: [], excluded: [], includedPaths: ['web/**'], excludedPaths: [], exemptions: [], mode: 'enforce', note: '' })
    session.say('/clear')
    await until('new id', async () => { session.say('Hello again'); await wait(500); return session.state.id !== old.nativeId })
    session.say('ASK_ME')
    const card = await until('card of the new session', () => service.card(session.state.id, 'decision'))
    expect((await answer(card, { optionId: 'q1' })).ok).toBe(true)
    await until('Claude continues', () => session.texts.some(text => text.includes('Blue')))
    expect(await service.card(old.nativeId, 'decision')).toBeUndefined()
    session.say(`WRITE ${folders.repo}/server/after-clear.ts`)
    await until('still blocked', () => session.texts.some(text => text.includes('outside the scope')))
    expect(existsSync(join(folders.repo, 'server/after-clear.ts'))).toBe(false)
  })

  test.concurrent('a message to a session that waits is accepted, and does not block the answer', async () => {
    const session = claude()
    const view = await connected(session)
    session.say('ASK_ME')
    const card = await until('card', () => service.card(session.state.id, 'decision'))
    const sent = await service.post('/api/action', { sessionId: view.id, text: 'Read this later', key: key() })
    await until('accepted', async () => (await service.get('/api/state')).actions.find((action: any) => action.id === sent.action.id)?.status === 'acknowledged')
    expect((await answer(card, { optionId: 'q0' })).ok).toBe(true)
    await until('message is read after the turn', () => session.texts.includes('Heard: Read this later'))
  })

  test.concurrent('changes to a plan go back to Claude', async () => {
    const session = claude(folders.repo, 'plan')
    session.say('PLAN Edit server/api.ts and web/page.ts')
    const card = await until('plan card', () => service.card(session.state.id, 'decision'))
    expect(card.paths).toEqual(['server/api.ts', 'web/page.ts'])
    expect((await answer(card, { text: 'Leave the server alone' })).ok).toBe(true)
    await until('Claude reads the changes', () => session.texts.some(text => text.includes('Leave the server alone')))
  })

  test.concurrent('a folder that is not approved sends nothing', async () => {
    const session = claude(folders.other)
    session.say('ASK_ME')
    await until('question in Claude', () => session.asked.length)
    await wait(1500)
    expect(await service.session(session.state.id)).toBeUndefined()
    expect(existsSync(join(folders.data, 'spool')) ? readdirSync(join(folders.data, 'spool')) : []).toEqual([])
  })

})
