import { z } from 'zod'

// The dashboard page does not allow code made from text, so zod must not make any.
z.config({ jitless: true })

export const Execution = z.enum(['discovered', 'queued', 'running', 'idle', 'waiting_external', 'blocked', 'completed', 'failed', 'stopped', 'unknown'])
export type Execution = z.infer<typeof Execution>

export const AttentionKind = z.enum(['decision', 'permission', 'awareness', 'stuck', 'review', 'merge', 'scope_violation', 'security', 'conflict'])
export type AttentionKind = z.infer<typeof AttentionKind>

export type Connection = 'live' | 'stale' | 'disconnected' | 'historical'
export type Surface = 'desktop' | 'cli' | 'sdk' | 'unknown'

/** The state of a card in the inbox. */
export type CardState = 'new' | 'presented' | 'deferred' | 'sending' | 'acknowledged' | 'resolved' | 'failed' | 'uncertain' | 'obsolete'

export const Question = z.object({
  question: z.string(),
  header: z.string().default(''),
  multiSelect: z.boolean().default(false),
  options: z.array(z.object({ label: z.string(), description: z.string().default('') })).default([]),
})
export type Question = z.infer<typeof Question>

/** The question and the short answers that Claude gave for the "next step" box of Claude Desktop. */
export const NextStep = z.object({ question: z.string().min(1), choices: z.array(z.object({ label: z.string().min(1), text: z.string(), message: z.string() })).max(6) })
export type NextStep = z.infer<typeof NextStep>

const textOf = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
/** Reads what Claude gave to the box. The versions of Claude Desktop use different names for the text below an answer, so any other text of an answer counts. */
export function readNextStep(input: unknown): NextStep | undefined {
  const known = NextStep.safeParse(input)
  if (known.success) return known.data
  const { ask, actions } = (input ?? {}) as { ask?: unknown; actions?: unknown }
  if (!textOf(ask)) return undefined
  let list = actions
  if (typeof actions === 'string') try { list = JSON.parse(actions) } catch { list = [] }
  const choices = (Array.isArray(list) ? list : []).flatMap(item => {
    const { label, message, action, ...others } = (item ?? {}) as Record<string, unknown>
    return textOf(label) ? [{ label: textOf(label), text: Object.values(others).map(textOf).find(Boolean) ?? '', message: textOf(message) }] : []
  })
  return { question: textOf(ask), choices: choices.slice(0, 6) }
}

const payloads = {
  'session.started': z.object({ cwd: z.string(), entrypoint: z.string().optional(), desktopId: z.string().optional(), version: z.string().optional(), replaces: z.string().optional() }),
  'session.ended': z.object({ reason: z.string().optional() }),
  'session.state': z.object({ status: z.enum(['busy', 'waiting', 'idle']), waitingFor: z.string().optional(), detail: z.string().optional() }),
  'turn.started': z.object({ turnId: z.string(), text: z.string() }),
  'turn.completed': z.object({ turnId: z.string(), answer: z.string(), reason: z.string(), durationMs: z.number().optional(), nextStep: z.unknown().transform(readNextStep).optional() }),
  'question.asked': z.object({ requestId: z.string(), questions: z.array(Question).min(1) }),
  'question.closed': z.object({ requestId: z.string(), by: z.enum(['claude', 'dashboard']), answers: z.record(z.string(), z.string()).optional() }),
  'plan.proposed': z.object({ requestId: z.string(), plan: z.string() }),
  'file.changed': z.object({ path: z.string(), tool: z.string() }),
  'scope.blocked': z.object({ path: z.string(), tool: z.string(), revision: z.number() }),
  'scope.warned': z.object({ path: z.string(), tool: z.string(), revision: z.number() }),
}
export type EventKind = keyof typeof payloads
export const eventKinds = Object.keys(payloads) as EventKind[]

const eventBase = z.object({
  eventId: z.string().min(1).max(200),
  source: z.string(),
  sessionId: z.string().min(1).max(100),
  seq: z.number().default(0),
  occurredAt: z.number(),
  schemaVersion: z.literal(1).default(1),
})

type EventOf<K extends EventKind> = z.infer<typeof eventBase> & { kind: K; payload: z.infer<(typeof payloads)[K]> }
export type AgentEvent = { [K in EventKind]: EventOf<K> }[EventKind]

