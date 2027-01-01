import type { AgentEvent, AttentionItem, AttentionKind, Capabilities, CardState, DecisionOption, Evidence, NextStep, Question, Session } from './types'
import { findClosingQuestion, findPaths, firstSentence, oneLine, ownWords, optionsFromQuestion, optionsFromText, shorten } from './text'

const noCapabilities: Capabilities = { read: false, live: false, open: false, reply: false, guard: false, why: 'Not connected yet' }

export function newSession(fields: Pick<Session, 'id' | 'provider' | 'hostId' | 'nativeId'> & Partial<Session>): Session {
  return {
    surface: 'unknown', desktopId: null, parentId: null, title: 'Untitled session', titleOverride: null, goal: '', cwd: '', root: '', projectId: '',
    feature: 'General', featureOverride: null, branch: '', tags: [], pinned: false, isListed: true, execution: 'discovered', executionAt: 0,
    waitingFor: null, connection: 'historical', startedAt: 0, lastEventAt: 0, bridgeSeenAt: null, turnId: null, turnAt: 0, latestPrompt: '',
    latestAnswer: '', plan: '', done: [], plannedPaths: [], changedPaths: {}, turnChanged: 0, capabilities: noCapabilities, aiSummary: null, pr: null, isDone: false,
    ...fields,
  }
}

const maxDone = 12
const addDone = (session: Session, line: string) => { session.done = [...session.done.filter(item => item !== line), line].slice(-maxDone) }

/** Changes the run state, but never with an event that is older than the last change. */
function setExecution(session: Session, event: AgentEvent, execution: Session['execution'], waitingFor: string | null = null) {
  if (event.occurredAt < session.executionAt) return
  Object.assign(session, { execution, waitingFor, executionAt: event.occurredAt })
}

/** Opening or closing a chat is not work. Without this, a restart of Claude makes every old chat look new. */
const isWork = (event: AgentEvent, before: Session) => before.lastEventAt === 0 || before.execution === 'running' || !(event.kind === 'session.started' || event.kind === 'session.ended' || (event.kind === 'session.state' && event.payload.status === 'idle'))

/** Returns the session after one event. It does not change the session it gets. */
export function applyEvent(before: Session, event: AgentEvent): Session {
  const session: Session = { ...before, lastEventAt: isWork(event, before) ? Math.max(before.lastEventAt, event.occurredAt) : before.lastEventAt }
  const isOldTurn = event.occurredAt < before.turnAt
  switch (event.kind) {
    case 'session.started':
      session.cwd ||= event.payload.cwd
      session.desktopId = event.payload.desktopId ?? session.desktopId
      session.surface = surfaceOf(event.payload.entrypoint, session.desktopId) ?? session.surface
      session.startedAt ||= event.occurredAt
      setExecution(session, event, 'idle')
      break
    case 'session.ended':
      setExecution(session, event, 'stopped')
      break
    case 'session.state': {
      const { status, waitingFor } = event.payload
      setExecution(session, event, status === 'busy' ? 'running' : status === 'waiting' ? 'blocked' : 'idle', waitingFor ?? null)
      break
    }
    case 'turn.started':
      if (isOldTurn) break
      session.turnId = event.payload.turnId
      session.turnAt = event.occurredAt
      session.isDone = false
      session.aiSummary = null
      // A later message, for example an answer from the page, is not the goal.
      if (!before.turnAt) session.goal ||= ownWords(event.payload.text)
      session.latestPrompt = ownWords(event.payload.text) || session.latestPrompt
      if (event.source !== 'claude-transcript') session.turnChanged = 0
      setExecution(session, event, 'running')
      break
    case 'turn.completed':
      if (isOldTurn) break
      session.turnId = event.payload.turnId
      session.turnAt = event.occurredAt
      session.latestAnswer = event.payload.answer || session.latestAnswer
      if (event.payload.reason === 'answer' && event.payload.answer) addDone(session, firstSentence(event.payload.answer))
      setExecution(session, event, event.payload.reason === 'error' ? 'failed' : 'idle')
      break
    case 'question.asked':
      addPlanned(session, event.payload.questions.map(questionText).join('\n'))
      setExecution(session, event, 'blocked', 'input needed')
      break
    case 'question.closed':
      for (const [question, answer] of Object.entries(event.payload.answers ?? {})) addDone(session, `Decided: ${shorten(oneLine(question), 70)} → ${shorten(oneLine(answer), 60)}`)
      setExecution(session, event, 'running')
      break
    case 'plan.proposed':
      session.plan = event.payload.plan
      session.plannedPaths = []
      addPlanned(session, event.payload.plan)
      setExecution(session, event, 'blocked', 'plan review')
      break
    case 'file.changed':
      session.changedPaths = { ...session.changedPaths, [event.payload.path]: 'verified' }
      session.turnChanged += 1
      break
    case 'scope.blocked':
    case 'scope.warned':
      break
  }
  return session
}

