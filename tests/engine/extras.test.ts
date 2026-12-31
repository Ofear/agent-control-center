import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { readPullRequest } from '../../packages/service/src/git'
import { startFakeModel } from './fake-model'
import { makeFolders, Service, startClaude, until, type Folders } from './world'

let model: Awaited<ReturnType<typeof startFakeModel>>
let folders: Folders
let service: Service
beforeAll(async () => {
  model = await startFakeModel()
  folders = makeFolders()
  service = new Service(folders, 4960 + Math.floor(Math.random() * 30), { ANTHROPIC_BASE_URL: model.url, ANTHROPIC_AUTH_TOKEN: 'test-only' })
  await service.start()
  // No folder is picked here: the first start must show every session.
})
afterAll(async () => { await service.stop(); model.stop() })

test('an AI summary is made only after it is turned on', async () => {
  const session = startClaude(folders, model.url)
  session.say('Hello')
  const view = await until('idle session', async () => { const found = await service.session(session.state.id); return found?.execution === 'idle' && found.latestAnswer && found })
  expect(view.aiSummary).toBeNull()
  await service.post('/api/project', { id: view.projectId, aiSummaries: true })
  session.say('Go on')
  const summary = await until('summary', async () => (await service.session(session.state.id)).aiSummary, 25_000)
  expect(summary).toMatchObject({ now: 'The work is ready', next: 'Write tests' })
  await session.stop()
})

test.skipIf(process.platform === 'win32')('a pull request is "ready" only when all checks passed', async () => {
  const answer = { number: 7, url: 'https://github.com/a/b/pull/7', state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', reviewDecision: '', statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }] }
  const path = process.env.PATH
  const read = async (change: object) => {
    writeFileSync(join(folders.base, 'gh'), `#!/bin/sh\necho '${JSON.stringify({ ...answer, ...change })}'\n`)
    chmodSync(join(folders.base, 'gh'), 0o755)
    process.env.PATH = `${folders.base}:${path}`
    try { return await readPullRequest(folders.repo) } finally { process.env.PATH = path }
  }
  expect(await read({})).toMatchObject({ ready: true, note: 'ready' })
  expect(await read({ statusCheckRollup: [{ status: 'IN_PROGRESS', conclusion: '' }] })).toMatchObject({ ready: false, note: '1 check not ready yet' })
  expect(await read({ statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'FAILURE' }] })).toMatchObject({ ready: false, note: '1 check failed' })
  expect(await read({ statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'ACTION_REQUIRED' }] })).toMatchObject({ ready: false })
  expect(await read({ state: 'MERGED', mergeable: 'UNKNOWN' })).toMatchObject({ ready: false, note: 'merged' })
  expect(await read({ mergeable: 'UNKNOWN' })).toBeNull()
  expect(await read({ isDraft: true })).toMatchObject({ ready: false })
})

test('a chat that waits gets a briefing from the real Claude program', async () => {
  const session = startClaude(folders, model.url)
  session.say('ASK_ME')
  const card = await until('briefing', async () => { const found = await service.card(session.state.id, 'decision'); return found?.briefing && found }, 40_000)
  expect(card).toMatchObject({ briefingState: 'ready', briefing: { about: 'A test chat', done: ['It started'], wants: 'Pick a colour' } })
  expect(card.options.map((option: any) => option.label)).toEqual(['Red', 'Blue'])
  await session.stop()
})
