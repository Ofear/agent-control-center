import type { AgentEvent, Capabilities, ComponentKind, EventKind, Health, ProjectComponent, ProjectEdge, Question, ChatFacts, ChatPullRequest } from '@acc/core'
import type { AgentAdapter, OpenResult, SessionSnapshot, TranscriptLine } from './types'

/** Example data only. The service uses it with `--fixtures`, in its own database, under a clear banner. */

const minute = 60_000
/** Chat 20 and 21 were started by chat 0, and chat 40 by chat 20. */
const exampleParents: Record<number, number> = { 20: 0, 21: 0, 40: 20 }
type Feature = { project: string; name: string; goals: string[]; files: string[] }

const features: Feature[] = [
  { project: 'clinic-app', name: 'Patient Profile', goals: ['Change the patient profile layout to be more compact', 'Add the visit timeline', 'Show missing lab values'], files: ['frontend/profile/ProfileCard.tsx', 'frontend/profile/Timeline.tsx', 'backend/api/patient_dto.py'] },
  { project: 'clinic-app', name: 'Clinical integration', goals: ['Sync FHIR observations every hour', 'Map site codes to FHIR organizations', 'Retry failed hospital imports'], files: ['integrations/fhir/sync.py', 'integrations/fhir/mapping.py', 'database/migrations/042_sites.sql'] },
  { project: 'clinic-app', name: 'Voice assistant', goals: ['Lower the delay of the voice reply', 'Add Hebrew speech to text', 'Stop the reply when the user talks'], files: ['voice/stream.py', 'voice/stt.py', 'agents/tools/schedule.py'] },
  { project: 'clinic-app', name: 'Protocol search', goals: ['Improve search in trial protocols', 'Split long protocol files better', 'Show the source page of an answer'], files: ['rag/chunking.py', 'rag/retriever.py', 'database/vectors.sql'] },
  { project: 'clinic-app', name: 'Sign-in', goals: ['Add single sign-on for hospitals', 'End old login sessions'], files: ['auth/sso.py', 'frontend/login/Login.tsx'] },
  { project: 'infrastructure', name: 'Azure move', goals: ['Move the staging system to Azure', 'Write the Terraform for the network'], files: ['terraform/network.tf', 'pipelines/deploy.yml'] },
  { project: 'infrastructure', name: 'Monitoring', goals: ['Add alerts for slow requests', 'Lower the cost of the logs'], files: ['monitoring/alerts.yml', 'monitoring/dashboards.json'] },
  { project: 'site-portal', name: 'Reports', goals: ['Export the monthly report as PDF', 'Fix the wrong total in the report', 'Add a filter by site'], files: ['web/reports/Export.tsx', 'server/reports/totals.ts'] },
]

const part = (project: string, id: string, label: string, kind: ComponentKind, folder: string): ProjectComponent =>
  ({ id: `/example/${project}#${id}`, projectId: `/example/${project}`, label, kind, patterns: [`${folder}/**`], sensitive: ['auth', 'database', 'integration'].includes(kind), origin: 'found' })
export const exampleComponents: ProjectComponent[] = [
  part('clinic-app', 'frontend', 'Frontend', 'frontend', 'frontend'), part('clinic-app', 'backend', 'Backend API', 'backend', 'backend'),
  part('clinic-app', 'database', 'Database', 'database', 'database'), part('clinic-app', 'rag', 'RAG search', 'rag', 'rag'), part('clinic-app', 'agents', 'AI agents', 'agents', 'agents'),
  part('clinic-app', 'voice', 'Voice', 'voice', 'voice'), part('clinic-app', 'fhir', 'FHIR', 'integration', 'integrations/fhir'), part('clinic-app', 'auth', 'Sign-in', 'auth', 'auth'), part('clinic-app', 'tests', 'Tests', 'tests', 'tests'),
  part('infrastructure', 'terraform', 'Terraform', 'infra', 'terraform'), part('infrastructure', 'pipelines', 'Pipelines', 'infra', 'pipelines'), part('infrastructure', 'monitoring', 'Monitoring', 'infra', 'monitoring'),
  part('site-portal', 'web', 'Web', 'frontend', 'web'), part('site-portal', 'server', 'Server', 'backend', 'server'),
]
const edge = (project: string, from: string, to: string): ProjectEdge => ({ from: `/example/${project}#${from}`, to: `/example/${project}#${to}`, kind: 'import', confidence: 'verified', count: 3 })
export const exampleEdges: ProjectEdge[] = [
  edge('clinic-app', 'frontend', 'backend'), edge('clinic-app', 'backend', 'database'), edge('clinic-app', 'backend', 'auth'), edge('clinic-app', 'agents', 'rag'), edge('clinic-app', 'rag', 'database'),
  edge('clinic-app', 'voice', 'agents'), edge('clinic-app', 'fhir', 'backend'), edge('clinic-app', 'backend', 'agents'), edge('clinic-app', 'tests', 'backend'), edge('clinic-app', 'tests', 'frontend'),
  edge('infrastructure', 'pipelines', 'terraform'), edge('site-portal', 'web', 'server'),
]

