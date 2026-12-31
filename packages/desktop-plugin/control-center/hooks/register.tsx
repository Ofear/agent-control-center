import type { Register } from 'claude-code'
import { isReadOnlyCommand, judgePath, pathInRoot, type ScopePolicy } from './scope-match'
import { drawTab, followChats, markClosed, startOnce, startProgram, tabId, type Program } from './tab'

type Config = { url: string; token: string; roots: string[] }
type Result = { id: string; ok: boolean; error: string }
type Waiting = { answer: (reply: any) => void; answeredHere: boolean }

const tickMs = 1000
const tabTickMs = 2000
/** Saved when the user typed "stop": new chats then open no tab, until the user types /control-center again. */
const offKey = 'is-off'
/** The chats where the user closed the tab, the newest last. */
const closedKey = 'closed-chats'
const maxClosed = 200
const slowTicks = 10
const maxQueue = 500
const maxPerCall = 50

let home = ''
let config: Config | null = null
let sessionId = ''
let desktopId: string | undefined
let cwd = ''
let entrypoint: string | undefined
let bootId = 0
let seq = 0
let isAllowed = false
let isConnected = false
let isSending = false
let ticksToSkip = 0
let lastTurnId: string | null = null
let policy: ScopePolicy | null = null
let lastAsk = ''
let nextStep: { ask: unknown; actions: unknown } | undefined
let planPath = ''
let queue: unknown[] = []
let results: Result[] = []
let isTabOpen = false
let hasOpenedTab = false
let isTabNew = true
const received = new Set<string>()
const waiting = new Map<string, Waiting>()

const isFolderAllowed = () => config !== null && (!config.roots.length || config.roots.some(root => pathInRoot(root, cwd) !== null))

async function readConfig($: any) {
  try {
    config = JSON.parse(await $.fs.read(`${home}/bridge.json`))
  } catch {
    config = null
  }
  isAllowed = isFolderAllowed()
  if (!isAllowed) policy = null
  else if (!isConnected) policy = (await readSavedRule($)) ?? policy
}

/** The dashboard keeps the scope rules in a file, so a rule also works while the dashboard is closed. */
async function readSavedRule($: any): Promise<ScopePolicy | null> {
  try {
    return JSON.parse(await $.fs.read(`${home}/rules.json`))[sessionId] ?? null
  } catch {
    return null
  }
}

/** Claude goes on under a new id after /clear or a resume in the same window. */
async function followSession($: any) {
  const id = await $.session.id()
  if (id === sessionId) return
  const now = await $.clock.now()
  if (id === sessionId) return
  const replaces = sessionId || undefined
  if (replaces) remember('session.ended', { reason: 'replaced' }, now)
  sessionId = id
  bootId = now
  lastTurnId = null
  received.clear()
  remember('session.started', { cwd, entrypoint, desktopId, replaces }, now)
  if (isAllowed && !isConnected) policy = (await readSavedRule($)) ?? policy
}

function remember(kind: string, payload: unknown, at: number) {
  if (!isAllowed) return
  seq += 1
  queue.push({ eventId: `${sessionId}:${bootId}:${seq}`, source: 'claude-mod', sessionId, kind, seq, occurredAt: at, payload })
  if (queue.length > maxQueue) queue = queue.slice(-maxQueue)
}

async function report($: any, kind: string, payload: unknown) {
  if (!isAllowed) return
  remember(kind, payload, await $.clock.now())
  await sync($)
}

/** The dashboard is closed: keep the events in a file, so they are not lost. */
async function spool($: any) {
  if (queue.length === 0) return
  try {
    await $.fs.write(`${home}/spool/${sessionId}-${bootId}.json`, JSON.stringify(queue))
  } catch (error) {
    $.ui.log(`Agent Control Center: could not save events: ${String(error)}`, { to: 'debug' })
  }
}

async function runAction($: any, action: any) {
  const { id, payload } = action
  if (received.has(id)) return
  received.add(id)
  let error = ''
  if (payload.type === 'message') {
    if (payload.expectedTurnId !== null && lastTurnId !== null && payload.expectedTurnId !== lastTurnId) error = 'stale: the session already moved on'
    else {
      const sent = $.prompt.submit({ text: payload.text, asUser: true }).then((result: any) => result.drop ?? '', String)
      error = await Promise.race([sent, $.clock.sleep(1000).then(() => '')])
      void sent.then((late: string) => { if (late && !error) results.push({ id, ok: false, error: late }) })
    }
  } else {
    const open = waiting.get(payload.requestId)
    if (!open) error = 'stale: this question is not open any more'
    else {
      open.answeredHere = true
      open.answer(payload)
    }
  }
  results.push({ id, ok: error === '', error })
  await sync($)
}

