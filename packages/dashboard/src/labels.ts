import type { AttentionItem, AttentionKind, ComponentKind, Session } from '@acc/core'

export type Tone = 'run' | 'wait' | 'alert' | 'review' | 'merge' | 'calm' | 'danger'

export const kindLabels: Record<AttentionKind, { label: string; tone: Tone }> = {
  security: { label: 'Security', tone: 'danger' },
  scope_violation: { label: 'Outside the scope', tone: 'danger' },
  permission: { label: 'Permission', tone: 'alert' },
  decision: { label: 'Decision', tone: 'alert' },
  conflict: { label: 'Conflict', tone: 'alert' },
  stuck: { label: 'Maybe stuck', tone: 'alert' },
  review: { label: 'Review', tone: 'review' },
  merge: { label: 'Merge', tone: 'merge' },
  awareness: { label: 'For your information', tone: 'wait' },
}

export const markOf = (card: AttentionItem) => kindLabels[card.scopeNote ? 'scope_violation' : card.kind]

export function stateOf(session: Session): { label: string; tone: Tone } {
  if (session.isDone) return { label: 'Done', tone: 'calm' }
  if (session.execution === 'stopped') return { label: 'Not running', tone: 'calm' }
  if (session.connection === 'disconnected') return { label: 'Connection lost', tone: 'wait' }
  switch (session.execution) {
    case 'running': return { label: 'Running', tone: 'run' }
    case 'blocked': return { label: 'Waits for you', tone: 'alert' }
    case 'waiting_external': return { label: 'Waits for others', tone: 'wait' }
    case 'idle': return { label: 'Idle', tone: 'calm' }
    case 'failed': return { label: 'Error', tone: 'alert' }
    default: return { label: 'Unknown', tone: 'calm' }
  }
}

/** A chat with an open question waits for you, also when Claude itself says "idle". */
export const stateFor = (session: Session, asking: Set<string>) => (asking.has(session.id) ? { label: 'Waits for you', tone: 'alert' as Tone } : stateOf(session))

export const cardStates: Record<AttentionItem['state'], string> = {
  new: 'New', presented: 'Open', deferred: 'Later', sending: 'Sending…', acknowledged: 'Claude accepted it', resolved: 'Done', failed: 'Not sent', uncertain: 'Not clear', obsolete: 'Not needed any more',
}
export const componentKinds: Record<ComponentKind, string> = {
  frontend: 'Frontend', backend: 'Backend', database: 'Database', rag: 'RAG / search', agents: 'AI agents', voice: 'Voice', integration: 'Integrations', auth: 'Sign-in and security', infra: 'Infrastructure', tests: 'Tests', shared: 'Shared code', docs: 'Documents', other: 'Other',
}
export const surfaces = { desktop: 'Desktop', cli: 'Terminal', sdk: 'SDK', unknown: 'Claude' } as const
export const nameOf = (session: Session) => session.titleOverride ?? session.title
export const featureOf = (session: Session) => session.featureOverride ?? session.feature

/** Names that tell nothing are left out. */
export const featureText = (session: Session) => (featureOf(session) === 'General' ? '' : featureOf(session))
export const branchText = (session: Session) => (['HEAD', 'main', 'master', 'develop'].includes(session.branch) ? '' : session.branch)
export const projectText = (session: Session, maps: Map<string, { project: { label: string } }>) => maps.get(session.projectId)?.project.label ?? ''
export const placeText = (session: Session, maps: Map<string, { project: { label: string } }>) => [projectText(session, maps), featureText(session)].filter(text => text && text !== 'No project').join(' · ')

/** The first request. A plain command such as "/model" tells nothing. */
export const goalText = (session: Session) => (/^\/\S*$/.test(session.goal.trim()) ? '' : session.goal)

/** These cards need an answer. The other cards are only something to look at. */
export const isAsk = (card: AttentionItem) => !['review', 'merge', 'awareness'].includes(card.scopeNote ? 'scope_violation' : card.kind)
