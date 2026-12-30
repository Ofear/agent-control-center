import { useEffect, useState } from 'react'
import type { AgentEvent } from '@acc/core'
import type { TranscriptLine } from '@acc/adapters/src/types'
import type { SessionView } from '@acc/service/src/engine'
import { Markdown } from './Markdown'
import { get } from './store'
import { Age, Problem } from './ui'

type Tab = 'files' | 'chat' | 'events'
const tabs: { id: Tab; label: string }[] = [{ id: 'files', label: 'Changed files' }, { id: 'chat', label: 'Conversation' }, { id: 'events', label: 'Activity' }]

export function Details({ session }: { session: SessionView }) {
  const [tab, setTab] = useState<Tab | null>(null)
  return (
    <section className="details">
      <div role="tablist">{tabs.map(item => <button key={item.id} role="tab" aria-selected={tab === item.id} className={tab === item.id ? 'tab on' : 'tab'} onClick={() => setTab(tab === item.id ? null : item.id)}>{item.label}{item.id === 'files' && ` ${Object.keys(session.changedPaths).length}`}</button>)}</div>
      {tab === 'files' && <Files session={session} />}
      {tab === 'chat' && <Chat id={session.id} at={session.lastEventAt} />}
      {tab === 'events' && <Events id={session.id} at={session.lastEventAt} />}
    </section>
  )
}

function useLoaded<T>(path: string, at: number): { data: T | null; error: string } {
  const [state, setState] = useState<{ data: T | null; error: string }>({ data: null, error: '' })
  useEffect(() => {
    let isActive = true
    get<T>(path).then(data => isActive && setState({ data, error: '' }), error => isActive && setState({ data: null, error: error.message }))
    return () => { isActive = false }
  }, [path, at])
  return state
}

function Files({ session }: { session: SessionView }) {
  const [open, setOpen] = useState<string | null>(null)
  const files = Object.entries(session.changedPaths).sort()
  if (!files.length) return <p className="hint">No changed file is known.</p>
  return <ul className="files">{files.map(([path, source]) => <li key={path}><button className="link" onClick={() => setOpen(open === path ? null : path)}>{path}</button> {source === 'inferred' && <span className="hint">found by Git, the session is a guess</span>}{open === path && <Diff id={session.id} path={path} at={session.lastEventAt} />}</li>)}</ul>
}

function Diff({ id, path, at }: { id: string; path: string; at: number }) {
  const { data, error } = useLoaded<{ diff: string }>(`/api/diff?id=${encodeURIComponent(id)}&path=${encodeURIComponent(path)}`, at)
  if (error) return <Problem text={error} />
  return <pre className="diff">{data ? data.diff.split('\n').map((line, index) => <span key={index} className={line.startsWith('+') ? 'plus' : line.startsWith('-') ? 'minus' : ''}>{line}{'\n'}</span>) : 'Loading…'}</pre>
}

function Chat({ id, at }: { id: string; at: number }) {
  const { data, error } = useLoaded<TranscriptLine[]>(`/api/transcript?id=${encodeURIComponent(id)}`, at)
  if (error) return <Problem text={error} />
  if (!data) return <p className="hint">Loading…</p>
  return <ol className="conversation">{data.slice(-60).reverse().map((line, index) => <li key={index} className={line.role}><small>{line.role === 'user' ? 'You' : 'Claude'} · <Age at={line.at} /></small>{line.text && <Markdown text={line.text} />}{line.tools.length > 0 && <small>Used: {line.tools.join(', ')}</small>}</li>)}</ol>
}

const eventNames: Record<AgentEvent['kind'], string> = {
  'session.started': 'Session started', 'session.ended': 'Session ended', 'session.state': 'State', 'turn.started': 'New request', 'turn.completed': 'Turn ended', 'question.asked': 'Question', 'question.closed': 'Question closed', 'plan.proposed': 'Plan', 'file.changed': 'File changed', 'scope.blocked': 'Blocked by the scope', 'scope.warned': 'Outside the scope',
}
function detailOf(event: AgentEvent): string {
  switch (event.kind) {
    case 'session.state': return [event.payload.status, event.payload.waitingFor].filter(Boolean).join(': ')
    case 'turn.started': return event.payload.text.slice(0, 160)
    case 'turn.completed': return event.payload.answer.slice(0, 160)
    case 'question.asked': return event.payload.questions[0]?.question ?? ''
    case 'question.closed': return event.payload.by === 'dashboard' ? 'answered from here' : 'answered in Claude'
    case 'file.changed': case 'scope.blocked': case 'scope.warned': return event.payload.path
    default: return ''
  }
}
function Events({ id, at }: { id: string; at: number }) {
  const { data, error } = useLoaded<AgentEvent[]>(`/api/activity?id=${encodeURIComponent(id)}`, at)
  if (error) return <Problem text={error} />
  if (!data) return <p className="hint">Loading…</p>
  return <ul className="facts-list">{data.map(event => <li key={event.eventId}><span>{eventNames[event.kind]}</span> {detailOf(event)} <Age at={event.occurredAt} /></li>)}{!data.length && <li>No events yet.</li>}</ul>
}