/** One round trip: sends events and results, gets the scope rule and new answers. */
async function sync($: any) {
  if (isSending || !config || !isAllowed) return
  isSending = true
  const sentEvents = queue.slice(0, maxPerCall)
  const sentResults = results
  queue = queue.slice(maxPerCall)
  results = []
  try {
    const response = await $.http.fetch(`${config.url}/bridge/sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${config.token}` },
      body: JSON.stringify({ sessionId, bootId, desktopId, cwd, turnId: lastTurnId, events: sentEvents, results: sentResults, received: [...received], open: [...waiting.keys()] }),
      timeoutMs: 4000,
    })
    if (!response.ok) throw new Error(`status ${response.status}`)
    const reply = JSON.parse(response.text)
    policy = reply.policy ?? null
    isConnected = true
    for (const action of reply.actions ?? []) void runAction($, action).catch(error => results.push({ id: action.id, ok: false, error: String(error) }))
  } catch {
    queue = [...sentEvents, ...queue].slice(-maxQueue)
    results = [...sentResults, ...results]
    if (isConnected) policy = (await readSavedRule($)) ?? policy
    isConnected = false
    await spool($)
  } finally {
    isSending = false
  }
  if (isConnected && (queue.length > 0 || results.length > 0)) await sync($)
}

async function tick($: any) {
  if (ticksToSkip > 0) { ticksToSkip -= 1; return }
  await followSession($)
  if (!isAllowed || !isConnected) await readConfig($)
  await sync($)
  if (!isAllowed || !isConnected) ticksToSkip = slowTicks
}

/** Shows Claude's own dialog and also waits for the dashboard. The first answer wins. */
async function askBoth($: any, e: any, next: any, toResult: (reply: any) => any) {
  const id = e.tool_use_id
  let answer: (reply: any) => void = () => {}
  const fromDashboard = new Promise(resolve => { answer = reply => resolve(toResult(reply)) })
  const entry: Waiting = { answer, answeredHere: false }
  waiting.set(id, entry)
  let outcome: any
  try {
    outcome = await Promise.race([next(e), fromDashboard])
    return outcome
  } finally {
    waiting.delete(id)
    void report($, 'question.closed', { requestId: id, by: entry.answeredHere ? 'dashboard' : 'claude', answers: outcome?.result?.answers })
  }
}

/** Uses the exact words of Claude's own question, because the dashboard hides secrets in its copy. */
function toAnswers(questions: any[], values: { options: number[] | null; text: string }[]) {
  return Object.fromEntries(questions.map((question, index) => {
    const value = values[index]!
    return [question.question, value.options ? value.options.map(option => question.options[option].label).join(', ') : value.text]
  }))
}

async function realPath($: any, path: string): Promise<string> {
  const parts = path.replace(/\\/g, '/').split('/')
  const missing: string[] = []
  while (parts.length > 1) {
    const stat = await $.fs.stat(parts.join('/'), { resolve: true }).catch(() => null)
    if (stat?.realPath) return [stat.realPath, ...missing].join('/')
    missing.unshift(parts.pop()!)
  }
  return path
}

/** In plan mode Claude writes its plan to a file of its own, outside the project. */
const isPlanFile = (path: string) => /[\\/]plans[\\/][^\\/]+\.md$/.test(path) && pathInRoot(cwd, path) === null && (policy === null || pathInRoot(policy.root, path) === null)

async function readPlan($: any, given: unknown): Promise<string> {
  if (typeof given === 'string' && given) return given
  return planPath ? $.fs.read(planPath).catch(() => '') : ''
}

async function changeFile($: any, e: any, next: any) {
  const path = e.file_path ?? e.notebook_path
  if (isPlanFile(path)) {
    planPath = path
    return next(e)
  }
  const rule = policy
  if (rule && rule.mode !== 'off') {
    const verdicts = [judgePath(rule, path), judgePath(rule, await realPath($, path))]
    if (verdicts.some(verdict => verdict === 'excluded' || verdict === 'not_included')) {
      const details = { path, tool: e.tool, revision: rule.revision }
      if (rule.mode === 'enforce') {
        void report($, 'scope.blocked', details)
        return { deny: `Agent Control Center: ${path} is outside the scope that the user approved. Do not change it in another way. Use what exists inside the scope, or stop and explain why this change is needed.` }
      }
      void report($, 'scope.warned', details)
    }
  }
  const outcome = await next(e)
  if (outcome.deny === undefined && !outcome.isError) void report($, 'file.changed', { path, tool: e.tool })
  return outcome
}

