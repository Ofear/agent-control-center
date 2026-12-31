import { execFile, execFileSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { findClaude } from '@acc/adapters'
import { makePlugin } from '../../scripts/plugin.mjs'
import { startFakeModel } from './fake-model'
import { makeFolders, startClaude, until, type Folders } from './world'

const root = join(import.meta.dirname, '../..')
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const hasClaude = (() => { try { execFileSync(findClaude(), ['--version']); return true } catch { return false } })()
const repo = 'https://github.com/Ofear/agent-control-center'

/** The plugin comes from a local Git repository that takes the place of GitHub. */
describe.skipIf(!hasClaude || process.platform === 'win32')('the plugin from GitHub', () => {
  const port = 4200 + Math.floor(Math.random() * 150)
  const address = `http://127.0.0.1:${port}`
  let folders: Folders
  let model: Awaited<ReturnType<typeof startFakeModel>>
  let env: Record<string, string>
  let openedLinks: string

  const claude = async (args: string[], more = {}) => (await promisify(execFile)(findClaude(), args, { cwd: folders.repo, env: { ...env, ...more } })).stdout
  const command = (text = '', more = {}) => claude(['-p', `/control-center ${text}`.trim()], more)
  const health = () => fetch(`${address}/health`).then(response => response.json() as Promise<{ version: string }>, () => null)
  const links = () => (existsSync(openedLinks) ? readFileSync(openedLinks, 'utf8').trim().split('\n') : [])
  const linkIn = (text: string) => /http\S+code=\w+/.exec(text)![0]
  const useLink = (link: string) => fetch(`${address}/local/login`, { method: 'POST', body: JSON.stringify({ code: new URL(link).searchParams.get('code') }) })
  const makeProgram = (folder: string, name: string, text: string) => { mkdirSync(folder, { recursive: true }); writeFileSync(join(folder, name), `#!/bin/sh\n${text}\n`); chmodSync(join(folder, name), 0o755) }

  beforeAll(async () => {
    folders = makeFolders()
    model = await startFakeModel()
    openedLinks = join(folders.base, 'opened')
    const market = join(folders.base, 'market')
    makePlugin(join(market, 'plugin'))
    cpSync(join(root, '.claude-plugin'), join(market, '.claude-plugin'), { recursive: true })
    const git = (...args: string[]) => execFileSync('git', ['-C', market, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args])
    git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-qm', 'plugin')
    writeFileSync(join(folders.base, '.gitconfig'), `[url "file://${market}"]\n  insteadOf = ${repo}.git\n  insteadOf = ${repo}\n  insteadOf = git@github.com:Ofear/agent-control-center.git\n`)

    const bin = join(folders.base, 'bin')
    for (const name of ['xdg-open', 'open']) makeProgram(bin, name, `echo "$1" >> "${openedLinks}"`)
    env = { HOME: folders.base, PATH: `${bin}:${process.env.PATH}`, CLAUDE_CONFIG_DIR: folders.claude, ACC_HOME: folders.data, ACC_PORT: String(port), ACC_DESKTOP: join(folders.base, 'desktop'), ANTHROPIC_BASE_URL: model.url, ANTHROPIC_AUTH_TOKEN: 'test-only', DISABLE_AUTOUPDATER: '1' }
    await claude(['plugin', 'install', 'control-center', '--marketplace', 'Ofear/agent-control-center'])
  })
  afterAll(async () => { await command('stop'); model.stop() })

  test('one command starts the page and opens it with a link that works', async () => {
    const text = await command()
    expect(text).toContain(`The page is open in your browser: ${address}`)
    expect((await health())?.version).toBe(version)
    await until('opened link', () => links().length === 1)
    expect((await useLink(links()[0]!)).status).toBe(200)
    expect((await useLink(linkIn(text))).status).toBe(200)
  })

  test('the second command only opens the page again', async () => {
    const before = readFileSync(join(folders.data, 'service.log'), 'utf8')
    await command()
    await until('second link', () => links().length === 2)
    expect(readFileSync(join(folders.data, 'service.log'), 'utf8')).toBe(before)
  })

  test('a chat with the plugin is connected, and the page knows where the mod came from', async () => {
    const { key } = await (await useLink(linkIn(await command()))).json() as { key: string }
    const state = () => fetch(`${address}/api/state`, { headers: { 'x-control-center': key } }).then(response => response.json() as Promise<any>)
    expect((await state()).bridge).toMatchObject({ isPlugin: true, installed: true })
    const session = startClaude(folders, model.url, folders.repo, 'default', env)
    session.say('Hello')
    await until('first answer', () => session.texts.length)
    await until('connected chat', async () => (await state()).sessions.find((item: any) => item.nativeId === session.state.id)?.capabilities.reply)
    const before = links().length
    session.say('/control-center')
    await until('page opened from a hosted chat', () => links().length === before + 1)
    await session.stop()
  })

  test('the tests of the tab pass in the real plugin engine', async () => {
    const { stdout, stderr } = await promisify(execFile)(findClaude(), ['plugin', 'test', join(root, 'packages/desktop-plugin/control-center')], { env })
    expect(stdout + stderr).toMatch(/[1-9]\d* pass/)
    expect(stdout + stderr).not.toContain('(fail)')
  })

  test('"stop" closes the page', async () => {
    expect(await command('stop')).toContain('The page is closed.')
    expect(await health()).toBeNull()
    expect(await command('stop')).toContain('The page does not run.')
  })

  test('a newer plugin replaces an older page that still runs', async () => {
    const old = join(folders.base, 'old')
    makePlugin(old)
    const file = join(old, 'app/service.mjs')
    writeFileSync(file, readFileSync(file, 'utf8').replaceAll(`"${version}"`, '"0.0.9"'))
    await promisify(execFile)(process.execPath, [file, '--background'], { env })
    expect((await health())?.version).toBe('0.0.9')
    await command()
    expect((await health())?.version).toBe(version)
  })

  test('a page that lost its files is started again', async () => {
    await command('stop')
    const lost = join(folders.base, 'lost')
    makePlugin(lost)
    await promisify(execFile)(process.execPath, [join(lost, 'app/service.mjs'), '--background'], { env })
    renameSync(lost, `${lost}-away`)
    expect((await fetch(address)).status).toBe(404)
    await command()
    expect((await fetch(address)).status).toBe(200)
  })

  test('with an old Node the user reads what to do', async () => {
    const bin = join(folders.base, 'old-node')
    makeProgram(bin, 'node', 'echo v20.1.0')
    expect(await command('', { PATH: `${bin}:${env.PATH}` })).toContain('needs Node.js 22.13 or newer')
  })
})
