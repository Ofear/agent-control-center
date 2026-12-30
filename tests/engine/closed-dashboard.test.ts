import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { findClaude } from '@acc/adapters'
import { startFakeModel } from './fake-model'
import { makeFolders, Service, startClaude, until, wait, type Folders } from './world'

const hasClaude = (() => { try { execFileSync(findClaude(), ['--version']); return true } catch { return false } })()
const key = () => crypto.randomUUID()

describe.skipIf(!hasClaude)('a closed dashboard', () => {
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

  test('nothing is lost while the dashboard is closed', async () => {
    const session = claude()
    await connected(session)
    await service.stop()
    session.say('ASK_ME')
    await until('saved events', () => readdirSync(join(folders.data, 'spool')).length)
    await until('Claude still works', () => session.asked.length)
    await service.start()
    const card = await until('card after the restart', () => service.card(session.state.id, 'decision'), 25_000)
    await until('connected again', async () => (await service.session(session.state.id)).capabilities.reply, 25_000)
    expect((await answer(card, { optionId: 'q0' })).ok).toBe(true)
    await until('answer arrives', () => session.texts.some(text => text.includes('Red')))
  })

  test('a "Block" rule also works while the dashboard is closed', async () => {
    const session = claude(folders.repo, 'acceptEdits')
    const view = await connected(session)
    await service.post('/api/scope', { sessionId: view.id, included: [], excluded: [], includedPaths: ['web/**'], excludedPaths: [], exemptions: [], mode: 'enforce', note: '' })
    await service.stop()
    await wait(1500)
    const rules = JSON.parse(readFileSync(join(folders.data, 'rules.json'), 'utf8'))
    expect(rules[session.state.id]).toMatchObject({ mode: 'enforce', included: ['web/**'] })
    session.say(`WRITE ${folders.repo}/server/closed.ts`)
    await until('blocked answer', () => session.texts.some(text => text.includes('outside the scope')))
    expect(existsSync(join(folders.repo, 'server/closed.ts'))).toBe(false)
  })

  test('a broken rule file does not stop the mod', async () => {
    await service.start()
    writeFileSync(join(folders.data, 'rules.json'), '{"half')
    const session = claude()
    await connected(session)
    session.say('ASK_ME')
    await until('card', () => service.card(session.state.id, 'decision'))
  })
})