async function checkCommand($: any, e: any, next: any) {
  const verdict = await next(e)
  if (policy?.mode !== 'enforce' || verdict.decision !== 'allow' || e.isReadOnly || isReadOnlyCommand(e.input.command ?? '')) return verdict
  return { decision: 'ask', reason: 'Agent Control Center: this session has an approved scope, and this command can change files that the scope rule cannot see.' }
}

/** The plugin from GitHub holds the whole program. The mod that the page installs does not. */
async function findProgram($: any): Promise<string | null> {
  const { CLAUDE_PLUGIN_ROOT: root } = await $.process.hookEnv()
  const file = `${root}/app/service.mjs`
  return (await $.fs.stat(file).catch(() => null)) ? file : null
}

async function runProgram($: any, file: string, options: string[]): Promise<{ ok: boolean; text: string }> {
  const missing = 'Agent Control Center needs Node.js 22.13 or newer. Install it from https://nodejs.org, start Claude again, and type /control-center.'
  const node = await $.process.run(['node', '--version']).catch(() => null)
  const [major = 0, minor = 0] = (node?.stdout ?? '').trim().replace('v', '').split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 13)) return { ok: false, text: missing }
  try {
    const { exitCode, stdout, stderr } = await $.process.run(['node', file, ...options], { timeoutMs: 40_000 })
    return { ok: exitCode === 0, text: (exitCode === 0 ? stdout : stderr).trim() }
  } catch (error) {
    return { ok: false, text: `Agent Control Center did not start: ${String(error)}` }
  }
}

const isProgramThere = async ($: any): Promise<boolean> => config !== null && (await $.http.fetch(`${config.url}/health`, { timeoutMs: 4000 }).then((response: any) => response.ok, () => false))

/** What the tab needs from this file. An empty text means that it worked. */
function programFor($: any): Program {
  const run = async (options: string[]) => {
    const file = await findProgram($)
    if (!file) return (await isProgramThere($)) ? '' : 'Start the Agent Control Center program on this computer first.'
    const { ok, text } = await runProgram($, file, options)
    await readConfig($)
    ticksToSkip = 0
    return ok ? '' : text
  }
  const start = async () => {
    await $.store.set(offKey, false).catch(() => {})
    return run(['--background', '--no-open'])
  }
  const openPage = async () => ((await findProgram($)) ? run(['--background']) : `Open this address in your browser: ${config?.url}`)
  return { config, sessionId, start, openPage }
}

async function openTab($: any): Promise<boolean> {
  hasOpenedTab = true
  const opened = await $.ui.open({ id: tabId, title: 'Control Center' }).catch(() => ({ isPlaced: false }))
  return opened.isPlaced
}

const isOff = async ($: any): Promise<boolean> => (await $.store.get(offKey).catch(() => false)) === true
const readClosedChats = async ($: any): Promise<string[]> => (await $.store.get(closedKey).catch(() => null)) ?? []

async function rememberClosed($: any, isClosed: boolean) {
  const others = (await readClosedChats($)).filter(id => id !== sessionId)
  await $.store.set(closedKey, isClosed ? [...others, sessionId].slice(-maxClosed) : others).catch(() => {})
}

/** The tab opens by itself one time in each chat of Claude Desktop. After the user closes it, it stays closed in that chat. */
async function openTabInDesktop($: any) {
  if (entrypoint !== 'claude-desktop' || hasOpenedTab || (await isOff($)) || (await readClosedChats($)).includes(sessionId)) return
  await openTab($)
}