export function parseEvent(input: unknown): AgentEvent | null {
  const base = eventBase.extend({ kind: z.enum(eventKinds as [EventKind, ...EventKind[]]), payload: z.unknown() }).safeParse(input)
  if (!base.success) return null
  const payload = payloads[base.data.kind].safeParse(base.data.payload)
  return payload.success ? ({ ...base.data, payload: payload.data } as AgentEvent) : null
}

/** `wake`: the chat sleeps, and opening it in Claude Desktop starts its program again. Then it can take a message. */
export type Capabilities = { read: boolean; live: boolean; open: boolean; reply: boolean; wake?: boolean; guard: boolean; why: string }

export type Session = {
  id: string
  provider: 'claude' | 'example'
  hostId: string
  nativeId: string
  surface: Surface
  desktopId: string | null
  /** The chat that started this one. Null for a chat that stands alone. */
  parentId: string | null
  title: string
  titleOverride: string | null
  goal: string
  cwd: string
  /** The top folder of this session's working copy. A Git worktree has its own. */
  root: string
  projectId: string
  feature: string
  featureOverride: string | null
  branch: string
  tags: string[]
  pinned: boolean
  /** The sidebar of Claude Desktop shows this session, or it runs now. */
  isListed: boolean
  execution: Execution
  executionAt: number
  waitingFor: string | null
  connection: Connection
  startedAt: number
  lastEventAt: number
  bridgeSeenAt: number | null
  turnId: string | null
  /** The time of the newest known start or end of a turn. */
  turnAt: number
  latestPrompt: string
  latestAnswer: string
  plan: string
  done: string[]
  /** Paths the agent said it will change (read from its plan or question). */
  plannedPaths: string[]
  /** Paths the agent changed: from its own tool calls ("verified") or from Git ("inferred"). */
  changedPaths: Record<string, 'verified' | 'inferred'>
  turnChanged: number
  capabilities: Capabilities
  aiSummary: AiSummary | null
  pr: PullRequest | null
  isDone: boolean
}

export type PullRequest = { number: number; url: string; state: string; ready: boolean; note: string }

/** A pull request that belongs to a chat, or that the chat only talks about. */
export type ChatPullRequest = { url: string; repo: string; number: number; title: string; state: 'open' | 'draft' | 'merged' | 'closed' | 'unknown'; note: string; isOwn: boolean; step?: PullRequestStep; isMine?: boolean; /** The name of the chat below that has it. */ from?: string }
/** What an open pull request needs next. Known only after GitHub answered. */
export type PullRequestStep = 'merge' | 'fix' | 'wait' | 'draft'
export type OpenPullRequest = { pr: ChatPullRequest; chats: { id: string; name: string; at: number }[] }
/** `unanswered`: GitHub gave no state for so many of them. */
export type PullRequestList = { count: number; unanswered: number; groups: { title: string; items: OpenPullRequest[] }[] }
/** A chat together with all chats below it. */
export type FamilyFacts = { chats: number; cost: number; isCostPartial: boolean; tokens: { total: number; written: number }; prs: ChatPullRequest[] }
export type CostLine = { id: string; name: string; cost: number; chats: number }
export type CostView = { days: { day: string; cost: number }[]; total: number; isPartial: boolean; projects: CostLine[]; families: CostLine[] }
export type ChatLink = { url: string; kind: string; label: string }
/** Numbers and links of one chat, from its own files. */
export type ChatFacts = {
  startedAt: number
  turns: number
  /** The newest words that the user typed. */
  lastMessage: string
  models: string[]
  /** `reread` is text that the model already had. It costs the least, and it is most of the total. */
  tokens: { total: number; written: number; fresh: number; reread: number }
  /** In US dollars, with the prices of the Claude API. In a plan with a fixed price, nobody pays this. */
  cost: number
  /** Some answers came from a model without a known price, so the cost is higher than this. */
  isCostPartial: boolean
  prs: ChatPullRequest[]
  links: ChatLink[]
}

export type AiSummary = { now: string; next: string; question: string; at: number }

export type RiskTier = 'low' | 'high'
export type DecisionOption = {
  id: string
  label: string
  instruction: string
  rationale: string
  tradeoff: string
  recommended: boolean
  risk: RiskTier
  /** answer = answers the open question. message = a new prompt. scope = expands the approved scope first. */
  action: 'answer' | 'message' | 'scope'
  source: 'agent' | 'rules' | 'ai'
  expandComponents?: string[]
}

