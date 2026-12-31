import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { homedir, hostname, platform } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEvent, type Health } from '@acc/core'
import { ClaudeAdapter, ExampleAdapter, exampleComponents, exampleEdges, findClaude, type SessionSnapshot } from '@acc/adapters'
import { ActionRouter } from './actions'
import { askClaude, HourlyLimit } from './ai'
import { Auth } from './auth'
import { newLoginLink, readHealth, startInBackground, stopRunning, type Place } from './background'
import { BridgeInstaller } from './bridge-install'
import { Briefings } from './briefings'
import { Database } from './database'
import { Engine } from './engine'
import { findPlace, isHomeOrAbove, readPullRequest, readWorkState } from './git'
import { createApp, syncBridge, type AppParts, type SyncBody } from './http'
import { PhoneNews } from './phone-news'
import { Summaries } from './summaries'
import { PhoneAccess } from './tailscale'

declare const ACC_VERSION: string
const here = dirname(fileURLToPath(import.meta.url))
const isExample = process.argv.includes('--fixtures')
const noBrowser = process.argv.includes('--no-open')
const port = Number(process.env.ACC_PORT ?? (isExample ? 4871 : 4870))
const dataDir = join(process.env.ACC_HOME ?? join(homedir(), '.agent-control-center'), isExample ? 'example' : '')
const address = `http://127.0.0.1:${port}`
const place: Place = { address, dataDir, serviceFile: fileURLToPath(import.meta.url), version: ACC_VERSION }
/** Inside the plugin there is no copy of the mod to install: Claude already loaded it. */
const modSource = join(here, 'claude-plugin')

function openBrowser(url: string) {
  if (noBrowser) return
  const [command, args] = platform() === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : platform() === 'darwin' ? ['open', [url]] : ['xdg-open', [url]]
  spawn(command as string, args as string[], { stdio: 'ignore', detached: true, windowsHide: true }).on('error', () => {}).unref()
}

/** A second start only opens the browser for the program that already runs. */
async function openRunning(): Promise<boolean> {
  if (!(await readHealth(address))) return false
  const link = await newLoginLink(place)
  console.log('The dashboard already runs. Your login link (it works one time):')
  console.log(link)
  openBrowser(link)
  return true
}

/** The plugin command /control-center calls this. Its text goes to the user. */
async function openFromPlugin() {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  await startInBackground(place)
  openBrowser(await newLoginLink(place))
  console.log(`The page is open in your browser: ${address}`)
  console.log(`For another browser, use this link one time: ${await newLoginLink(place)}`)
}

async function stopFromPlugin() {
  if (!(await readHealth(address))) return console.log('The page does not run.')
  console.log((await stopRunning(place)) ? 'The page is closed. Claude goes on.' : 'This copy cannot be closed from here. Close its window.')
}

/** Repeats a job, but never starts it again while it still runs. */
function repeat(ms: number, job: () => unknown) {
  let isRunning = false
  setInterval(async () => {
    if (isRunning) return
    isRunning = true
    try { await job() } catch (error) { console.error(error) } finally { isRunning = false }
  }, ms)
}