const isEnforcing = () => policy?.mode === 'enforce'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const base = (await $.env.get('ACC_HOME')) ?? `${(await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))}/.agent-control-center`
    home = base.replace(/\\/g, '/')
    desktopId = await $.env.get('CLAUDE_CODE_HOST_SESSION_ID')
    cwd = e.cwd
    entrypoint = await $.env.get('CLAUDE_CODE_ENTRYPOINT')
    await readConfig($)
    await followSession($)
    $.clock.every(tickMs, () => tick($))
    await $.command.register({ name: 'control-center', description: 'Show all your Claude chats. "stop" closes the program.' })
    $.clock.every(tabTickMs, () => { if (isTabOpen) return followChats($, programFor($)) })
    void openTabInDesktop($)
    void sync($)
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    await report($, 'session.ended', { reason: e.reason })
    if (e.reason === 'resume') policy = null
    return next(e)
  })

  on('session.state', async ($, e, next) => {
    const detail = e.waitingFor === 'permission prompt' ? lastAsk : undefined
    void report($, 'session.state', { status: e.status, waitingFor: e.waitingFor, detail })
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      await followSession($)
      lastTurnId = e.turnId
      nextStep = undefined
      void report($, 'turn.started', { turnId: e.turnId, text: e.text.slice(0, 20_000) })
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      lastTurnId = e.turnId
      void report($, 'turn.completed', { turnId: e.turnId, answer: e.answer.slice(0, 20_000), reason: e.reason, durationMs: e.durationMs, nextStep })
    }
    return next(e)
  })

  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    if (!isAllowed) return next(e)
    void report($, 'question.asked', { requestId: e.tool_use_id, questions: e.questions })
    return askBoth($, e, next, reply => ({ result: { questions: e.questions, answers: toAnswers(e.questions, reply.values) } }))
  })

  // Claude Desktop shows these answers in its "next step" box. The cards show the same ones.
  on('tool.call', { tool: 'mcp__ccd_turn__wrap_up' }, async ($, e: any, next) => {
    nextStep = { ask: e.ask, actions: e.actions }
    return next(e)
  })

  on('tool.call', { tool: 'ExitPlanMode' }, async ($, e: any, next) => {
    if (!isAllowed) return next(e)
    void report($, 'plan.proposed', { requestId: e.tool_use_id, plan: (await readPlan($, e.plan)).slice(0, 20_000) })
    return askBoth($, e, next, reply => ({ deny: `The user read the plan and wants changes before the work starts: ${reply.text}` }))
  })

  on('tool.call', { tool: 'Edit' }, ($, e, next) => changeFile($, e, next)).catch(($, e, next) => (next.called || !isEnforcing() ? next(e) : { deny: 'Agent Control Center: the scope check failed.' }))
  on('tool.call', { tool: 'Write' }, ($, e, next) => changeFile($, e, next)).catch(($, e, next) => (next.called || !isEnforcing() ? next(e) : { deny: 'Agent Control Center: the scope check failed.' }))
  on('tool.call', { tool: 'NotebookEdit' }, ($, e, next) => changeFile($, e, next)).catch(($, e, next) => (next.called || !isEnforcing() ? next(e) : { deny: 'Agent Control Center: the scope check failed.' }))

  on('tool.check', async ($, e, next) => {
    const verdict = await next(e)
    if (verdict.decision === 'ask') {
      const input = (e.input ?? {}) as Record<string, unknown>
      lastAsk = `${e.tool}: ${String(input.command ?? input.file_path ?? input.url ?? '').slice(0, 2000)}`
    }
    return verdict
  })
  on('tool.check', { tool: 'Bash' }, ($, e, next) => checkCommand($, e, next)).catch(($, e, next) => (isEnforcing() ? { decision: 'ask' } : next(e)))
  on('tool.check', { tool: 'PowerShell' }, ($, e, next) => checkCommand($, e, next)).catch(($, e, next) => (isEnforcing() ? { decision: 'ask' } : next(e)))

  on('command.run', { command: 'control-center' }, async ($, e) => {
    const isStop = e.args.trim() === 'stop'
    await $.store.set(offKey, isStop).catch(() => {})
    const program = await findProgram($)
    if (isStop) {
      const text = program ? (await runProgram($, program, ['--stop'])).text : 'Close the window of the program to stop it.'
      if (program) markClosed()
      await $.ui.close({ id: tabId }).catch(() => {})
      return { text, isTextDisplayOnly: true as const }
    }
    await rememberClosed($, false)
    await readConfig($)
    const isTabWanted = entrypoint === 'claude-desktop' || !program
    if (isTabWanted && (await openTab($))) {
      void startProgram($, () => programFor($))
      return { text: 'The Control Center tab is open.', isTextDisplayOnly: true as const }
    }
    if (program) {
      const { text } = await runProgram($, program, ['--background'])
      await readConfig($)
      ticksToSkip = 0
      return { text, isTextDisplayOnly: true as const }
    }
    if (!config) return { text: 'Agent Control Center is not set up on this computer.' }
    return { text: isAllowed ? `Dashboard: ${config.url}` : `This folder is not on your list. Add it in the dashboard: ${config.url}` }
  })

  on('ui.close', { id: tabId }, async ($, e, next) => {
    const closed = await next(e)
    isTabOpen = false
    if (e.origin.kind === 'person') await rememberClosed($, true)
    return closed
  })

  on('ui.render', { component: 'Pane', requestId: tabId }, async ($, e) => {
    isTabOpen = true
    if (isTabNew && (await isOff($))) markClosed()
    else void startOnce($, () => programFor($))
    isTabNew = false
    return drawTab($, e, () => programFor($))
  })
}
