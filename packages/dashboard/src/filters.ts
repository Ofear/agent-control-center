import type { AttentionItem, Session } from '@acc/core'
import { canTakeAnswer, isOpen, isWaitingForHuman, sortCards, type Priority } from '@acc/core'
import type { SessionView } from '@acc/service/src/engine'
import { featureOf, nameOf, stateFor } from './labels'

export type Filters = { search: string; project: string; feature: string; status: string; surface: string; component: string; days: string; list: '' | 'all' }
export const noFilters: Filters = { search: '', project: '', feature: '', status: '', surface: '', component: '', days: '', list: '' }

/** The normal list is the same as in Claude Desktop, plus everything that runs now. */
export const isInList = (session: SessionView, filters: Filters) => filters.list === 'all' || session.isListed

export function matches(session: SessionView, filters: Filters, now: number, asking: Set<string>): boolean {
  if (!isInList(session, filters)) return false
  if (filters.project && session.projectId !== filters.project) return false
  if (filters.feature && featureOf(session) !== filters.feature) return false
  if (filters.surface && session.surface !== filters.surface) return false
  if (filters.status && stateFor(session, asking).label !== filters.status) return false
  if (filters.component && !session.impacts.some(impact => impact.componentId === filters.component && impact.layer !== 'downstream')) return false
  if (filters.days === 'live' && session.connection !== 'live') return false
  if (Number(filters.days) && now - session.lastEventAt > Number(filters.days) * 86_400_000) return false
  const text = `${nameOf(session)} ${featureOf(session)} ${session.goal} ${session.branch} ${session.tags.join(' ')} ${session.cwd}`.toLowerCase()
  return filters.search.toLowerCase().split(/\s+/).every(word => text.includes(word))
}

export type Queued = { card: AttentionItem; priority: Priority }
export function queueOf(cards: Map<string, AttentionItem>, sessions: Map<string, SessionView>, now: number): Queued[] {
  return sortCards([...cards.values()].filter(card => isWaitingForHuman(card, now)), sessions as Map<string, Session>, now)
}

/** The card to open next. After an answer the open card is not in the line any more, and new cards can be at the top. So the old line tells what came after it. */
export function nextCard(line: AttentionItem[], openId: string | null, oldLine: string[], by: number): AttentionItem | undefined {
  const at = line.findIndex(card => card.id === openId)
  if (at >= 0) return line[(at + by + line.length) % line.length]
  const oldAt = oldLine.indexOf(openId ?? '')
  const following = oldAt < 0 ? [] : by > 0 ? oldLine.slice(oldAt + 1) : oldLine.slice(0, oldAt).reverse()
  const next = following.map(id => line.find(card => card.id === id)).find(Boolean)
  return next ?? (by > 0 ? line[0] : line.at(-1))
}

/** Cards that ask exactly the same thing with the same choices. */
export function sameQuestions(card: AttentionItem, cards: Map<string, AttentionItem>, sessions: Map<string, SessionView>): AttentionItem[] {
  if (!card.options.length || !['decision'].includes(card.kind)) return []
  const mark = (item: AttentionItem) => JSON.stringify([item.kind, item.title, item.questions, item.options.map(option => option.instruction)])
  const canAnswer = (item: AttentionItem) => { const session = sessions.get(item.sessionId); return session !== undefined && canTakeAnswer(session, item) }
  return [...cards.values()].filter(other => other.id !== card.id && isOpen(other) && other.projectId === card.projectId && canAnswer(other) && mark(other) === mark(card))
}
