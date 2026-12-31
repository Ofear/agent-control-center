import { createHash, randomUUID } from 'node:crypto'
import { isOpen, redact, shorten, type Action, type ActionPayload, type AnswerValue, type AttentionItem, type Question, type Session } from '@acc/core'
import { outsideOf, type Engine } from './engine'

export type SubmitInput = { sessionId: string; cardId?: string; revision?: number; optionId?: string; text?: string; answers?: Record<string, string>; key: string; confirmed?: boolean }
export type SubmitResult = { ok: true; action: Action } | { ok: false; code: 'stale' | 'unsupported' | 'busy' | 'confirm' | 'invalid'; message: string }
export type BridgeResult = { id: string; ok: boolean; error: string }

const answerTimeout = 20_000
const waitTimeout = 30_000
const refuse = (code: Extract<SubmitResult, { ok: false }>['code'], message: string): SubmitResult => ({ ok: false, code, message })

/**
 * Sends one answer to one session, one time.
 * queued -> sending (the mod took it) -> acknowledged (Claude accepted it) -> resolved (new work was seen).
 * When it is not clear what happened, the action becomes "uncertain" and is never sent again by itself.
 */
export class ActionRouter {
  readonly actions = new Map<string, Action>()

  constructor(private readonly engine: Engine) {
    for (const action of engine.db.all<Action>('actions')) this.actions.set(action.id, action)
    for (const action of this.actions.values()) {
      if (action.status === 'queued') this.fail(action, 'The dashboard was closed before this was sent. It was not delivered.')
      if (action.status === 'sending') this.markUncertain(action)
    }
    engine.on('event', (event, sessionId: string) => this.watchProgress(event, sessionId))
    engine.on('forget', (sessionId: string) => { for (const action of [...this.actions.values()]) if (action.sessionId === sessionId) this.actions.delete(action.id) })
  }

  private save(action: Action) {
    this.actions.set(action.id, action)
    this.engine.db.put('actions', action.id, redact(action))
    this.engine.send({ type: 'action', value: action })
    return action
  }

  submit(input: SubmitInput): SubmitResult {
    const known = this.actions.get(input.key)
    if (known) return { ok: true, action: known }
    const session = this.engine.sessions.get(input.sessionId)
    if (!session) return refuse('invalid', 'This session is not known.')
    const card = input.cardId ? this.engine.cards.get(input.cardId) : undefined
    if (input.cardId && (!card || card.sessionId !== session.id)) return refuse('invalid', 'This card is not known.')
    const problem = this.findProblem(session, card, input)
    if (problem) return problem

    const option = card?.options.find(item => item.id === input.optionId)
    if (input.optionId && !option) return refuse('invalid', 'This choice is not on the card any more.')
    const text = (input.text ?? option?.instruction ?? '').trim()
    const isAnswerOption = option?.action === 'answer' || (card?.requestId != null)
    const payload = makePayload(session, card, isAnswerOption, text, input.answers)
    if (!payload) return refuse('invalid', 'The answer is empty or not complete.')
    if (option?.risk === 'high' && !input.confirmed) return refuse('confirm', `This can change a lot: ${option.instruction}`)
    if (option?.action === 'scope' && card) {
      this.engine.expandScope(card, option.expandComponents ?? [])
      this.engine.updateCard(card.id, { scopeRevision: this.engine.scopes.get(session.id)?.revision ?? 0 })
      if (payload.type === 'plan_feedback') {
        this.engine.updateCard(card.id, { stateNote: 'The scope is larger now. Approve the plan in Claude to start the work.' })
        return refuse('unsupported', 'The scope is larger now. Approve the plan in Claude itself.')
      }
    }
    const action = this.save({
      id: input.key, sessionId: session.id, attentionId: card?.id ?? null, revision: card?.revision ?? 0, scopeRevision: this.engine.scopes.get(session.id)?.revision ?? 0, payload,
      payloadHash: createHash('sha256').update(JSON.stringify(payload)).digest('hex'), optionId: option?.id ?? null, label: option?.label ?? shorten(text || Object.values(input.answers ?? {}).join(', '), 60), status: 'queued', takenBy: null, error: '', createdAt: Date.now(), sentAt: null, acknowledgedAt: null, resolvedAt: null,
    })
    if (card) this.engine.updateCard(card.id, { state: 'sending', stateNote: 'Sending' })
    this.engine.db.audit('answer', session.id, redact(`${card ? card.title + ' -> ' : ''}${action.label}`))
    return { ok: true, action }
  }

