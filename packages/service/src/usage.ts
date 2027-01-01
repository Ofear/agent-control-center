import { nameOf, parentsOf, type CostLine, type CostView, type Session } from '@acc/core'
import type { Engine } from './engine'
import { isHomeOrAbove } from './git'

const other = 'Other chats and scripts'

/** The day in the time of this computer, for example "2027-01-31". */
export const dayOf = (at: number): string => { const date = new Date(at); return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0')).join('-') }

/** Counts days, not hours: a day has 23 or 25 hours when the clock changes. */
function dayBefore(now: number, days: number): Date {
  const date = new Date(now)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - days)
}

/** The start of the first day, so that the first bar is a whole day too. */
export function startOfDays(days: number, now: number): number {
  return dayBefore(now, days - 1).getTime()
}

/** What all chats cost in the last days: for each day, each project, and each family of chats. */
export async function costView(engine: Engine, days: number, now = Date.now()): Promise<CostView> {
  const since = startOfDays(days, now)
  const perDay = new Map(Array.from({ length: days }, (_, index) => [dayOf(dayBefore(now, days - 1 - index).getTime()), 0]))
  const projects = new Map<string, CostLine>()
  const families = new Map<string, CostLine>()
  const chatsOf = new Map<CostLine, Set<string>>()
  const add = (lines: Map<string, CostLine>, id: string, name: string, cost: number, chat: string) => {
    const line = lines.get(id) ?? { id, name, cost: 0, chats: 0 }
    const seen = chatsOf.get(line) ?? chatsOf.set(line, new Set()).get(line)!
    seen.add(chat)
    lines.set(id, Object.assign(line, { cost: line.cost + cost, chats: seen.size }))
  }
  let isPartial = false
  for (const { nativeId, at, cost } of await engine.adapter.costs(since)) {
    const session: Session | undefined = engine.sessions.get(engine.idOf(nativeId))
    if (cost === null) { isPartial = true; continue }
    const day = dayOf(at)
    perDay.set(day, (perDay.get(day) ?? 0) + cost)
    const project = session && engine.projects.get(session.projectId)
    // The home folder and the folders above it are all "No project".
    add(projects, project ? (isHomeOrAbove(project.id) ? 'none' : project.id) : '', project?.label ?? other, cost, nativeId)
    const head = session && (parentsOf(session, engine.sessions).at(-1) ?? session)
    add(families, head?.id ?? '', head ? nameOf(head) : other, cost, nativeId)
  }
  const mostFirst = (lines: Map<string, CostLine>) => [...lines.values()].sort((a, b) => b.cost - a.cost)
  return { days: [...perDay].map(([day, cost]) => ({ day, cost })), total: [...perDay.values()].reduce((sum, cost) => sum + cost, 0), isPartial, projects: mostFirst(projects), families: mostFirst(families) }
}
