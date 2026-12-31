import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { findClaude } from '@acc/adapters'
import { startFakeModel } from './fake-model'
import { makeFolders, Service, startClaude, until, type Folders } from './world'

const hasClaude = (() => { try { execFileSync(findClaude(), ['--version']); return true } catch { return false } })()
const desktopId = (number: number) => `local_00000000-0000-4000-8000-00000000000${number}`

/** Claude Desktop stops the program of a chat that is off the screen. The test does the same, and it starts the program again when the link of the chat is opened. */
describe.skipIf(!hasClaude || process.platform === 'win32')('a chat that Claude Desktop put to sleep', () => {
  let model: Awaited<ReturnType<typeof startFakeModel>>
  let folders: Folders
  let service: Service
  let links: string
  const open: { stop: () => Promise<void> }[] = []

  const claude = (number: number, resume?: string) => { const chat = startClaude(folders, model.url, folders.repo, 'default', undefined, { desktopId: desktopId(number), resume }); open.push(chat); return chat }
  const addToDesktop = (number: number, sessionId: string) => writeFileSync(join(folders.base, 'desktop', `${desktopId(number)}.json`), JSON.stringify({ sessionId: desktopId(number), cliSessionId: sessionId, cwd: folders.repo, title: `Chat ${number}`, createdAt: 1, lastActivityAt: Date.now() }))
  const openedLinks = () => (existsSync(links) ? readFileSync(links, 'utf8').trim().split('\n') : [])

  beforeAll(async () => {
    model = await startFakeModel()
    folders = makeFolders()
    links = join(folders.base, 'links')
    const bin = join(folders.base, 'bin')
    mkdirSync(bin)
    mkdirSync(join(folders.base, 'desktop'))
    for (const name of ['xdg-open', 'open']) { writeFileSync(join(bin, name), `#!/bin/sh\necho "$1" >> "${links}"\n`); chmodSync(join(bin, name), 0o755) }
    // The page offers an answer to a sleeping chat only when new chats load the mod.
    writeFileSync(join(folders.claude, 'settings.json'), JSON.stringify({ enabledPlugins: { 'control-center@agent-control-center': true } }))
    service = new Service(folders, 4900 + Math.floor(Math.random() * 90), { PATH: `${bin}:${process.env.PATH}` })
    await service.start()
    await service.post('/api/settings', { approvedRoots: [folders.repo], briefings: false })
  })
  afterAll(async () => { await Promise.all(open.map(chat => chat.stop())); await service.stop(); model.stop() })

  test('gets the answer after the press, and the chat of the user comes back', async () => {
    const [sleeper, viewer] = [claude(1), claude(2)]
    sleeper.say('Shall I paint the door red?')
    viewer.say('Hello')
    await until('both answers', () => sleeper.texts.length && viewer.texts.length)
    addToDesktop(1, sleeper.state.id)
    addToDesktop(2, viewer.state.id)
    await until('the card', () => service.card(sleeper.state.id, 'decision'))
    await until('the Desktop chat', async () => (await service.session(viewer.state.id))?.desktopId === desktopId(2))
    await sleeper.stop()
    await until('sleep', async () => (await service.session(sleeper.state.id)).capabilities.wake, 30_000)

    const card = await service.card(sleeper.state.id, 'decision')
    const sent = await service.post('/api/action', { sessionId: card.sessionId, cardId: card.id, revision: card.revision, text: 'Yes, paint it', key: crypto.randomUUID(), back: viewer.state.id })
    expect(sent.ok).toBe(true)
    await until('the chat is opened', () => openedLinks().includes(`claude://claude.ai/epitaxy/${desktopId(1)}`))

    const awake = claude(1, sleeper.state.id)
    await until('the answer arrives', () => awake.texts.some(text => text.includes('Yes, paint it')), 30_000)
    await until('the answer is confirmed', async () => (await service.get('/api/state')).actions.find((action: any) => action.id === sent.action.id)?.status === 'resolved')
    await until('the way back', () => openedLinks().length === 2)
    expect(openedLinks()).toEqual([1, 2].map(number => `claude://claude.ai/epitaxy/${desktopId(number)}`))
    expect(awake.texts.filter(text => text.includes('Yes, paint it'))).toHaveLength(1)

    const facts = await service.post('/api/facts', { id: card.sessionId })
    expect(facts).toMatchObject({ turns: 2, lastMessage: 'Yes, paint it' })
    expect((await service.session(sleeper.state.id)).goal).toBe('Shall I paint the door red?')
  }, 120_000)
})