  private findProblem(session: Session, card: AttentionItem | undefined, input: SubmitInput): SubmitResult | null {
    if (card) {
      if (!isOpen(card)) return refuse('stale', `This card is closed: ${card.stateNote || card.state}`)
      if (card.state === 'acknowledged') return refuse('stale', 'Claude already has an answer to this.')
      if (card.revision !== input.revision) return refuse('stale', 'The card changed while you looked at it. Read it again.')
      if (card.scopeRevision !== (this.engine.scopes.get(session.id)?.revision ?? 0) && ['decision', 'scope_violation'].includes(card.kind)) return refuse('stale', 'The scope changed while you looked at this card.')
      if (card.requestId === null && card.kind === 'decision' && card.turnId !== session.turnId) return refuse('stale', 'The session already moved on.')
    }
    if (!session.capabilities.reply || !this.engine.isBridgeLive(session)) return refuse('unsupported', session.capabilities.reply ? 'The session is not connected now.' : session.capabilities.why)
    const open = [...this.actions.values()].find(action => action.sessionId === session.id && ['queued', 'sending'].includes(action.status))
    if (open) return refuse('busy', 'Another answer is on its way to this session. Wait for its result.')
    return null
  }

  /** One contact from the mod. Gives back the actions that it must run now. */
  exchange(session: Session, bootId: number, results: BridgeResult[], received: string[], open: string[]): Action[] {
    for (const result of results) this.takeResult(result)
    const mine = [...this.actions.values()].filter(action => action.sessionId === session.id)
    for (const action of mine) {
      if (action.status === 'sending' && action.takenBy === bootId && !received.includes(action.id) && !results.some(result => result.id === action.id)) this.fail(action, 'Claude did not get this message. Nothing was sent. You can try again.')
    }
    const isForThis = ({ payload }: Action) => payload.type === 'message' || open.includes(payload.requestId)
    return mine.filter(action => action.status === 'queued' && isForThis(action)).map(action => this.save({ ...action, status: 'sending', takenBy: bootId, sentAt: Date.now() }))
  }

  private takeResult(result: BridgeResult) {
    const action = this.actions.get(result.id)
    if (!action || action.status === 'resolved' || action.status === 'queued') return
    if (!result.ok) return this.fail(action, result.error.startsWith('stale') ? (action.payload.type === 'message' ? 'Not sent: the session already moved on.' : 'Not sent: the question was already closed.') : `Claude refused it: ${result.error}`)
    if (action.status === 'acknowledged') return
    this.save({ ...action, status: 'acknowledged', acknowledgedAt: Date.now(), error: '' })
    if (action.attentionId) this.changeOpenCard(action.attentionId, { state: 'acknowledged', stateNote: 'Claude accepted the answer' })
  }

