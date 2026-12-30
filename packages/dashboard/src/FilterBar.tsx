import { useMemo, useState } from 'react'
import type { Filters } from './filters'
import { noFilters } from './filters'
import { featureOf, stateFor, surfaces } from './labels'
import type { AppState } from './store'

type Props = { app: AppState; filters: Filters; onChange: (filters: Filters) => void; shown: Set<string>; asking: Set<string> }

export function FilterBar({ app, filters, onChange, shown, asking }: Props) {
  const sessions = useMemo(() => [...app.sessions.values()], [app.sessions])
  const projects = useMemo(() => countBy(sessions.map(session => session.projectId)), [sessions])
  const features = useMemo(() => countBy(sessions.filter(session => session.projectId === filters.project).map(featureOf)), [sessions, filters.project])
  const states = useMemo(() => [...new Set(sessions.map(session => stateFor(session, asking).label))].sort(), [sessions, asking])
  const [isOpen, setOpen] = useState(false)
  const parts = filters.project ? app.maps.get(filters.project)?.components ?? [] : []
  const set = (change: Partial<Filters>) => onChange({ ...filters, ...change })
  const isFiltered = JSON.stringify(filters) !== JSON.stringify(noFilters)
  return (
    <div className={isOpen ? 'filters open' : 'filters'} role="group" aria-label="Filters">
      <button className="button filter-switch" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>Filters</button>
      <Pick label="Project" value={filters.project} onChange={project => set({ project, feature: '', component: '' })} options={projects.map(([id, count]) => [id, `${app.maps.get(id)?.project.label ?? id} (${count})`])} />
      {features.length > 1 && <Pick label="Group" value={filters.feature} onChange={feature => set({ feature })} options={features.map(([name, count]) => [name, `${name} (${count})`])} />}
      {parts.length > 0 && <Pick label="Changed part" value={filters.component} onChange={component => set({ component })} options={parts.map(item => [item.id, item.label])} />}
      <Pick label="State" value={filters.status} onChange={status => set({ status })} options={states.map(state => [state, state])} />
      <Pick label="Last active" value={filters.days} onChange={days => set({ days })} all="Any time" options={[['live', 'Live now'], ['1', '1 day'], ['7', '7 days'], ['30', '30 days']]} />
      <Pick label="App" value={filters.surface} onChange={surface => set({ surface })} options={Object.entries(surfaces).map(([id, label]) => [id, id === 'unknown' ? 'Not known' : label])} />
      <Pick label="List" value={filters.list} onChange={list => set({ list: list as Filters['list'] })} all="Same as Claude Desktop" options={[['all', 'All, also archived and old terminal ones']]} />
      <span className="filter-count">{isFiltered ? <>{shown.size} of {sessions.length} chats <button className="link" onClick={() => onChange(noFilters)}>Clear</button></> : `${sessions.length} chats`}</span>
    </div>
  )
}

type PickProps = { label: string; value: string; onChange: (value: string) => void; options: (readonly [string, string])[]; all?: string }
const Pick = ({ label, value, onChange, options, all = 'All' }: PickProps) => (
  <label className={value ? 'set' : ''}>{label}<select value={value} onChange={event => onChange(event.target.value)}><option value="">{all}</option>{options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}</select></label>
)

function countBy(names: string[]): [string, number][] {
  const counts = new Map<string, number>()
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
  return [...counts].sort((a, b) => b[1] - a[1])
}
