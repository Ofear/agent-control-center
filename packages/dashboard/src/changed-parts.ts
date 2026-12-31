import type { ProjectComponent } from '@acc/core'
import type { ProjectMap, SessionView } from '@acc/service/src/engine'

export type ChatWork = { session: SessionView; changed: string[]; planned: string[]; isOut: boolean }
/** One part of the project that the chats change now. The part is null for files that belong to no part. */
export type ChangedPart = { id: string; component: ProjectComponent | null; chats: ChatWork[]; sameFiles: string[]; usedBy: string[]; isOut: boolean }

const otherFiles = 'unclassified'

/** The parts that change now. What needs care comes first: outside the scope, the same file in two chats, then parts with many chats. */
export function changedParts(map: ProjectMap, sessions: SessionView[]): ChangedPart[] {
  const parts = [...map.components.map(component => component.id), otherFiles].flatMap(id => {
    const chats = sessions.flatMap(session => workOf(session, id) ?? [])
    if (!chats.length) return []
    const component = map.components.find(item => item.id === id) ?? null
    return [{ id, component, chats: chats.sort((a, b) => b.changed.length - a.changed.length), sameFiles: sameFilesOf(chats), usedBy: [] as string[], isOut: chats.some(chat => chat.isOut) }]
  })
  const touched = new Set(parts.map(part => part.id))
  const labels = new Map(map.components.map(component => [component.id, component.label]))
  for (const part of parts) part.usedBy = [...new Set(map.edges.filter(edge => edge.to === part.id && !touched.has(edge.from)).map(edge => labels.get(edge.from) ?? ''))].filter(Boolean)
  /** Files outside of all parts come last, but not when they need care. */
  const care = ({ component, isOut, sameFiles, chats }: ChangedPart) => {
    if (isOut || sameFiles.length) return Number(isOut) * 1000 + Number(sameFiles.length > 0) * 500 + chats.length
    return component ? chats.length : 0
  }
  return parts.sort((a, b) => care(b) - care(a) || filesOf(b).length - filesOf(a).length)
}

function workOf(session: SessionView, partId: string): ChatWork | null {
  const impacts = session.impacts.filter(impact => impact.componentId === partId && impact.layer !== 'downstream')
  if (!impacts.length) return null
  const pathsOf = (layer: string) => impacts.filter(impact => impact.layer === layer).flatMap(impact => impact.paths)
  return { session, changed: pathsOf('actual'), planned: pathsOf('planned'), isOut: impacts.some(impact => impact.outOfScope) }
}

function sameFilesOf(chats: ChatWork[]): string[] {
  const count = new Map<string, number>()
  for (const chat of chats) for (const path of new Set([...chat.changed, ...chat.planned])) count.set(path, (count.get(path) ?? 0) + 1)
  return [...count].filter(([, users]) => users > 1).map(([path]) => path)
}

export const filesOf = (part: ChangedPart) => [...new Set(part.chats.flatMap(chat => [...chat.changed, ...chat.planned]))]