/** A short text by AI for a waiting card. The user can answer without reading the chat. */
export const Briefing = z.object({ goal: z.string().max(400).default(''), about: z.string().max(1000), done: z.array(z.string().max(1000)).max(8), wants: z.string().max(1500), answers: z.array(z.object({ label: z.string().min(1).max(80), reply: z.string().max(2000), effect: z.string().max(600) })).max(6) })
export type Briefing = z.infer<typeof Briefing>

export type AttentionItem = {
  id: string
  sessionId: string
  projectId: string
  kind: AttentionKind
  /** The provider's own id of the open question. Null when the agent only wrote text. */
  requestId: string | null
  revision: number
  /** The turn this card belongs to. A reply is refused when a newer turn exists. */
  turnId: string | null
  title: string
  body: string
  whyNow: string
  /** Says what goes outside the approved scope. Empty when nothing does. */
  scopeNote: string
  outsidePaths: string[]
  questions: Question[]
  options: DecisionOption[]
  evidence: Evidence[]
  confidence: 'verified' | 'inferred'
  blocking: boolean
  state: CardState
  stateNote: string
  snoozedUntil: number | null
  scopeRevision: number
  paths: string[]
  relatedSessions: string[]
  briefing: Briefing | null
  briefingState: 'none' | 'making' | 'ready' | 'failed'
  createdAt: number
  updatedAt: number
}

export type Evidence = { label: string; detail: string; at: number }

export type ActionStatus = 'queued' | 'sending' | 'acknowledged' | 'resolved' | 'failed' | 'uncertain'
export type ActionPayload = { type: 'answer'; requestId: string; answers: Record<string, string>; values: AnswerValue[] } | { type: 'plan_feedback'; requestId: string; text: string } | { type: 'message'; text: string; expectedTurnId: string | null }
/** One answer per question, in order: the places of the chosen options, or free text. */
export type AnswerValue = { options: number[] | null; text: string }
export type Action = {
  id: string
  sessionId: string
  attentionId: string | null
  revision: number
  scopeRevision: number
  payload: ActionPayload
  payloadHash: string
  optionId: string | null
  label: string
  status: ActionStatus
  /** The Claude process that took this action. */
  takenBy: number | null
  error: string
  createdAt: number
  sentAt: number | null
  acknowledgedAt: number | null
  resolvedAt: number | null
}

export type ComponentKind = 'frontend' | 'backend' | 'database' | 'rag' | 'agents' | 'voice' | 'integration' | 'auth' | 'infra' | 'tests' | 'shared' | 'docs' | 'other'
export type ProjectComponent = { id: string; projectId: string; label: string; kind: ComponentKind; patterns: string[]; sensitive: boolean; origin: 'found' | 'manual' }
export type ProjectEdge = { from: string; to: string; kind: 'import' | 'dependency' | 'manual'; confidence: 'verified' | 'inferred'; count: number }
export type Project = { id: string; root: string; label: string; aiSummaries: boolean; mappedAt: number | null }

export type ScopeMode = 'off' | 'warn' | 'enforce'
export type Scope = {
  sessionId: string
  revision: number
  originalText: string
  included: string[]
  excluded: string[]
  includedPaths: string[]
  excludedPaths: string[]
  /** The folders of each chosen part at the time of the approval. */
  patterns: Record<string, string[]>
  exemptions: string[]
  mode: ScopeMode
  approvedAt: number
  note: string
}

export type Impact = { componentId: string; layer: 'planned' | 'actual' | 'downstream'; paths: string[]; confidence: 'verified' | 'inferred'; outOfScope: boolean; reason: string }

export type Settings = {
  /** Only these folders are read. Empty means all folders. */
  approvedRoots: string[]
  autoOpen: 'off' | 'urgent' | 'all'
  quietFrom: string
  quietTo: string
  stuckMinutes: number
  retentionDays: number
  notifications: boolean
  githubLinks: boolean
  aiSummariesPerHour: number
  /** AI texts for the cards that wait. */
  briefings: boolean
}
export const defaultSettings: Settings = {
  approvedRoots: [], autoOpen: 'off', quietFrom: '', quietTo: '', stuckMinutes: 20, retentionDays: 30, notifications: false, githubLinks: false, aiSummariesPerHour: 60, briefings: true,
}

export type Health = { id: string; label: string; ok: boolean; detail: string }
