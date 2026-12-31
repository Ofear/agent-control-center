import type { AttentionItem, AttentionKind, Session } from './types'

const baseScore: Record<AttentionKind, number> = {
  security: 100, scope_violation: 80, permission: 70, decision: 66, conflict: 60, stuck: 50, review: 30, merge: 26, awareness: 10,
}
const kindReason: Record<AttentionKind, string> = {
  security: 'security risk', scope_violation: 'outside the scope', permission: 'needs permission', decision: 'needs a decision', conflict: 'two sessions collide',
  stuck: 'may be stuck', review: 'ready to review', merge: 'ready to merge', awareness: 'for your information',
}

export const kindNames: Record<AttentionKind, string> = {
  security: 'Security', scope_violation: 'Outside the scope', permission: 'Permission', decision: 'Decision', conflict: 'Conflict',
  stuck: 'Maybe stuck', review: 'Review', merge: 'Merge', awareness: 'For your information',
}

export type Priority = { score: number; reasons: string[] }

/** The reasons are for the user. The score only decides between cards of the same time, see sortCards. */
export function priorityOf(card: AttentionItem, session: Session | undefined, now: number): Priority {
  const kind = card.scopeNote ? 'scope_violation' : card.kind
  const reasons = [kindReason[kind]]
  let score = baseScore[kind]
  if (card.blocking) { score += 12; reasons.push('work is stopped') }
  if (card.relatedSessions.length) { score += Math.min(12, card.relatedSessions.length * 4); reasons.push(`touches ${card.relatedSessions.length} other sessions`) }
  if (session?.pinned) { score += 10; reasons.push('pinned') }
  if (card.confidence === 'inferred') score -= 6
  if (now - card.createdAt >= 30 * 60_000) reasons.push(`waits ${formatAge(now - card.createdAt)}`)
  return { score, reasons }
}

export function formatAge(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes} min`
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h`
  return `${Math.floor(minutes / 1440)} d`
}

const openStates = new Set(['new', 'presented', 'deferred', 'sending', 'acknowledged', 'failed', 'uncertain'])
/** Cards that ask the user for something. The others are results to look at. */
export const isAsk = (card: AttentionItem) => !['review', 'merge', 'awareness'].includes(card.scopeNote ? 'scope_violation' : card.kind)

export function isQuietTime(from: string, to: string, at = new Date()): boolean {
  if (!from || !to) return false
  const time = at.toTimeString().slice(0, 5)
  return from <= to ? time >= from && time < to : time >= from || time < to
}

export const isOpen = (card: AttentionItem) => openStates.has(card.state)
export const isWaitingForHuman = (card: AttentionItem, now: number) => isOpen(card) && card.state !== 'sending' && card.state !== 'acknowledged' && (card.snoozedUntil ?? 0) <= now

export const isDanger = (card: AttentionItem) => card.scopeNote !== '' || card.kind === 'security' || card.kind === 'scope_violation'

/** Danger comes first. Then the newest question. It is the time that the card shows, so the user sees the order. */
export function sortCards(cards: AttentionItem[], sessions: Map<string, Session>, now: number): { card: AttentionItem; priority: Priority }[] {
  return cards
    .map(card => ({ card, priority: priorityOf(card, sessions.get(card.sessionId), now) }))
    .sort((a, b) => Number(isDanger(b.card)) - Number(isDanger(a.card)) || b.card.createdAt - a.card.createdAt || b.priority.score - a.priority.score || a.card.id.localeCompare(b.card.id))
}
