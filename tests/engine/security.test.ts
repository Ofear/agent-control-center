import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { makeFolders, Service, type Folders } from './world'

let folders: Folders
let service: Service
beforeAll(async () => { folders = makeFolders(); service = new Service(folders, 4850 + Math.floor(Math.random() * 100)); await service.start() })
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