const profileQuestion: Question = {
  question: 'The compact profile needs two new fields. May I also change the API in backend/api/patient_dto.py?', header: 'Scope', multiSelect: false,
  options: [
    { label: 'Use existing data only (Recommended)', description: 'Hide the two fields when they are missing. No API change.' },
    { label: 'Change the API too', description: 'Edit backend/api/patient_dto.py and its tests.' },
  ],
}
const questions: Question[] = [
  { question: 'Which date should the timeline use when a visit moved?', header: 'Date', multiSelect: false, options: [{ label: 'The new date (Recommended)', description: 'Matches the calendar' }, { label: 'The first date', description: 'Matches the protocol' }, { label: 'Both dates', description: 'Needs more space on the card' }] },
  { question: 'How often should a failed import try again?', header: 'Retries', multiSelect: false, options: [{ label: 'Three times (Recommended)', description: 'Then it makes an alert' }, { label: 'Until it works', description: 'Can load the hospital system' }] },
  { question: 'Which checks should run before the export?', header: 'Checks', multiSelect: true, options: [{ label: 'Totals', description: 'Compare with the database' }, { label: 'Dates', description: 'Find days with no data' }, { label: 'Names', description: 'Find empty names' }] },
]

function seededRandom(seed: number) {
  let state = seed
  return () => { state = (state * 1664525 + 1013904223) % 4294967296; return state / 4294967296 }
}

/** Most sessions work on their own files, so only a few collide. */
const ownFiles = (feature: Feature, index: number): Feature => ({ ...feature, files: feature.files.map(file => file.replace(/(\.\w+)$/, `_${index}$1`)) })

type ExampleSession = SessionSnapshot & { feature: Feature; hasBridge: boolean; turn: number }
export type BridgeCall = { sessionId: string; bootId: number; cwd: string; turnId: string | null; events: AgentEvent[]; results: { id: string; ok: boolean; error: string }[]; received: string[]; open: string[] }
type BridgeAnswer = { actions: { id: string; payload: { type: string; requestId?: string; answers?: Record<string, string>; text?: string } }[] }

export class ExampleAdapter implements AgentAdapter {
  readonly provider = 'example' as const
  readonly sessions: ExampleSession[]
  private readonly random = seededRandom(7)
  private seq = 0
  private readonly waiting = new Map<string, string>()
  private readonly received = new Map<string, string[]>()

  constructor(count = 500, private readonly active = 100, now = Date.now()) {
    this.sessions = Array.from({ length: count }, (_, index) => this.makeSession(index, now))
  }

  private makeSession(index: number, now: number): ExampleSession {
    const feature = features[index % features.length]!
    const goal = feature.goals[Math.floor(index / features.length) % feature.goals.length]!
    const isLive = index < this.active
    const updatedAt = now - Math.floor(isLive ? this.random() * 30 * minute : (1 + this.random() * 400) * 60 * minute)
    return {
      nativeId: `example-${String(index).padStart(4, '0')}`, hostId: 'example', title: index < features.length * 3 ? goal : `${goal} (${Math.floor(index / features.length)})`, cwd: `/example/${feature.project}`, branch: `feature/${feature.name.toLowerCase().replace(/ /g, '-')}`,
      parentId: exampleParents[index] === undefined ? null : `example-${String(exampleParents[index]).padStart(4, '0')}`, surface: index % 5 === 0 ? 'cli' : 'desktop', goal, startedAt: updatedAt - 90 * minute, updatedAt, live: isLive ? { status: 'busy' } : null, feature: index < 12 ? feature : ownFiles(feature, index), hasBridge: isLive && index % 6 !== 5, turn: 1,
    }
  }

