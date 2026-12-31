import { execFileSync } from 'node:child_process'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { makePushKeys } from '../../packages/service/src/push'
import { makeFolders, Service, type Folders } from './world'

let folders: Folders
let service: Service
beforeAll(async () => { folders = makeFolders(); service = new Service(folders, 4850 + Math.floor(Math.random() * 100), { ACC_TAILSCALE: join(import.meta.dirname, '../fake-tailscale.mjs'), FAKE_TAILSCALE: join(folders.base, 'tailscale.json') }); await service.start() })
afterAll(() => service.stop())

const raw = (path: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) => new Promise<number>((resolve, reject) => {
  const call = request({ host: '127.0.0.1', port: service.port, path, method: options.method ?? 'GET', headers: options.headers }, response => { response.resume(); resolve(response.statusCode!) })
  call.on('error', reject)
  call.end(options.body)
})
const key = () => JSON.parse(readFileSync(join(folders.data, 'keys.json'), 'utf8')).browser as string

test('no login, no data', async () => {
  expect(await raw('/api/state')).toBe(401)
  expect(await raw('/api/state', { headers: { 'x-control-center': 'wrong' } })).toBe(401)
  expect(await raw('/local/code')).toBe(401)
  expect(await raw('/bridge/sync', { method: 'POST', body: '{}' })).toBe(401)
  for (const path of ['/bridge/tab', '/bridge/tab/answer', '/bridge/tab/card', '/bridge/tab/open']) expect(await raw(path, { method: 'POST', body: '{}' })).toBe(401)
  expect(await raw('/local/login', { method: 'POST', body: '{"code":"guess"}' })).toBe(401)
})
test('another website cannot send a command, also when it knows the key', async () => {
  const headers = { 'x-control-center': key(), 'content-type': 'application/json' }
  expect(await raw('/api/refresh', { method: 'POST', headers: { 'content-type': 'application/json' } })).toBe(401)
  expect(await raw('/api/refresh', { method: 'POST', headers: { ...headers, origin: 'https://evil.example' } })).toBe(403)
  expect(await raw('/api/state', { headers: { ...headers, host: 'evil.example' } })).toBe(403)
  expect(await raw('/api/refresh', { method: 'POST', headers: { ...headers, origin: service.url } })).toBe(200)
})
test('files outside the web folder are not served', async () => {
  for (const path of ['/../service.mjs', '/%2e%2e/service.mjs', '/..%2fservice.mjs', '/assets/../../service.mjs', '/%5c..%5cservice.mjs']) expect(await raw(path)).toBe(404)
})
test('a login link works one time', async () => {
  const { local } = JSON.parse(readFileSync(join(folders.data, 'keys.json'), 'utf8'))
  const { code } = (await (await fetch(`${service.url}/local/code`, { headers: { authorization: `Bearer ${local}` } })).json()) as { code: string }
  const login = () => raw('/local/login', { method: 'POST', body: JSON.stringify({ code }) })
  expect(await login()).toBe(200)
  expect(await login()).toBe(401)
})
test.skipIf(process.platform !== 'linux')('the port is open only on this computer', () => {
  const lines = execFileSync('ss', ['-Hltn', `sport = :${service.port}`]).toString().trim().split('\n')
  expect(lines.map(line => line.split(/\s+/)[3])).toEqual([`127.0.0.1:${service.port}`])
})
test.skipIf(process.platform === 'win32')('only the user can read the data files', () => {
  for (const name of ['keys.json', 'data.db', 'bridge.json']) expect(statSync(join(folders.data, name)).mode & 0o077).toBe(0)
})
test.skipIf(process.platform === 'win32')('the phone gets in only with a code, only at its own address, and only until it is removed', async () => {
  const host = `pc.example.ts.net:${service.port}`
  const origin = `https://${host}`
  const fromPhone = (path: string, headers: Record<string, string> = {}, method = 'GET', body?: string) => raw(path, { method, headers: { host, 'content-type': 'application/json', ...headers }, body })
  expect(await fromPhone('/')).toBe(403)
  expect((await service.post('/api/phones/connect', {})).step).toBe('on')
  expect(await fromPhone('/')).toBe(200)
  expect(await fromPhone('/api/state')).toBe(401)
  expect(await raw('/', { headers: { host: `other.example.ts.net:${service.port}` } })).toBe(403)

  const { code, link } = await service.post('/api/phones/code', {})
  expect(link).toBe(`${origin}/?code=${code}`)
  const login = await service.post('/local/login', { code, name: 'Android phone' })
  const mine = { 'x-control-center': login.key }
  expect(await fromPhone('/api/state', mine)).toBe(200)
  expect(await fromPhone('/api/refresh', { ...mine, origin }, 'POST', '{}')).toBe(200)
  expect(await fromPhone('/api/refresh', { ...mine, origin: 'https://evil.example' }, 'POST', '{}')).toBe(403)
  expect(await fromPhone('/local/code', { authorization: `Bearer ${login.key}` })).toBe(401)
  expect(await fromPhone('/bridge/sync', { authorization: `Bearer ${login.key}` }, 'POST', '{}')).toBe(401)
  expect(await fromPhone('/bridge/tab', { authorization: `Bearer ${login.key}` }, 'POST', '{}')).toBe(401)
  expect(JSON.stringify(await service.get('/api/phones'))).not.toContain(login.key)
  expect(JSON.stringify(await service.get('/api/export'))).not.toContain(login.key)

  expect(await fromPhone('/api/phones/code', { ...mine, origin }, 'POST', '{}')).toBe(403)
  expect(await fromPhone('/api/phones/disconnect', { ...mine, origin }, 'POST', '{}')).toBe(403)

  const stream = await fetch(`${service.url}/api/stream`, { headers: mine })
  const ended = (async () => { for await (const _ of stream.body!) { /* only wait for the end */ } })().then(() => 'ended', () => 'ended')
  const [phone] = (await service.get('/api/phones')).phones
  await service.post('/api/phones/remove', { id: phone.id })
  expect(await ended).toBe('ended')
  expect(await fromPhone('/api/state', mine)).toBe(401)

  await service.stop(); await service.start()
  expect(await fromPhone('/')).toBe(200)
  await service.post('/api/phones/disconnect', {})
  expect(await fromPhone('/')).toBe(403)
})
test.skipIf(process.platform === 'win32')('a phone keeps its access when Tailscale does not answer for a moment', async () => {
  await service.post('/api/phones/connect', {})
  const file = join(folders.base, 'tailscale.json')
  const good = readFileSync(file, 'utf8')
  writeFileSync(file, JSON.stringify({ ...JSON.parse(good), isBroken: true }))
  expect((await service.get('/api/phones')).step).toBe('no-answer')
  expect(await raw('/', { headers: { host: `pc.example.ts.net:${service.port}` } })).toBe(200)
  writeFileSync(file, good)
  expect((await service.get('/api/phones')).step).toBe('on')
})
test('messages are not "on" when the test message fails', async () => {
  const { code } = await service.post('/api/phones/connect', {}).then(() => service.post('/api/phones/code', {}))
  const { key: phoneKey } = await service.post('/local/login', { code, name: 'iPhone' })
  const target = { endpoint: 'https://127.0.0.1:1/none', keys: { p256dh: makePushKeys().publicKey, auth: 'BTBZMqHH6r4Tts7J_aSIgg' } }
  expect(await raw('/api/phones/news', { method: 'POST', headers: { 'x-control-center': phoneKey, 'content-type': 'application/json' }, body: JSON.stringify({ target }) })).toBe(400)
  expect((await service.get('/api/phones')).phones.at(-1)).toMatchObject({ name: 'iPhone', hasNews: false })
})