async function main() {
  mkdirSync(join(dataDir, 'spool'), { recursive: true, mode: 0o700 })
  const auth = new Auth(join(dataDir, 'keys.json'))
  if (await openRunning()) return
  if (isExample) for (const name of ['data.db', 'data.db-wal', 'data.db-shm']) rmSync(join(dataDir, name), { force: true })

  const db = new Database(join(dataDir, 'data.db'))
  const example = isExample ? new ExampleAdapter() : null
  const engine = new Engine(db, example ?? new ClaudeAdapter(hostname()), isExample ? 'example' : hostname(), example ? async cwd => ({ root: cwd, project: cwd, isGit: false }) : undefined)
  const router = new ActionRouter(engine)
  const askModel = example ? example.askModel : askClaude(findClaude)
  const limit = new HourlyLimit()
  const summaries = new Summaries(engine, askModel, limit)
  const briefings = new Briefings(engine, askModel, limit)
  const installer = new BridgeInstaller(dataDir, modSource)
  if (!isExample) engine.isModInstalled = () => installer.state().installed
  const phoneNews = new PhoneNews(engine, auth)
  let snapshots: SessionSnapshot[] = []
  const written = new Map<string, string>()
  const health = (): Health[] => [...engine.adapter.health(), bridgeHealth(), ...summaries.health(), ...briefings.health()]
  const status = () => ({ lastSync: engine.lastSync, health: health() })

  function bridgeHealth(): Health {
    const live = [...engine.sessions.values()].filter(session => session.connection === 'live')
    const connected = live.filter(session => engine.isBridgeLive(session)).length
    const isInstalled = isExample || installer.state().installed
    return { id: 'bridge', label: 'Claude mod', ok: isInstalled, detail: isInstalled ? `${connected} of ${live.length} live sessions are connected` : 'Not installed. All sessions are read-only.' }
  }

  let running: Promise<void> | null = null
  /** Two looks never run at the same time. A second call joins the look that runs. */
  const refresh = () => (running ??= lookAgain().finally(() => { running = null }))
  /** After a change by the user, the look that runs is too old, so a new one follows. A long first look must not hold up the page. */
  const refreshAfterChange = () => Promise.race([Promise.resolve(running).catch(() => {}).then(refresh), new Promise<void>(resolve => setTimeout(resolve, 3000))])
  async function lookAgain() {
    writeConfig()
    snapshots = await engine.adapter.discover()
    await engine.look(snapshots, () => engine.send({ type: 'status', value: { ...status(), folders: engine.folders } }))
  }
  /** The mod can read these files at any time, so it must never see half of one. */
  function writeWhole(name: string, value: unknown) {
    const text = JSON.stringify(value)
    if (written.get(name) === text) return
    try {
      writeFileSync(join(dataDir, `${name}.new`), text, { mode: 0o600 })
      renameSync(join(dataDir, `${name}.new`), join(dataDir, name))
      written.set(name, text)
    } catch (error) {
      console.error(`${name} could not be saved now. The next try is in 5 seconds. ${String(error)}`)
    }
  }
  function writeConfig() {
    if (isExample) return
    writeRules()
    writeWhole('bridge.json', { url: address, token: auth.bridgeToken, roots: engine.settings.approvedRoots })
  }

  /** The mod reads this file when the dashboard is closed. */
  function writeRules() {
    const rules = [...engine.scopes.values()].filter(scope => scope.mode !== 'off').map(scope => [engine.sessions.get(scope.sessionId)?.nativeId, engine.policyOf(engine.sessions.get(scope.sessionId)!)])
    writeWhole('rules.json', Object.fromEntries(rules))
  }
  if (!isExample) engine.on('scope', writeConfig)

  const stop = () => { db.close(); process.exit(0) }
  const parts: AppParts = { engine, router, auth, installer, phoneAccess: new PhoneAccess(port), phoneNews, briefings, webDir: join(here, 'web'), mode: isExample ? 'fixtures' : 'real', version: ACC_VERSION, status, refresh: refreshAfterChange, port: () => port, stop }
  const server = createApp(parts)
  server.on('error', error => { console.error(`The dashboard cannot start: ${error.message}`); process.exit(1) })
  await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve))

  if (example) startExample(example, parts)
  else {
    if (installer.state().installed && !installer.isPlugin) updateMod(installer)
    await readSpool(engine, join(dataDir, 'spool'))
  }
  const forgetOld = () => { const time = Date.now() - engine.settings.retentionDays * 86_400_000; engine.forgetOld(time); router.forgetActions(time) }
  const firstLook = refresh()
  if (example) await firstLook
  else {
    // With thousands of chats this can take some time. Answers and messages must work before it ends.
    firstLook.then(() => { forgetOld(); return makeMaps(engine) }).catch(console.error)
    repeat(5000, refresh)
    repeat(10_000, () => readFolders(engine))
    repeat(10_000, () => readSpool(engine, join(dataDir, 'spool')))
    repeat(180_000, () => readPullRequests(engine))
  }
  repeat(1000, () => { router.checkTimeouts(); engine.refreshConnections() })
  repeat(30_000, () => engine.checkSilence())
  repeat(2000, () => phoneNews.check())
  repeat(3000, () => { if (engine.lastSync) briefings.prepare() })
  if (example) forgetOld()
  repeat(3_600_000, forgetOld)

  const link = `${address}/?code=${auth.newCode()}`
  console.log(`Agent Control Center ${ACC_VERSION}${isExample ? ' (EXAMPLE DATA)' : ''}`)
  console.log(`Login link (it works one time): ${link}`)
  console.log('Keep this window open. Close it to stop the dashboard.')
  openBrowser(link)
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, stop)
}

function updateMod(installer: BridgeInstaller) {
  try { installer.copyFiles() } catch (error) { console.error(`The Claude mod could not be updated: ${String(error)}`) }
}

/** Events that the mod saved while the dashboard was closed. */
async function readSpool(engine: Engine, folder: string) {
  for (const name of readdirSync(folder).filter(file => file.endsWith('.json'))) {
    const path = join(folder, name)
    try {
      const events = (JSON.parse(readFileSync(path, 'utf8')) as unknown[]).map(parseEvent).filter(event => event !== null)
      for (const event of events) if (event.kind === 'session.started') await engine.ensureSession({ nativeId: event.sessionId, cwd: event.payload.cwd })
      engine.ingest(events)
      rmSync(path)
    } catch (error) {
      if (Date.now() - Number(/-(\d+)\.json$/.exec(name)?.[1] ?? 0) > 86_400_000) rmSync(path, { force: true })
      else if (!(error instanceof SyntaxError)) console.error(error)
    }
  }
}