const questionText = (question: Question) => [question.question, ...question.options.map(option => `${option.label} ${option.description}`)].join('\n')

function addPlanned(session: Session, text: string) {
  session.plannedPaths = [...new Set([...session.plannedPaths, ...findPaths(text)])].slice(0, 200)
}

function surfaceOf(entrypoint: string | undefined, desktopId: string | null) {
  if (desktopId || entrypoint === 'claude-desktop') return 'desktop' as const
  if (entrypoint === 'cli') return 'cli' as const
  if (entrypoint?.startsWith('sdk')) return 'sdk' as const
  return null
}

/** What an event does to the cards of the inbox. */
export type CardChange =
  | { op: 'open'; card: AttentionItem }
  | { op: 'close'; state: Extract<CardState, 'resolved' | 'obsolete'>; note: string; when: (card: AttentionItem) => boolean }

type CardInput = { key: string; kind: AttentionKind; title: string; body: string; whyNow: string } & Partial<AttentionItem>

export function newCard(session: Session, at: number, input: CardInput): AttentionItem {
  const { key, ...fields } = input
  return {
    id: `${session.id}|${key}`, sessionId: session.id, projectId: session.projectId, requestId: null, revision: 1, turnId: session.turnId,
    scopeNote: '', outsidePaths: [], questions: [], options: [], evidence: [], confidence: 'verified', blocking: false, state: 'new', stateNote: '', snoozedUntil: null,
    scopeRevision: 0, paths: [], relatedSessions: [], briefing: null, briefingState: 'none', createdAt: at, updatedAt: at, ...fields,
  }
}

const close = (state: 'resolved' | 'obsolete', note: string, when: (card: AttentionItem) => boolean): CardChange => ({ op: 'close', state, note, when })

export const sessionEnded = 'The session ended'
/** Claude ended its turn with a question. It waits also while the chat is closed: the user can open the chat and answer. */
export const isTextQuestion = (card: AttentionItem) => card.kind === 'decision' && card.requestId === null

export function cardsFor(event: AgentEvent, session: Session): CardChange[] {
  return [close('resolved', 'The session sent news', card => card.id.includes('|quiet|')), ...changesFor(event, session)]
}

function changesFor(event: AgentEvent, session: Session): CardChange[] {
  const at = event.occurredAt
  const isCurrent = at >= session.executionAt
  switch (event.kind) {
    case 'question.asked':
      return isCurrent ? [{ op: 'open', card: questionCard(session, event.payload.requestId, event.payload.questions, at) }] : []
    case 'question.closed':
      return [close('resolved', event.payload.by === 'dashboard' ? 'Answered from here' : 'Answered in Claude', card => card.requestId === event.payload.requestId)]
    case 'plan.proposed':
      return isCurrent ? [{ op: 'open', card: planCard(session, event.payload.requestId, event.payload.plan, at) }] : []
    case 'session.state':
      return stateCards(session, event.payload, at, isCurrent)
    case 'turn.started':
      return isCurrent ? [close('obsolete', 'The session started a new turn', card => card.kind === 'stuck' || (card.kind === 'decision' && card.turnId !== event.payload.turnId))] : []
    case 'turn.completed':
      return isCurrent || session.turnId === event.payload.turnId ? turnCards(session, event.payload.reason, event.payload.answer, at, event.payload.nextStep) : []
    case 'session.ended': {
      // After /clear the window goes on with another chat, and nobody opens the run of a script again.
      const canGoOn = session.surface !== 'sdk' && !['clear', 'replaced'].includes(event.payload.reason ?? '')
      return isCurrent ? [close('obsolete', sessionEnded, card => card.kind !== 'review' && card.kind !== 'scope_violation' && !(canGoOn && isTextQuestion(card)))] : []
    }
    case 'scope.blocked':
      return [{ op: 'open', card: scopeCard(session, event.payload.path, event.payload.revision, at, true) }]
    default:
      return []
  }
}

function questionCard(session: Session, requestId: string, questions: Question[], at: number): AttentionItem {
  const first = questions[0]!
  const canClick = questions.length === 1 && !first.multiSelect
  return newCard(session, at, {
    key: `question|${requestId}`, kind: 'decision', requestId, blocking: true, questions,
    title: shorten(oneLine(first.question), 140), body: questions.length > 1 ? `${questions.length} questions` : '',
    whyNow: 'The session stopped and waits for this answer.',
    options: canClick ? optionsFromQuestion(first) : [], paths: findPaths(questions.map(questionText).join('\n')),
    evidence: [{ label: 'Question from Claude', detail: first.question, at }],
  })
}

function planCard(session: Session, requestId: string, plan: string, at: number): AttentionItem {
  return newCard(session, at, {
    key: `plan|${requestId}`, kind: 'decision', requestId, blocking: true, title: 'Review the plan before the work starts', body: plan,
    whyNow: 'The session waits for your OK on its plan. Approve it in Claude, or send changes from here.', paths: findPaths(plan),
    evidence: [{ label: 'Plan from Claude', detail: firstSentence(plan), at }],
  })
}