  health(): Health[] { return [{ id: 'example', label: 'Example data', ok: true, detail: `${this.sessions.length} made-up sessions. No real Claude session is read.` }] }
  capabilities(session: { isBridgeLive: boolean }): Capabilities {
    return session.isBridgeLive ? { read: true, live: true, open: false, reply: true, guard: true, why: 'Example session' } : { read: true, live: false, open: false, reply: false, guard: false, why: 'Example of a read-only session' }
  }
  async discover() { return this.sessions }
  async readEvents(): Promise<AgentEvent[]> { return [] }
  async transcript(nativeId: string): Promise<TranscriptLine[]> {
    const session = this.sessions.find(item => item.nativeId === nativeId)
    return session ? [{ role: 'user', text: session.goal, tools: [], at: session.startedAt }, { role: 'assistant', text: `I work on it. First I read ${session.feature.files[0]}.`, tools: ['Read'], at: session.updatedAt }] : []
  }
  async facts(nativeId: string): Promise<ChatFacts> {
    const session = this.sessions.find(item => item.nativeId === nativeId)!
    const size = 1 + (Number(nativeId.slice(-4)) % 9)
    const pr = (number: number, state: ChatPullRequest['state'], note: string, isOwn = true): ChatPullRequest => ({ url: `https://github.com/example/${session.feature.project}/pull/${number}`, repo: `example/${session.feature.project}`, number, title: session.goal, state, note, isOwn })
    return {
      startedAt: session.startedAt, turns: size * 7, lastMessage: 'Go on, but keep the old address of the page.', models: ['claude-opus-5-6', 'claude-haiku-5-5'], cost: size * 3.4, isCostPartial: false,
      tokens: { written: size * 41_000, fresh: size * 210_000, reread: size * 9_300_000, total: size * 9_551_000 },
      prs: [pr(200 + size, 'open', '1 check failed'), pr(180 + size, 'draft', ''), pr(120 + size, 'merged', ''), pr(90 + size, 'merged', '', false)],
      links: [{ url: `https://example.atlassian.net/browse/DEMO-${100 + size}`, kind: 'Issue', label: `DEMO-${100 + size}` }, { url: 'https://example.slack.com/archives/C000/p1798700000000000', kind: 'Slack', label: 'Message of 31 Dec 09:33' }],
    }
  }
  pullRequests(): { nativeId: string; pr: ChatPullRequest }[] {
    const steps = [['fix', 'open', 'checks failed'], ['merge', 'open', 'checks passed, approved'], ['wait', 'open', 'needs a review'], ['draft', 'draft', 'checks passed']] as const
    return this.sessions.slice(0, 12).map((session, index) => {
      const [step, state, note] = steps[index % steps.length]!
      return { nativeId: session.nativeId, pr: { url: `https://github.com/example/${session.feature.project}/pull/${300 + index}`, repo: `example/${session.feature.project}`, number: 300 + index, title: session.goal, state, note, step, isOwn: true, isMine: index % 6 !== 5 } }
    })
  }
  async costs(since: number) {
    const days = Math.ceil((Date.now() - since) / 86_400_000)
    return this.sessions.slice(0, 60).flatMap((session, index) => Array.from({ length: days }, (_, day) => ({ nativeId: session.nativeId, at: Date.now() - day * 86_400_000, cost: ((index * 7 + day * 5) % 11) * 0.31 })))
  }
  /** The example never asks a real model. */
  askModel = async (_task: string, _schema: object, data: unknown) => {
    const { chatName, openPoint, knownAnswers } = data as { chatName: string; openPoint: string; knownAnswers: string[] }
    await new Promise(resolve => setTimeout(resolve, 200))
    return { goal: chatName, about: `This chat works on: ${chatName}.`, done: ['The first part is ready, and its 12 tests pass.', 'Not done: the page was not opened in a real browser.'], wants: `The agent needs your answer: ${openPoint}`, answers: knownAnswers.map(label => ({ label, reply: label, effect: 'The agent goes on with this.' })) }
  }
  async open(): Promise<OpenResult> { return { ok: false, detail: 'This is an example session. There is nothing to open.' } }

