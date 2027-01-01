import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import { oneLine, ownWords, readNextStep, shorten, type AgentEvent, type Capabilities, type ChatFacts, type ChatPullRequest, type Health, type NextStep } from '@acc/core'
import { desktopFolderOf, DesktopList, findDesktopEngine, isSpareFolder, programPathsOf, type DesktopSession } from './desktop'
import { FactsReader } from './facts'
import { listChats, readMessages, type Message, type SavedChat } from './transcripts'
import type { AgentAdapter, OpenResult, SessionSnapshot, TranscriptLine } from './types'

const run = promisify(execFile)
type LiveRow = { pid?: number; sessionId?: string; cwd: string; name?: string; status?: 'busy' | 'waiting' | 'idle'; waitingFor?: string; startedAt: number }
type Block = { type: string; text?: string; id?: string; name?: string; input?: any; tool_use_id?: string; is_error?: boolean }

const desktopIdPattern = /^local_[0-9a-f-]{36}$/
/** Without the list of Claude Desktop nothing tells which chats are archived, so only new ones are listed. */
const recentDays = 7
const uuidPattern = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

/** The `claude` program can be outside of PATH when the dashboard starts from a shortcut. Without it, the copy inside Claude Desktop does the same work. */
export function findClaude(): string {
  const name = platform() === 'win32' ? 'claude.exe' : 'claude'
  const known = [join(homedir(), '.local', 'bin', name), ...(process.env.PATH ?? '').split(delimiter).filter(Boolean).map(folder => join(folder, name))]
  if (platform() === 'win32') known.push(join(process.env.APPDATA ?? '', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', name))
  return process.env.ACC_CLAUDE ?? known.find(existsSync) ?? findDesktopEngine(name) ?? 'claude'
}

const blocksOf = (message: Message): Block[] => {
  const content = (message.message as { content?: string | Block[] })?.content
  return typeof content === 'string' ? [{ type: 'text', text: content }] : (content ?? [])
}
const textOf = (message: Message) => blocksOf(message).filter(block => block.type === 'text').map(block => block.text ?? '').join('\n').trim()
const timeOf = (message: Message) => (message.timestamp ? Date.parse(message.timestamp) : 0)

export class ClaudeAdapter implements AgentAdapter {
  readonly provider = 'claude' as const
  private lastLive: LiveRow[] = []
  private history: SessionSnapshot[] = []
  private historyAt = 0
  private commandError = 'Not checked yet'
  private historyError = 'Not checked yet'
  private desktopCount = 0
  private readonly askedPids = new Set<number>()
  private triesLeft = 3
  private inDesktop = new Map<string, DesktopSession>()
  private readonly factsReader = new FactsReader()

  constructor(private readonly hostId: string, private readonly command = findClaude, private readonly desktop = new DesktopList()) {}

  health(): Health[] {
    return [
      { id: 'claude-command', label: 'Live session list', ok: !this.commandError, detail: this.commandError || 'claude agents --json works' },
      { id: 'claude-history', label: 'Old sessions', ok: !this.historyError, detail: this.historyError || 'The chat files on this computer are read' },
      { id: 'claude-desktop', label: 'Claude Desktop list', ok: this.desktopCount > 0, detail: this.desktopCount ? `${this.desktopCount} sessions, with the same names as in Claude Desktop` : `${this.desktop.base ? `No chats in ${this.desktop.base}` : 'Not found'}. Archived chats cannot be told apart, so only the last ${recentDays} days are listed.` },
    ]
  }

  capabilities(session: { nativeId: string; desktopId: string | null; isBridgeLive: boolean; isRunning?: boolean; hasMod?: boolean }): Capabilities {
    const canOpen = session.desktopId !== null || !this.commandError
    // After a step back, a Desktop chat goes on under a new id. Opening it starts only the new one.
    const isCurrent = this.inDesktop.get(session.nativeId)?.isCurrent ?? true
    const wake = !session.isBridgeLive && !session.isRunning && session.hasMod !== false && isCurrent && desktopIdPattern.test(session.desktopId ?? '')
    if (wake) return { read: true, live: false, open: true, reply: false, wake, guard: false, why: 'This chat sleeps. Your answer opens it in Claude Desktop, and then it goes on.' }
    return session.isBridgeLive
      ? { read: true, live: true, open: canOpen, reply: true, guard: true, why: 'The Claude mod is connected.' }
      : { read: true, live: false, open: canOpen, reply: false, guard: false, why: 'This session does not run the Claude mod, so it is read-only here. A session loads the mod when it starts.' }
  }

  async discover(): Promise<SessionSnapshot[]> {
    const [live, history] = await Promise.all([this.readLive(), this.readHistory()])
    await this.learnDesktopFolder(live)
    const desktop = await this.desktop.read()
    this.inDesktop = desktop
    this.desktopCount = new Set([...desktop.values()].map(session => session.desktopId)).size
    const found = new Map(history.filter(snapshot => !isSpareFolder(snapshot.cwd)).map(snapshot => [snapshot.nativeId, snapshot]))
    for (const row of live) {
      if (!row.sessionId || isSpareFolder(row.cwd)) continue
      const old = found.get(row.sessionId)
      found.set(row.sessionId, {
        nativeId: row.sessionId, hostId: this.hostId, title: row.name ?? old?.title ?? 'Untitled session', cwd: row.cwd, branch: old?.branch ?? '',
        surface: old?.surface ?? 'unknown', goal: old?.goal ?? '', startedAt: old?.startedAt || row.startedAt, updatedAt: old?.updatedAt ?? row.startedAt,
        live: { status: row.status ?? 'idle', waitingFor: row.waitingFor },
      })
    }
    for (const [id, own] of desktop) if (own.isListed && own.cwd && !found.has(id)) found.set(id, this.withoutText(id, own))
    return desktop.size ? [...found.values()].map(snapshot => asInDesktop(snapshot, desktop.get(snapshot.nativeId))) : [...found.values()].map(snapshot => ({ ...snapshot, isListed: snapshot.surface !== 'sdk' && (snapshot.live !== null || Date.now() - snapshot.updatedAt < recentDays * 86_400_000) }))
  }

  /** Each running program is asked only one time, or again when there was no answer. A computer that never answers must not make each look slow. */
  private async learnDesktopFolder(live: LiveRow[]) {
    const pids = live.flatMap(row => (row.pid && !this.askedPids.has(row.pid) ? [row.pid] : []))
    if (!pids.length || !this.triesLeft) return
    const paths = await programPathsOf(pids)
    if (!paths) { this.triesLeft -= 1; return }
    for (const pid of pids) this.askedPids.add(pid)
    for (const path of paths) this.desktop.learn(desktopFolderOf(path))
  }

  /** Claude Desktop still lists this session, but Claude Code has no text of it any more. */
  private withoutText(nativeId: string, own: DesktopSession): SessionSnapshot {
    return { nativeId, hostId: this.hostId, title: own.title, cwd: own.cwd, branch: '', surface: 'desktop', goal: '', startedAt: own.startedAt, updatedAt: own.at, live: null }
  }

  private async readLive(): Promise<LiveRow[]> {
    try {
      const { stdout } = await run(this.command(), ['agents', '--json'], { timeout: 15_000, maxBuffer: 20_000_000, windowsHide: true })
      this.commandError = ''
      this.lastLive = JSON.parse(stdout)
      return this.lastLive
    } catch (error) {
      const isMissing = (error as NodeJS.ErrnoException).code === 'ENOENT'
      this.commandError = isMissing ? 'The "claude" program was not found, and not in Claude Desktop. Live states come only from the Claude mod.' : shorten(oneLine(String(error)), 200)
      return isMissing ? [] : this.lastLive
    }
  }

  /** Old sessions change slowly, so the list is read every 30 seconds. */
  private async readHistory(): Promise<SessionSnapshot[]> {
    if (Date.now() - this.historyAt < 30_000) return this.history
    try {
      const chats = await listChats()
      this.historyError = ''
      this.historyAt = Date.now()
      const byId = new Map(chats.map(chat => [chat.id, chat]))
      this.history = chats.filter(chat => chat.cwd).map(chat => ({
        nativeId: chat.id, hostId: this.hostId, title: shorten(oneLine(chat.title || firstRequest(chat, byId) || 'Untitled session'), 90), cwd: chat.cwd,
        branch: chat.branch, surface: chat.isScript ? 'sdk' : 'unknown', goal: firstRequest(chat, byId), startedAt: chat.startedAt, updatedAt: chat.updatedAt, live: null,
      }))
      return this.history
    } catch (error) {
      this.historyError = shorten(oneLine(String(error)), 200)
      return this.history
    }
  }

  async readEvents(nativeId: string, cwd: string, live: SessionSnapshot['live']): Promise<AgentEvent[]> {
    return eventsFrom(await readMessages(nativeId, 400), nativeId, live)
  }

  async facts(nativeId: string): Promise<ChatFacts> {
    const own = this.inDesktop.get(nativeId)
    const facts = await this.factsReader.read([...(own?.oldIds ?? []).filter(id => id !== nativeId), nativeId], own?.isCopy ? own.startedAt : 0)
    const known = new Map((own?.prs ?? []).map(pr => [pr.url, pr]))
    const others = facts.prs.filter(pr => !known.has(pr.url)).map(pr => ({ ...pr, title: '', state: 'unknown' as const, note: '' }))
    return { ...facts, prs: [...known.values(), ...others] }
  }

  pullRequests(): { nativeId: string; pr: ChatPullRequest }[] {
    return [...this.inDesktop.values()].filter(own => own.isCurrent).flatMap(({ nativeId, prs }) => prs.map(pr => ({ nativeId, pr })))
  }

  async costs(since: number) {
    const startOf = (chat: SavedChat) => this.inDesktop.get(chat.id)?.startedAt ?? chat.startedAt
    const chats = (await listChats()).filter(chat => chat.changedAt >= since).sort((a, b) => startOf(a) - startOf(b) || a.updatedAt - b.updatedAt)
    const answers = await this.factsReader.answersOf(chats.map(chat => chat.id), since)
    return answers.map(({ id, at, cost }) => ({ nativeId: this.inDesktop.get(id)?.nativeId ?? id, at, cost }))
  }

  async transcript(nativeId: string, cwd: string): Promise<TranscriptLine[]> {
    const messages = await readMessages(nativeId, 200)
    return messages.map(message => ({
      role: message.type === 'user' ? ('user' as const) : ('assistant' as const), text: textOf(message).slice(0, 8000),
      tools: blocksOf(message).filter(block => block.type === 'tool_use').map(block => block.name ?? 'tool'), at: timeOf(message),
    })).filter(line => line.text || line.tools.length)
  }

  /** The Desktop link comes from the Desktop app. `claude --desktop --resume` is the documented way. */
  async open(session: { nativeId: string; desktopId: string | null }): Promise<OpenResult> {
    if (session.desktopId && desktopIdPattern.test(session.desktopId)) return openLink(`claude://claude.ai/epitaxy/${session.desktopId}`)
    if (!uuidPattern.test(session.nativeId)) return { ok: false, detail: 'The session id has an unknown shape.' }
    try {
      const { stdout } = await run(this.command(), ['--desktop', '--resume', session.nativeId], { timeout: 20_000, windowsHide: true })
      return { ok: true, detail: oneLine(stdout) || 'Claude Desktop got the request.' }
    } catch (error) {
      return { ok: false, detail: shorten(oneLine(String((error as { stderr?: string }).stderr || error)), 300) }
    }
  }
}

/** After a step back, or in a copy of a chat, the file starts with a summary. The first request is in the file before it. */
function firstRequest(chat: SavedChat, byId: Map<string, SavedChat>): string {
  const seen = new Set<string>()
  let at: SavedChat | undefined = chat
  while (at && !at.firstPrompt && !seen.has(at.id)) { seen.add(at.id); at = byId.get(at.before) }
  return at?.firstPrompt ?? ''
}

/** Gives a session the name and the place it has in Claude Desktop. A run that a script started has no person in it, so it is not in the normal list. */
function asInDesktop(snapshot: SessionSnapshot, own: DesktopSession | undefined): SessionSnapshot {
  if (!own) return { ...snapshot, isListed: snapshot.live !== null && snapshot.surface !== 'sdk' }
  return { ...snapshot, isListed: snapshot.live !== null || own.isListed, title: own.title || snapshot.title, surface: 'desktop', desktopId: own.desktopId, parentId: own.isCurrent ? own.parentId : null, isPinned: own.isPinned, taskRun: own.taskRun, needs: own.needs }
}

/** Claude Code also writes its own notes as user messages. */
const notTyped = /^(<(task-notification|system-reminder|local-command|command-|bash-|teammate-message|ci-monitor-event|side-sessions-event)|\[Request interrupted|\[SYSTEM NOTIFICATION|\/[a-z][\w:-]*(\s|$)|Stop hook|This session is being continued|Caveat:|Tool loaded)/

/** Claude Desktop lets Claude fill a "next step" box with this tool: one question, and short answers for its buttons. */
const nextStepTool = 'mcp__ccd_turn__wrap_up'
/** These notes also start a new turn, so a box from before them is old. */
const startsTurn = /^(<(task-notification|teammate-message|ci-monitor-event|side-sessions-event)|\[SYSTEM NOTIFICATION)/
function nextStepOf(messages: Message[]): NextStep | undefined {
  const isStart = (text: string) => text !== '' && (startsTurn.test(text) || !notTyped.test(text))
  const start = messages.findLastIndex(message => message.type === 'user' && isStart(ownWords(textOf(message))))
  return readNextStep(messages.slice(start + 1).flatMap(blocksOf).findLast(block => block.name === nextStepTool)?.input)
}

/** Turns the newest messages of a transcript into the same events that the mod sends. */
export function eventsFrom(messages: Message[], nativeId: string, live: SessionSnapshot['live']): AgentEvent[] {
  const last = messages.at(-1)
  if (!last) return []
  const events: AgentEvent[] = []
  const add = (kind: AgentEvent['kind'], id: string, occurredAt: number, payload: unknown) =>
    events.push({ eventId: `read:${nativeId}:${kind}:${id}`, source: 'claude-transcript', sessionId: nativeId, seq: events.length, occurredAt, schemaVersion: 1, kind, payload } as AgentEvent)

  const request = live?.status === 'busy' ? messages.findLast(message => message.type === 'user' && ownWords(textOf(message)) && !notTyped.test(ownWords(textOf(message)))) : undefined
  if (request) add('turn.started', request.uuid, timeOf(request), { turnId: request.uuid, text: ownWords(textOf(request)).slice(0, 4000) })

  const results = messages.flatMap(blocksOf).filter(block => block.tool_use_id)
  const answered = new Set(results.map(block => block.tool_use_id))
  const worked = new Set(results.filter(block => !block.is_error).map(block => block.tool_use_id))
  for (const message of messages) {
    for (const block of blocksOf(message)) {
      const path = block.input?.file_path ?? block.input?.notebook_path
      if (block.type === 'tool_use' && ['Edit', 'Write', 'NotebookEdit'].includes(block.name ?? '') && typeof path === 'string' && worked.has(block.id)) add('file.changed', block.id!, timeOf(message), { path, tool: block.name })
    }
  }
  const question = messages.flatMap(message => blocksOf(message).map(block => ({ block, at: timeOf(message) }))).findLast(({ block }) => block.name === 'AskUserQuestion' && !answered.has(block.id))
  if (live?.status === 'waiting' && question) add('question.asked', question.block.id!, question.at, { requestId: question.block.id, questions: question.block.input.questions.map((item: object) => ({ header: '', multiSelect: false, options: [], ...item })) })
  else if (live?.status !== 'busy' && last.type === 'assistant' && textOf(last)) add('turn.completed', last.uuid, timeOf(last), { turnId: last.uuid, answer: textOf(last).slice(0, 20_000), reason: 'answer', nextStep: nextStepOf(messages) })
  return events
}

function openLink(link: string): Promise<OpenResult> {
  const [command, args] = platform() === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', link]] : platform() === 'darwin' ? ['open', [link]] : ['xdg-open', [link]]
  return new Promise(resolve => {
    const child = spawn(command as string, args as string[], { stdio: 'ignore', detached: true, windowsHide: true })
    child.once('error', error => resolve({ ok: false, detail: String(error) }))
    child.once('spawn', () => { child.unref(); resolve({ ok: true, detail: 'The computer got the link for Claude Desktop.' }) })
  })
}
