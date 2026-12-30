import { useState } from 'react'
import type { Scope, ScopeMode } from '@acc/core'
import type { SessionView } from '@acc/service/src/engine'
import { componentKinds } from './labels'
import { get, post, type AppState } from './store'
import { Age, Problem, Section } from './ui'

const modes: { id: ScopeMode; label: string; note: string }[] = [
  { id: 'off', label: 'Off', note: 'No rule.' },
  { id: 'warn', label: 'Warn me', note: 'Nothing is blocked. You get a card.' },
  { id: 'enforce', label: 'Block', note: 'File edits outside the scope are blocked. Shell commands that can change files ask for your OK in Claude.' },
]
const lines = (text: string) => text.split('\n').map(line => line.trim()).filter(Boolean)

export function ScopeEditor({ session, app }: { session: SessionView; app: AppState }) {
  const [isOpen, setOpen] = useState(false)
  const [history, setHistory] = useState<Scope[] | null>(null)
  const scope = session.scope
  const names = new Map(app.maps.get(session.projectId)?.components.map(component => [component.id, component.label]))
  const list = (ids: string[], paths: string[]) => [...ids.map(id => names.get(id) ?? 'a removed part'), ...paths].join(', ')
  return (
    <Section title="Approved scope" note={<button className="link" onClick={() => setOpen(!isOpen)}>{isOpen ? 'Close' : scope ? 'Change' : 'Set a scope'}</button>}>
      {!isOpen && (scope && scope.mode !== 'off' ? <>
        {(scope.included.length > 0 || scope.includedPaths.length > 0) && <p>Only: {list(scope.included, scope.includedPaths)}</p>}
        {(scope.excluded.length > 0 || scope.excludedPaths.length > 0) && <p>Never: {list(scope.excluded, scope.excludedPaths)}</p>}
        {scope.exemptions.length > 0 && <p>Exceptions: {scope.exemptions.join(', ')}</p>}
        <p className="hint">Version {scope.revision}, <Age at={scope.approvedAt} />. {scope.note} <button className="link" onClick={() => (history ? setHistory(null) : void get<Scope[]>(`/api/scope-history?id=${encodeURIComponent(session.id)}`).then(setHistory))}>{history ? 'Hide history' : 'History'}</button></p>
        {history && <ul className="facts-list">{history.map(item => <li key={item.revision}><span>Version {item.revision}</span> {modes.find(mode => mode.id === item.mode)?.label}. {item.note} <Age at={item.approvedAt} /></li>)}</ul>}
      </> : <p className="hint">No scope is set. The session can change every part.</p>)}
      {isOpen && <Editor session={session} app={app} onDone={() => { setOpen(false); setHistory(null) }} />}
    </Section>
  )
}

function Editor({ session, app, onDone }: { session: SessionView; app: AppState; onDone: () => void }) {
  const old = session.scope
  const components = app.maps.get(session.projectId)?.components ?? []
  const [choice, setChoice] = useState<Record<string, string>>(Object.fromEntries([...(old?.included ?? []).map(id => [id, 'in']), ...(old?.excluded ?? []).map(id => [id, 'out'])]))
  const [mode, setMode] = useState<ScopeMode>(old && old.mode !== 'off' ? old.mode : 'warn')
  const [paths, setPaths] = useState({ in: (old?.includedPaths ?? []).join('\n'), out: (old?.excludedPaths ?? []).join('\n'), except: (old?.exemptions ?? []).join('\n') })
  const [note, setNote] = useState('')
  const [problem, setProblem] = useState('')
  const picked = (value: string) => Object.keys(choice).filter(id => choice[id] === value)
  const removed = Object.keys(choice).filter(id => !components.some(component => component.id === id)).map(id => ({ id, label: (old?.patterns[id] ?? []).join(', '), note: 'Not on the map any more' }))
  const rows = [...components.map(component => ({ id: component.id, label: component.label, note: componentKinds[component.kind] })), ...removed]
  const save = async () => {
    try {
      await post('/api/scope', { sessionId: session.id, included: picked('in'), excluded: picked('out'), includedPaths: lines(paths.in), excludedPaths: lines(paths.out), exemptions: lines(paths.except), mode, note })
      onDone()
    } catch (error) { setProblem((error as Error).message) }
  }
  return (
    <div className="form scope">
      <p className="hint">Your request: "{(old?.originalText ?? session.goal).slice(0, 240)}"</p>
      <div className="modes" role="radiogroup" aria-label="Rule">{modes.map(item => <label key={item.id}><input type="radio" name="mode" checked={mode === item.id} onChange={() => setMode(item.id)} /><span><b>{item.label}</b><small>{item.note}</small></span></label>)}</div>
      {!session.capabilities.guard && mode === 'enforce' && <p className="hint">This session does not run the Claude mod, so nothing can be blocked in it.</p>}
      {rows.length > 0 && <table className="parts"><thead><tr><th>Part</th><th>Allow</th><th>Never</th><th>No rule</th></tr></thead><tbody>{rows.map(component => (
        <tr key={component.id}><td>{component.label}<small>{component.note}</small></td>{['in', 'out', ''].map(value => <td key={value}><input type="radio" name={component.id} aria-label={`${component.label}: ${value === 'in' ? 'allow' : value === 'out' ? 'never' : 'no rule'}`} checked={(choice[component.id] ?? '') === value} onChange={() => setChoice({ ...choice, [component.id]: value })} /></td>)}</tr>
      ))}</tbody></table>}
      <p className="hint">When you allow at least one part, all other parts are outside the scope.</p>
      <label>Allowed folders or files, one per line<textarea rows={2} value={paths.in} placeholder="web/profile/**" onChange={event => setPaths({ ...paths, in: event.target.value })} /></label>
      <label>Never these<textarea rows={2} value={paths.out} placeholder="server/schema/**" onChange={event => setPaths({ ...paths, out: event.target.value })} /></label>
      <label>Exceptions that are always OK<textarea rows={2} value={paths.except} placeholder="tests/ui/**" onChange={event => setPaths({ ...paths, except: event.target.value })} /></label>
      <label>Note<input type="text" value={note} placeholder="Why this scope" onChange={event => setNote(event.target.value)} /></label>
      <Problem text={problem} />
      <div className="small-actions"><button className="button strong" onClick={save}>Approve this scope</button><button className="button" onClick={onDone}>Cancel</button></div>
    </div>
  )
}