  /** New work after the answer proves that the session continued. */
  private watchProgress(event: { kind: string; source?: string; occurredAt: number; payload: any }, sessionId: string) {
    if (event.kind === 'session.ended') return this.failUnread(sessionId, event.occurredAt)
    if (event.kind !== 'turn.started' && event.kind !== 'question.closed') return
    for (const action of this.actions.values()) {
      const isTooLate = action.status === 'queued' && action.payload.type !== 'message' && event.kind === 'question.closed' && event.payload.requestId === action.payload.requestId
      if (action.sessionId === sessionId && isTooLate) this.fail(action, 'Not sent: the question was already closed.')
      if (action.sessionId !== sessionId || !['sending', 'acknowledged', 'uncertain'].includes(action.status)) continue
      const isOlder = event.source === 'claude-transcript' && event.occurredAt < action.createdAt
      if (isOlder) continue
      const isProof = action.payload.type === 'message' ? event.kind === 'turn.started' && event.payload.text.trim() === redact(action.payload.text.slice(0, 20_000)).trim() : event.kind === 'question.closed' && event.payload.by === 'dashboard' && event.payload.requestId === action.payload.requestId
      if (!isProof) continue
      this.save({ ...action, status: 'resolved', acknowledgedAt: action.acknowledgedAt ?? Date.now(), resolvedAt: Date.now(), error: '' })
      const card = action.attentionId ? this.engine.cards.get(action.attentionId) : undefined
      if (!card) continue
      this.engine.updateCard(card.id, { state: 'resolved', stateNote: `You answered: ${action.label}` })
      if (action.optionId === 'keep' || action.optionId === 'propose') this.engine.dropPlans(sessionId, outsideOf(card))
    }
  }

  /** Claude took the message, but the session ended before a turn started with it. */
  private failUnread(sessionId: string, endedAt: number) {
    for (const action of this.actions.values()) if (action.sessionId === sessionId && action.status === 'acknowledged' && action.payload.type === 'message' && action.createdAt <= endedAt) this.fail(action, 'The session ended before it read this message.')
  }

  forgetActions(time: number) {
    for (const action of [...this.actions.values()]) {
      if (action.createdAt >= time) continue
      this.actions.delete(action.id)
      this.engine.db.remove('actions', action.id)
    }
  }

  checkTimeouts(now = Date.now()) {
    for (const action of this.actions.values()) {
      if (action.status === 'queued' && now - action.createdAt > waitTimeout) this.fail(action, 'The session did not ask for messages. Nothing was sent.')
      if (action.status === 'sending' && now - action.sentAt! > answerTimeout) this.markUncertain(action)
    }
  }

  private markUncertain(action: Action) {
    this.save({ ...action, status: 'uncertain', error: 'No clear answer from Claude. It may have arrived. Open the session and look before you send it again.' })
    if (action.attentionId) this.changeOpenCard(action.attentionId, { state: 'uncertain', stateNote: 'It is not clear if Claude got the answer' })
  }

  private fail(action: Action, error: string) {
    this.save({ ...action, status: 'failed', error })
    if (action.attentionId) this.changeOpenCard(action.attentionId, { state: 'failed', stateNote: error })
  }

  private changeOpenCard(id: string, change: Partial<AttentionItem>) {
    const card = this.engine.cards.get(id)
    if (card && isOpen(card)) this.engine.updateCard(id, change)
  }
}

function toValue(question: Question, text: string): AnswerValue {
  const labels = question.options.map(option => option.label)
  const whole = labels.indexOf(text)
  if (whole >= 0) return { options: [whole], text }
  const places = question.multiSelect ? text.split(', ').map(label => labels.indexOf(label)) : [-1]
  return { options: places.includes(-1) ? null : places, text }
}

function makePayload(session: Session, card: AttentionItem | undefined, isAnswer: boolean, text: string, answers?: Record<string, string>): ActionPayload | null {
  if (card?.requestId && isAnswer) {
    if (card.questions.length === 0) return text ? { type: 'plan_feedback', requestId: card.requestId, text } : null
    const complete = answers ?? Object.fromEntries(card.questions.map(question => [question.question, text]))
    const isComplete = card.questions.every(question => complete[question.question]?.trim())
    return isComplete ? { type: 'answer', requestId: card.requestId, answers: complete, values: card.questions.map(question => toValue(question, complete[question.question]!)) } : null
  }
  if (!text) return null
  const mustBeSameTurn = card?.kind === 'decision'
  return { type: 'message', text, expectedTurnId: mustBeSameTurn ? session.turnId : null }
}