  private event(session: ExampleSession, kind: EventKind, payload: unknown, at: number): AgentEvent {
    this.seq += 1
    return { eventId: `${session.nativeId}:${this.seq}`, source: 'example', sessionId: session.nativeId, kind, payload, seq: this.seq, occurredAt: at, schemaVersion: 1 } as AgentEvent
  }

  /** The first events of every active session. They make a mix of cards. */
  firstCalls(now: number): BridgeCall[] {
    return this.sessions.slice(0, this.active).filter(session => session.hasBridge).map((session, index) => {
      const turnId = `${session.nativeId}-t1`
      const start = now - (index % 40) * minute - 5 * minute
      const events = [this.event(session, 'session.started', { cwd: session.cwd, entrypoint: session.surface === 'cli' ? 'cli' : 'claude-desktop' }, start), this.event(session, 'turn.started', { turnId, text: session.goal }, start + 1000)]
      if (index % 3 !== 1) events.push(this.event(session, 'file.changed', { path: `${session.cwd}/${session.feature.files[index % 2]}`, tool: 'Edit' }, start + 2000))
      if (index === 0) events.push(this.ask(session, profileQuestion, start + 3000))
      else if (index % 12 === 4) events.push(this.ask(session, questions[Math.floor(index / 12) % questions.length]!, start + 3000))
      else if (index % 12 === 7) events.push(this.event(session, 'turn.completed', { turnId, answer: `The first part works. ${session.feature.files[0]} is ready.\n\nDo you want me to write the tests for it now?`, reason: 'answer' }, start + 3000))
      else if (index % 12 === 9) events.push(this.event(session, 'turn.completed', { turnId, answer: 'All steps are done and the tests pass.', reason: 'answer' }, start + 3000))
      else if (index % 12 === 11) events.push(this.event(session, 'session.state', { status: 'waiting', waitingFor: 'permission prompt', detail: `Bash: ${['npm run test', 'git push origin feature', 'docker compose up -d', 'npm install zod', 'python migrate.py'][Math.floor(index / 12) % 5]}` }, start + 3000))
      return this.call(session, events)
    })
  }

  private ask(session: ExampleSession, question: Question, at: number) {
    const requestId = `${session.nativeId}-q${this.seq}`
    this.waiting.set(session.nativeId, requestId)
    return this.event(session, 'question.asked', { requestId, questions: [question] }, at)
  }

  private call(session: ExampleSession, events: AgentEvent[] = [], results: BridgeCall['results'] = []): BridgeCall {
    const open = this.waiting.get(session.nativeId)
    return { sessionId: session.nativeId, bootId: 1, cwd: session.cwd, turnId: `${session.nativeId}-t${session.turn}`, events, results, received: this.received.get(session.nativeId) ?? [], open: open ? [open] : [] }
  }

  /** Acts like the mod in every example session: a heartbeat, some file edits, and answers to actions. */
  tick(sync: (call: BridgeCall) => BridgeAnswer) {
    for (const session of this.sessions.slice(0, this.active)) {
      if (!session.hasBridge) continue
      const events = !this.waiting.has(session.nativeId) && this.random() < 0.01 ? [this.event(session, 'file.changed', { path: `${session.cwd}/${session.feature.files[Math.floor(this.random() * 2)]}`, tool: 'Edit' }, Date.now())] : []
      for (const action of sync(this.call(session, events)).actions) this.answer(session, action, sync)
    }
  }

  private answer(session: ExampleSession, action: BridgeAnswer['actions'][number], sync: (call: BridgeCall) => BridgeAnswer) {
    const now = Date.now()
    this.received.set(session.nativeId, [...(this.received.get(session.nativeId) ?? []), action.id])
    const { payload } = action
    if (payload.type === 'message') {
      session.turn += 1
      sync(this.call(session, [this.event(session, 'turn.started', { turnId: `${session.nativeId}-t${session.turn}`, text: payload.text }, now)], [{ id: action.id, ok: true, error: '' }]))
      return
    }
    const isCurrent = this.waiting.get(session.nativeId) === payload.requestId
    if (isCurrent) this.waiting.delete(session.nativeId)
    const events = isCurrent ? [this.event(session, 'question.closed', { requestId: payload.requestId, by: 'dashboard', answers: payload.answers }, now)] : []
    sync(this.call(session, events, [{ id: action.id, ok: isCurrent, error: isCurrent ? '' : 'stale: this question is not open any more' }]))
  }
}
