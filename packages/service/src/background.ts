import { spawn } from 'node:child_process'
import { existsSync, openSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { desktopFolderOf } from '@acc/adapters'

export type Place = { address: string; dataDir: string; serviceFile: string; version: string }
type Health = { app?: string; version?: string }

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

export async function readHealth(address: string): Promise<Health | null> {
  const health = await fetch(`${address}/health`).then(response => response.json() as Promise<Health>).catch(() => null)
  return health?.app === 'agent-control-center' ? health : null
}

function askRunning(place: Place, path: string) {
  const file = join(place.dataDir, 'keys.json')
  const key = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).local : ''
  return fetch(place.address + path, { headers: { authorization: `Bearer ${key}` } })
}

export async function newLoginLink(place: Place): Promise<string> {
  const { code } = await askRunning(place, '/local/code').then(response => response.json() as Promise<{ code?: string }>)
  if (!code) throw new Error(`Another copy with other data already uses ${place.address}. Close it, or set ACC_PORT to another number.`)
  return `${place.address}/?code=${code}`
}

/** True when the program stopped. Versions before 0.3.0 cannot be stopped this way. */
export async function stopRunning(place: Place): Promise<boolean> {
  const response = await askRunning(place, '/local/stop')
  if (!response.ok) return false
  for (let tries = 0; tries < 50; tries += 1) {
    if (!(await readHealth(place.address))) return true
    await wait(100)
  }
  return false
}

export function isOlder(version: string, than: string): boolean {
  const [a, b] = [version, than].map(text => text.split('.').map(Number))
  const index = a!.findIndex((part, at) => part !== b![at])
  return index >= 0 && a![index]! < b![index]!
}

/** A Claude session gives its own values to each program it starts. The page lives longer than that session, so it must not use them. */
export function withoutSessionValues(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const isFromDesktop = Boolean(env.CLAUDE_CODE_HOST_SESSION_ID)
  const isOfSession = (name: string) => (name.startsWith('CLAUDE') && name !== 'CLAUDE_CONFIG_DIR') || (isFromDesktop && name.startsWith('ANTHROPIC_'))
  const desktopData = env.ACC_DESKTOP_DATA ?? desktopFolderOf(env.CLAUDE_CODE_EXECPATH ?? '')
  return { ...Object.fromEntries(Object.entries(env).filter(([name]) => !isOfSession(name))), ...(desktopData && { ACC_DESKTOP_DATA: desktopData }) }
}

/** After an update, Claude can delete the folder of the old version while its page still runs. */
const hasPage = (address: string) => fetch(address).then(response => response.ok, () => false)

/** Starts the program without a window. A copy that is older or lost its files is replaced. */
export async function startInBackground(place: Place): Promise<void> {
  const running = await readHealth(place.address)
  if (running && !isOlder(running.version ?? '0.0.0', place.version) && (await hasPage(place.address))) return
  if (running && !(await stopRunning(place))) return console.log(`Version ${running.version} still runs. Close its window to use version ${place.version}.`)

  const logFile = join(place.dataDir, 'service.log')
  const log = openSync(logFile, 'w', 0o600)
  const child = spawn(process.execPath, [place.serviceFile, '--no-open'], { cwd: homedir(), env: withoutSessionValues(process.env), detached: true, windowsHide: true, stdio: ['ignore', log, log] })
  let hasEnded = false
  child.on('error', () => { hasEnded = true }).on('exit', () => { hasEnded = true })
  child.unref()
  // When two chats start it at the same time, one copy ends and the other one answers a moment later.
  let triesLeft = 200
  while (triesLeft > 0) {
    if (await readHealth(place.address)) return
    await wait(100)
    triesLeft = hasEnded ? Math.min(triesLeft, 50) - 1 : triesLeft - 1
  }
  throw new Error(`The page did not start. ${readFileSync(logFile, 'utf8').trim().slice(-500)}`)
}
