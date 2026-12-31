import { useEffect, useState } from 'react'
import type { AppState } from './store'
import { get, post, saveExport, setState } from './store'
import { isPhone, isTouch } from './device'
import { PhoneSettings } from './PhoneSettings'
import { Age, Problem, Section } from './ui'

export function SettingsPanel({ app, onClose }: { app: AppState; onClose: () => void }) {
  const [problem, setProblem] = useState('')
  const { settings } = app
  const save = (change: object) => post('/api/settings', change).then(() => setProblem(''), error => setProblem(error.message))
  const askNotifications = async (on: boolean) => {
    if (on && (await Notification.requestPermission()) !== 'granted') return setProblem('The browser does not allow messages from this page.')
    void save({ notifications: on })
  }
  return (
    <div className="cover" onClick={event => { if (event.target === event.currentTarget) onClose() }}>
      <div className="panel" role="dialog" aria-modal="true" aria-label="Settings">
        <div className="line"><h2>Settings</h2><button className="button" onClick={onClose} autoFocus>Close</button></div>
        <Problem text={problem} />
        <Section title="Connections"><ul className="facts-list">{app.status.health.map(item => <li key={item.id}><span>{item.ok ? '✓' : '⚠'} {item.label}</span> {item.detail}</li>)}<li><span>Last update</span> <Age at={app.status.lastSync} /></li></ul></Section>
        <PhoneSettings />
        {app.mode === 'real' && <Bridge app={app} onProblem={setProblem} />}
        {app.mode === 'real' && <Folders app={app} onSave={roots => save({ approvedRoots: roots })} />}
        <Section title="Attention">
          <label className="field">Open a card by itself<select value={settings.autoOpen} onChange={event => save({ autoOpen: event.target.value })}><option value="off">Never</option><option value="urgent">When work is stopped</option><option value="all">For every card</option></select></label>
          {!isPhone && <label className="field">Show system messages<input type="checkbox" checked={settings.notifications} onChange={event => askNotifications(event.target.checked)} /></label>}
          <label className="field">Quiet from<input type="time" defaultValue={settings.quietFrom} onBlur={event => save({ quietFrom: event.target.value })} /> to <input type="time" defaultValue={settings.quietTo} onBlur={event => save({ quietTo: event.target.value })} aria-label="Quiet to" /></label>
          <NumberField label="Make a card after this many quiet minutes" value={settings.stuckMinutes} onSave={stuckMinutes => save({ stuckMinutes })} />
        </Section>
        <Section title="GitHub"><label className="field">Look every 3 minutes for the pull request of each running branch<input type="checkbox" checked={settings.githubLinks} onChange={event => save({ githubLinks: event.target.checked })} /></label><p className="hint">When you open a chat, its pull requests always get their state from GitHub, through the "gh" program and your login.</p></Section>
        <Section title="Briefings">
          <label className="field">Write a short briefing for each chat that waits<input type="checkbox" checked={settings.briefings} onChange={event => save({ briefings: event.target.checked })} /></label>
          <p className="hint">What was done, what the agent needs from you, and what each answer does. The end of the chat goes to a small Claude model with your own account. The first 8 cards get it before you look, the others when you open them.</p>
        </Section>
        <Section title="AI summaries">
          <p className="hint">Off by default. When on, the last request and answer of each turn go to a small Claude model with your own account.</p>
          <details><summary>Turn it on for a project</summary>{[...app.maps.values()].map(({ project }) => <label key={project.id} className="field">{project.label}<input type="checkbox" checked={project.aiSummaries} onChange={event => post('/api/project', { id: project.id, aiSummaries: event.target.checked }).catch(error => setProblem(error.message))} /></label>)}</details>
          <NumberField label="Most briefings and summaries made before you look, in one hour" value={settings.aiSummariesPerHour} onSave={aiSummariesPerHour => save({ aiSummariesPerHour })} />
        </Section>
        <Section title="Data">
          <NumberField label="Keep old events and closed points for this many days" value={settings.retentionDays} onSave={retentionDays => save({ retentionDays })} />
          <p><button className="link" onClick={() => void saveExport()}>Save all data as a file</button></p>
        </Section>
        <Audit />
        <p className="hint">Version {app.version}.{!isTouch && ' Keys: J and K move, 1 to 9 choose, S later, O open in Claude, F one by one, / search, Esc close.'}</p>
      </div>
    </div>
  )
}