/** A very big folder takes long to read, so it gets a longer break. */
const nextGitRead = new Map<string, number>()

async function readFolders(engine: Engine) {
  const roots = new Set([...engine.sessions.values()].filter(session => session.connection === 'live' && existsSync(session.root)).map(session => session.root))
  for (const root of roots) {
    const start = Date.now()
    if ((nextGitRead.get(root) ?? 0) > start) continue
    const state = await readWorkState(root)
    nextGitRead.set(root, Date.now() + (Date.now() - start) * 20)
    if (state) engine.takeWorkState(root, state)
  }
  await makeMaps(engine)
}

let isMapping = false
/** Makes the missing maps of projects that are in use. A map of the whole home folder says nothing, so it is made only by hand. */
async function makeMaps(engine: Engine) {
  if (isMapping) return
  isMapping = true
  const inUse = new Set([...engine.sessions.values()].filter(session => session.connection === 'live').map(session => session.projectId))
  const missing = [...engine.projects.values()].filter(project => !project.mappedAt && inUse.has(project.id) && existsSync(project.root) && !isHomeOrAbove(project.root))
  for (const project of missing) await engine.buildMap(project.id).catch(console.error)
  isMapping = false
}

async function readPullRequests(engine: Engine) {
  if (!engine.settings.githubLinks) return
  const live = [...engine.sessions.values()].filter(session => session.connection === 'live' && !['', 'main', 'master'].includes(session.branch))
  for (const root of new Set(live.map(session => session.root))) {
    const pr = await readPullRequest(root)
    if (!pr) continue
    for (const session of live.filter(item => item.root === root)) engine.takePullRequest(session.id, pr)
  }
}

function startExample(example: ExampleAdapter, parts: AppParts) {
  const { engine, router } = parts
  engine.saveSettings({ approvedRoots: ['/example'] })
  for (const component of exampleComponents) { engine.ensureProject(component.projectId); engine.saveComponent(component) }
  for (const project of [...engine.projects.values()]) { engine.projects.set(project.id, { ...project, mappedAt: Date.now() }); engine.saveEdges(project.id, exampleEdges.filter(edge => edge.from.startsWith(project.id + '#'))) }
  const sync = (call: object) => syncBridge({ engine, router }, call as SyncBody) ?? { actions: [] }
  setTimeout(() => {
    const first = engine.sessions.get(engine.idOf('example-0000'))
    if (first) engine.setScope(first.id, { included: ['/example/clinic-app#frontend', '/example/clinic-app#tests'], excluded: ['backend', 'database', 'rag', 'voice'].map(id => `/example/clinic-app#${id}`), includedPaths: [], excludedPaths: [], exemptions: [], mode: 'enforce', note: 'Visual change only' })
    for (const call of example.firstCalls(Date.now())) sync(call)
    repeat(1000, () => example.tick(call => sync(call) as never))
  }, 1500)
}

/** Shows what works on this computer. It changes nothing. */
async function check() {
  const tell = (ok: boolean, name: string, detail: string) => console.log(`${ok ? 'OK     ' : 'MISSING'}  ${name}: ${detail}`)
  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number)
  tell(major > 22 || (major === 22 && minor >= 13), 'Node', `${process.versions.node} (22.13 or newer is needed)`)
  const adapter = new ClaudeAdapter(hostname())
  const sessions = await adapter.discover()
  for (const item of adapter.health()) tell(item.ok, item.label, item.detail)
  tell(sessions.length > 0, 'Sessions', `${sessions.length} found, ${sessions.filter(session => session.live).length} live`)
  const place = await findPlace(here)
  tell(place.isGit || (await hasProgram('git')), 'Git', 'used to find changed files')
  const installer = new BridgeInstaller(dataDir, modSource)
  tell(installer.isPlugin || existsSync(modSource), 'Claude mod files', installer.isPlugin ? 'part of the plugin' : modSource)
  tell(installer.state().installed, 'Claude mod installed', installer.settingsPath)
}

const hasProgram = (name: string) => new Promise<boolean>(resolve => { spawn(name, ['--version'], { stdio: 'ignore', windowsHide: true }).on('error', () => resolve(false)).on('close', code => resolve(code === 0)) })

const job = process.argv.includes('--check') ? check : process.argv.includes('--background') ? openFromPlugin : process.argv.includes('--stop') ? stopFromPlugin : main
void job().catch(error => { console.error(`The dashboard cannot start: ${(error as Error).message}`); process.exit(1) })
