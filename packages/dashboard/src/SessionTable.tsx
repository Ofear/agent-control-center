import { useMemo, useState } from 'react'
import { inFamilies } from '@acc/core'
import { Below } from './Family'
import type { Queued } from './filters'
import { branchText, featureOf, featureText, isAsk, nameOf, placeText, projectText, stateFor } from './labels'
import type { AppState } from './store'
import { Age, StateMark } from './ui'

type Props = { app: AppState; shown: Set<string>; queue: Queued[]; selected: string | null; onSelect: (id: string) => void }
type Column = 'name' | 'state' | 'project' | 'waiting' | 'files' | 'last'
const columns: { id: Column; label: string }[] = [{ id: 'name', label: 'Chat' }, { id: 'state', label: 'State' }, { id: 'project', label: 'Project' }, { id: 'waiting', label: 'Needs you' }, { id: 'files', label: 'Files' }, { id: 'last', label: 'Last active' }]
const rowHeight = 45

/** Draws only the rows that are in view, so 500 sessions stay fast. */
export function SessionTable({ app, shown, queue, selected, onSelect }: Props) {
  const [sort, setSort] = useState<{ by: Column; down: boolean }>({ by: 'last', down: true })
  const [top, setTop] = useState(0)
  const waiting = useMemo(() => { const counts = new Map<string, number>(); for (const { card } of queue) if (isAsk(card)) counts.set(card.sessionId, (counts.get(card.sessionId) ?? 0) + 1); return counts }, [queue])
  const rows = useMemo(() => {
    const valueOf = (session: Parameters<typeof nameOf>[0]): string | number => ({ name: nameOf(session).toLowerCase(), state: stateFor(session, new Set(waiting.keys())).label, project: `${session.projectId} ${featureOf(session)}`, waiting: waiting.get(session.id) ?? 0, files: Object.keys(session.changedPaths).length, last: session.lastEventAt })[sort.by]
    const sorted = [...app.sessions.values()].filter(session => shown.has(session.id)).sort((a, b) => { const [x, y] = [valueOf(a), valueOf(b)]; return (x < y ? -1 : x > y ? 1 : 0) * (sort.down ? -1 : 1) || b.lastEventAt - a.lastEventAt || a.id.localeCompare(b.id) })
    // Families stay together only in the order of time. In another order, the user looks for the value of each chat.
    return sort.by === 'last' ? inFamilies(sorted, app.sessions) : sorted.map(item => ({ item, level: 0 }))
  }, [app.sessions, shown, sort, waiting])
  const asking = useMemo(() => new Set(waiting.keys()), [waiting])
  const first = Math.max(0, Math.floor(top / rowHeight) - 5)
  const visible = rows.slice(first, first + 50)

  return (
    <div className="table" onScroll={event => setTop(event.currentTarget.scrollTop)}>
      <table>
        <thead><tr>{columns.map(column => <th key={column.id} aria-sort={sort.by === column.id ? (sort.down ? 'descending' : 'ascending') : 'none'}><button onClick={() => setSort({ by: column.id, down: sort.by === column.id ? !sort.down : ['last', 'waiting', 'files'].includes(column.id) })}>{column.label} {sort.by === column.id && (sort.down ? '↓' : '↑')}</button></th>)}</tr></thead>
        <tbody>
          <tr style={{ height: first * rowHeight }} />
          {visible.map(({ item: session, level }) => (
            <tr key={session.id} data-session={session.nativeId} className={selected === session.id ? 'on' : ''} onClick={() => onSelect(session.id)}>
              <td style={{ paddingInlineStart: level ? 14 + level * 18 : undefined }}><button className="plain">{level > 0 && <><span className="hint" aria-hidden="true">↳ </span><Below session={session} app={app} /></>}{session.pinned && '★ '}{nameOf(session)}</button>{branchText(session) && <small className="wide">{branchText(session)}</small>}<small className="narrow">{[stateFor(session, asking).label, placeText(session, app.maps)].filter(Boolean).join(' · ')}</small></td>
              <td><StateMark session={session} isAsking={asking.has(session.id)} /></td>
              <td>{projectText(session, app.maps) === 'No project' ? <span className="hint">–</span> : projectText(session, app.maps)}{featureText(session) && <small>{featureText(session)}</small>}</td>
              <td>{waiting.has(session.id) && <em className="count">{waiting.get(session.id)}</em>}</td>
              <td>{Object.keys(session.changedPaths).length || ''}</td>
              <td><Age at={session.lastEventAt} /></td>
            </tr>
          ))}
          <tr style={{ height: Math.max(0, rows.length - first - visible.length) * rowHeight }} />
        </tbody>
      </table>
      {!rows.length && <div className="empty"><h2>No chat fits the filters</h2></div>}
    </div>
  )
}