function Bridge({ app, onProblem }: { app: AppState; onProblem: (text: string) => void }) {
  const { bridge } = app
  const run = (what: 'install' | 'remove') => post<AppState['bridge']>(`/api/bridge/${what}`).then(state => setState({ bridge: state }), error => onProblem(error.message))
  return (
    <Section title="Claude mod">
      <p>The mod is a small add-on for Claude Code. It shows questions here, brings your answers back, and blocks edits outside a scope. Without it, sessions are read-only.</p>
      {bridge.isPlugin ? <p><b>Installed as a Claude plugin.</b> Claude updates and removes it on its Plugins page. To close this page, type <code>/control-center stop</code> in a chat.</p> : bridge.installed ? <><p><b>Installed.</b> New sessions load it when they start. Sessions that run already need a restart.</p><button className="button" onClick={() => run('remove')}>Remove the mod</button></> : <>
        <p>This adds the lines below to <code>{bridge.settingsPath}</code>. A backup is saved first.</p>
        <pre>{bridge.adds}</pre>
        <button className="button strong" onClick={() => run('install')}>Install the mod</button>
      </>}
    </Section>
  )
}

function Folders({ app, onSave }: { app: AppState; onSave: (roots: string[]) => void }) {
  const saved = app.settings.approvedRoots
  const [picked, setPicked] = useState(new Set(saved))
  const [own, setOwn] = useState('')
  const known = new Set(app.folders.map(folder => folder.cwd))
  const extra = saved.filter(root => !known.has(root)).map(cwd => ({ cwd, count: 0, live: 0, approved: true }))
  const roots = [...picked, ...own.split('\n').map(line => line.trim()).filter(Boolean)]
  const isChanged = JSON.stringify([...roots].sort()) !== JSON.stringify([...saved].sort())
  const isSmaller = roots.length > 0 && (!saved.length || saved.some(root => !roots.includes(root)))
  return (
    <Section title="Folders">
      <p>{saved.length ? 'The page shows only the folders you picked.' : 'The page shows the sessions of all folders. To see only some folders, pick them here.'}</p>
      <details><summary>{saved.length ? `${saved.length} picked` : 'Pick folders'}</summary>
        <FolderList folders={[...extra, ...app.folders]} picked={picked} onChange={setPicked} />
        <label className="field">Other folder<input type="text" value={own} onChange={event => setOwn(event.target.value)} placeholder="Full path" /></label>
        {isChanged && isSmaller && <p className="hint">The sessions and cards of the other folders are deleted here. The Claude sessions stay.</p>}
        <button className="button strong" disabled={!isChanged} onClick={() => { onSave(roots); setPicked(new Set(roots)); setOwn('') }}>{roots.length ? 'Show only these folders' : 'Show all folders'}</button>
      </details>
    </Section>
  )
}

function FolderList({ folders, picked, onChange }: { folders: AppState['folders']; picked: Set<string>; onChange: (picked: Set<string>) => void }) {
  const toggle = (path: string) => { const next = new Set(picked); if (next.has(path)) next.delete(path); else next.add(path); onChange(next) }
  return <ul className="folders">{folders.map(folder => <li key={folder.cwd}><label><input type="checkbox" checked={picked.has(folder.cwd)} onChange={() => toggle(folder.cwd)} /><code>{folder.cwd}</code><span>{folder.count} {folder.count === 1 ? 'session' : 'sessions'}{folder.live > 0 && `, ${folder.live} live`}</span></label></li>)}</ul>
}

function NumberField({ label, value, onSave }: { label: string; value: number; onSave: (value: number) => void }) {
  return <label className="field">{label}<input type="number" min={1} defaultValue={value} onBlur={event => { const next = Number(event.target.value); if (next && next !== value) onSave(next) }} /></label>
}

function Audit() {
  const [rows, setRows] = useState<{ at: number; kind: string; detail: string }[]>([])
  useEffect(() => { void get<typeof rows>('/api/audit').then(setRows, () => {}) }, [])
  return <Section title="What you did here">{rows.length ? <ul className="facts-list">{rows.slice(0, 40).map((row, index) => <li key={index}><span>{row.kind}</span> {row.detail} <Age at={row.at} /></li>)}</ul> : <p className="hint">Nothing yet.</p>}</Section>
}
