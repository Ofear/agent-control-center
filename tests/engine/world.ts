import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { findClaude } from '@acc/adapters'

const root = join(import.meta.dirname, '../..')
/** The system gives a port that nobody uses. A random number can hit a used port, or one that Node blocks, such as 5060. */
export const freePort = () => new Promise<number>(resolve => { const server = createServer().listen(0, '127.0.0.1', () => { const { port } = server.address() as AddressInfo; server.close(() => resolve(port)) }) })
export const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
export async function until<T>(what: string, check: () => T | Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms
  while (Date.now() < end) { const value = await check(); if (value) return value as NonNullable<T>; await wait(80) }
  throw new Error(`Timeout: ${what}`)
}

/** Every test world has its own folders. The user's own Claude settings are never used. */
export function makeFolders() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'acc-real-')))
  const folders = { base, data: join(base, 'data'), claude: join(base, 'claude'), repo: join(base, 'repo'), other: join(base, 'other') }
  for (const folder of [folders.data, folders.claude, join(folders.repo, 'web'), join(folders.repo, 'server'), folders.other]) mkdirSync(folder, { recursive: true })
  writeFileSync(join(folders.repo, 'web/page.ts'), "import { api } from '../server/api'\napi()\n")
  writeFileSync(join(folders.repo, 'server/api.ts'), 'export const api = () => 1\n')
  const git = (...args: string[]) => execFileSync('git', ['-C', folders.repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args])
  git('init', '-q', '-b', 'main'); git('add', '.'); git('commit', '-qm', 'start')
  return folders
}
export type Folders = ReturnType<typeof makeFolders>

export class Service {
  private child: ChildProcess | null = null
  private key = ''
  constructor(private readonly folders: Folders, readonly port: number, private readonly env: Record<string, string> = {}) {}

  async start() {
    this.child = spawn(process.execPath, [join(root, 'dist/service.mjs'), '--no-open'], { env: { ...process.env, ACC_HOME: this.folders.data, ACC_PORT: String(this.port), CLAUDE_CONFIG_DIR: this.folders.claude, ACC_DESKTOP: join(this.folders.base, 'desktop'), ...this.env }, stdio: 'ignore' })
    await until('service start', () => fetch(`${this.url}/health`).then(response => response.ok, () => false))
    const keys = JSON.parse(readFileSync(join(this.folders.data, 'keys.json'), 'utf8'))
    const { code } = (await (await fetch(`${this.url}/local/code`, { headers: { authorization: `Bearer ${keys.local}` } })).json()) as { code: string }
    this.key = ((await (await fetch(`${this.url}/local/login`, { method: 'POST', body: JSON.stringify({ code }) })).json()) as { key: string }).key
  }
  async stop() {
    const child = this.child
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    await new Promise(resolve => { child.once('exit', resolve); child.kill('SIGKILL') })
  }
  get url() { return `http://127.0.0.1:${this.port}` }
  async get<T = any>(path: string): Promise<T> { return (await fetch(this.url + path, { headers: { 'x-control-center': this.key } })).json() as T }
  async post<T = any>(path: string, body: unknown): Promise<T> { return (await fetch(this.url + path, { method: 'POST', headers: { 'x-control-center': this.key, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as T }
  async session(id: string) { return (await this.get('/api/state')).sessions.find((item: any) => item.nativeId === id) }
  async card(id: string, kind?: string) { const session = await this.session(id); return (await this.get('/api/state')).cards.find((item: any) => item.sessionId === session?.id && (!kind || item.kind === kind) && !['resolved', 'obsolete'].includes(item.state)) }
}

/** A real Claude Code session that a program hosts, the same way Claude Desktop does it. */
export function startClaude(folders: Folders, modelUrl: string, cwd = folders.repo, permissionMode: 'default' | 'plan' | 'bypassPermissions' | 'acceptEdits' = 'default', installedPluginEnv?: Record<string, string>, { desktopId = 'local_00000000-0000-4000-8000-000000000001', resume }: { desktopId?: string; resume?: string } = {}) {
  const waiting: ((message: SDKUserMessage | null) => void)[] = []
  const ready: SDKUserMessage[] = []
  let isClosed = false
  async function* input() {
    while (!isClosed) {
      const next = ready.shift() ?? (await new Promise<SDKUserMessage | null>(resolve => waiting.push(resolve)))
      if (next) yield next
    }
  }
  const asked: { tool: string; input: any }[] = []
  const texts: string[] = []
  const state = { id: '' }
  const run = query({
    prompt: input(),
    options: {
      cwd, resume, pathToClaudeCodeExecutable: findClaude(), plugins: installedPluginEnv ? [] : [{ type: 'local', path: join(root, 'dist/claude-plugin/control-center') }], settingSources: installedPluginEnv ? ['user'] : [], permissionMode, allowDangerouslySkipPermissions: permissionMode === 'bypassPermissions', model: 'haiku',
      env: { HOME: folders.base, PATH: process.env.PATH, CLAUDE_CONFIG_DIR: folders.claude, ACC_HOME: folders.data, ANTHROPIC_BASE_URL: modelUrl, ANTHROPIC_AUTH_TOKEN: 'test-only', DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_HOST_SESSION_ID: desktopId, ...installedPluginEnv },
      canUseTool: (tool, toolInput, { signal }) => { asked.push({ tool, input: toolInput }); return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('closed')))) },
    },
  })
  const done = (async () => {
    for await (const message of run) {
      if ('session_id' in message && message.session_id) state.id = message.session_id
      if (message.type === 'assistant') for (const block of message.message.content) if (block.type === 'text') texts.push(block.text)
    }
  })().catch(() => {})
  const say = (text: string) => {
    const message: SDKUserMessage = { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null }
    const next = waiting.shift()
    if (next) next(message)
    else ready.push(message)
  }
  return { state, asked, texts, say, stop: async () => { isClosed = true; waiting.forEach(next => next(null)); run.close(); await Promise.race([done, wait(3000)]) } }
}