function stateCards(session: Session, { status, waitingFor, detail }: { status: string; waitingFor?: string; detail?: string }, at: number, isCurrent: boolean): CardChange[] {
  if (!isCurrent) return []
  const permissionOver = close('resolved', 'The prompt is gone', card => card.kind === 'permission')
  if (status !== 'waiting') return [permissionOver]
  if (waitingFor === 'input needed' || waitingFor === undefined || detail?.startsWith('ExitPlanMode')) return []
  return [{ op: 'open', card: newCard(session, at, {
    key: `permission|${session.turnId ?? 'now'}`, kind: 'permission', blocking: true, title: detail ? `Claude wants to use ${shorten(oneLine(detail), 120)}` : `Claude waits: ${waitingFor}`, body: detail ?? '',
    whyNow: 'A permission needs your OK in Claude itself. It cannot be given from here.',
    evidence: [{ label: 'State from Claude', detail: `waiting: ${waitingFor}`, at }],
  }) }]
}

function turnCards(session: Session, reason: string, answer: string, at: number, nextStep?: NextStep): CardChange[] {
  if (reason === 'error' || reason === 'refusal') {
    return [{ op: 'open', card: newCard(session, at, {
      key: `failed|${session.turnId}`, kind: 'stuck', blocking: true, title: reason === 'error' ? 'The last turn ended with an error' : 'The model refused the last turn',
      body: answer, whyNow: 'The session does nothing until you act.', evidence: [{ label: 'Turn result', detail: reason, at }],
    }) }]
  }
  if (reason !== 'answer') return []
  const changes: CardChange[] = [close('obsolete', 'A newer turn ended', card => card.kind === 'decision' && card.requestId === null && card.turnId !== session.turnId)]
  const question = nextStep?.question ?? findClosingQuestion(answer)
  if (question) changes.push({ op: 'open', card: textQuestionCard(session, question, answer, at, nextStep) })
  else if (session.turnChanged > 0) changes.push({ op: 'open', card: reviewCard(session, answer, at) })
  return changes
}

export function textQuestionCard(session: Session, question: string, answer: string, at: number, nextStep?: NextStep): AttentionItem {
  return newCard(session, at, {
    key: `text|${session.turnId}`, kind: 'decision', confidence: 'inferred', title: shorten(question, 140), body: answer,
    whyNow: 'The session ended its turn with a question. It is idle now.', options: optionsFromText(question, answer, nextStep), paths: findPaths(answer),
    evidence: [{ label: 'Last message', detail: firstSentence(answer), at }],
  })
}

function reviewCard(session: Session, answer: string, at: number): AttentionItem {
  const files = Object.keys(session.changedPaths)
  return newCard(session, at, {
    key: 'review', kind: 'review', title: `${files.length} changed ${files.length === 1 ? 'file' : 'files'} ready to look at`, body: answer,
    whyNow: 'The session ended a turn that changed files.', paths: files,
    evidence: files.slice(0, 20).map((path): Evidence => ({ label: 'Changed file', detail: path, at })),
  })
}

export function scopeCard(session: Session, path: string, scopeRevision: number, at: number, wasBlocked: boolean): AttentionItem {
  return newCard(session, at, {
    key: `scope|${scopeRevision}|${path}`, kind: 'scope_violation', blocking: wasBlocked, scopeRevision, paths: [path],
    title: wasBlocked ? `Blocked: a change outside the scope (${path})` : `Changed outside the scope: ${path}`, body: '',
    whyNow: wasBlocked ? 'Claude tried to change this file. The scope rule stopped it.' : 'This file changed, and the approved scope does not include it. Nothing was undone.',
    options: scopeOptions(path), evidence: [{ label: wasBlocked ? 'Blocked file' : 'Changed file', detail: path, at }],
  })
}

export function scopeOptions(target: string, components: string[] = []): DecisionOption[] {
  const base = { recommended: false, risk: 'low' as const, action: 'message' as const, source: 'rules' as const, tradeoff: '' }
  return [
    { ...base, id: 'keep', label: 'Keep the approved scope', recommended: true, rationale: 'Matches what you approved', tradeoff: 'The agent may need another way',
      instruction: `Stay inside the approved scope. Do not change ${target}. Use what already exists. If the task is impossible this way, stop and explain why.` },
    { ...base, id: 'propose', label: 'Ask for a separate proposal', rationale: 'You see the reason before anything changes', tradeoff: 'Takes one more decision',
      instruction: `Continue the work inside the approved scope where possible. Write a separate proposal for ${target}: why it is needed and what it affects. Do not apply it.` },
    { ...base, id: 'expand', label: `Allow ${shorten(target, 40)}`, risk: 'high', action: 'scope', rationale: 'Adds only this to the approved scope', tradeoff: 'More of the system changes',
      instruction: `I approve one addition to the scope: ${target}. Nothing else is added. Keep the change as small as possible.`, expandComponents: components },
  ]
}
