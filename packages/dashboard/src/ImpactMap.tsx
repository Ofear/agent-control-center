import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { Background, Controls, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider, type Edge, type Node, type NodeProps, type OnNodesChange } from '@xyflow/react'
import { isOpen as isCardOpen, type ComponentKind, type Impact, type ProjectComponent } from '@acc/core'
import type { ProjectMap, SessionView } from '@acc/service/src/engine'
import { ImpactList } from './ImpactList'
import { componentKinds, nameOf } from './labels'
import { post, saveLayout, type AppState } from './store'
import { Problem, Section, StateMark } from './ui'

type Props = { app: AppState; project: string; selected: string | null; shown: Set<string>; onSelect: (id: string | null) => void; onProject: (id: string) => void }
type Layer = Impact['layer']
type PartData = { component: ProjectComponent; layers: Layer[]; isOut: boolean; sessions: number; cards: number; files: number; isFaded: boolean; scopeMark: string }

const layerInfo: { id: Layer; label: string; note: string }[] = [
  { id: 'planned', label: 'Planned', note: 'Named in a plan or question. Not changed yet.' },
  { id: 'actual', label: 'Changed', note: 'Files changed in this part.' },
  { id: 'downstream', label: 'May be affected', note: 'Uses a changed part. Its own files did not change.' },
]
const groupOf: Record<ComponentKind, number> = { tests: 0, infra: 0, docs: 0, other: 0, frontend: 1, voice: 1, integration: 1, backend: 2, agents: 3, auth: 3, rag: 4, shared: 5, database: 5 }
const maxRows = 6

const PartNode = memo(({ data, selected }: NodeProps<Node<PartData>>) => (
  <div className={`part-node ${data.layers.join(' ')} ${data.isOut ? 'out' : ''} ${data.isFaded ? 'faded' : ''} ${selected ? 'on' : ''}`}>
    <Handle type="target" position={Position.Left} /><Handle type="source" position={Position.Right} />
    <b>{data.component.label}</b>
    <small>{[data.component.kind === 'other' || componentKinds[data.component.kind] === data.component.label ? '' : componentKinds[data.component.kind], data.component.sensitive ? 'sensitive' : ''].filter(Boolean).join(' · ')}</small>
    <div><span>{data.isOut ? 'outside the scope' : data.layers.map(layer => layerInfo.find(item => item.id === layer)!.label).join(', ') || data.scopeMark || ' '}{data.files > 0 && ` · ${data.files} ${data.files === 1 ? 'file' : 'files'}`}</span>
    {(data.sessions > 0 || data.cards > 0) && <em>{data.sessions > 0 && `${data.sessions} ${data.sessions === 1 ? 'chat' : 'chats'}`}{data.cards > 0 && <b className="count" title="Open points">{data.cards}</b>}</em>}</div>
  </div>
))
const nodeTypes = { part: PartNode }

function placeParts(map: ProjectMap, moved: Record<string, { x: number; y: number }>) {
  if (!map.edges.length) return new Map(map.components.map((component, index) => [component.id, moved[component.id] ?? { x: (index % 4) * 224, y: Math.floor(index / 4) * 124 }] as const))
  const sorted = [...map.components].sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id))
  const places = new Map<string, { x: number; y: number }>()
  let column = 0
  for (const group of [0, 1, 2, 3, 4, 5]) {
    const parts = sorted.filter(component => groupOf[component.kind] === group)
    // A long group gets more columns, so the text stays big enough to read.
    parts.forEach((component, index) => places.set(component.id, moved[component.id] ?? { x: (column + Math.floor(index / maxRows)) * 246, y: (index % maxRows) * 130 }))
    column += Math.ceil(parts.length / maxRows)
  }
  return places
}

export const ImpactMap = (props: Props) => <ReactFlowProvider><Impacts {...props} /></ReactFlowProvider>

function Impacts({ app, project, selected, shown, onSelect, onProject }: Props) {
  const map = app.maps.get(project) ?? [...app.maps.values()].sort((a, b) => Number(b.components.length > 0) - Number(a.components.length > 0) || countSessions(app, b) - countSessions(app, a))[0]
  const session = selected ? app.sessions.get(selected) : undefined
  const isOwn = session !== undefined && session.projectId === map?.project.id
  const [layers, setLayers] = useState<Record<Layer, boolean>>({ planned: true, actual: true, downstream: true })
  const [part, setPart] = useState<string | null>(null)
  const [isBefore, setBefore] = useState(false)
  const [isGraph, setGraph] = useState(false)
  if (!map) return <div className="empty"><h2>No project yet</h2></div>

  const sessions = isOwn ? [session] : [...app.sessions.values()].filter(item => item.projectId === map.project.id && item.connection === 'live' && shown.has(item.id))
  const open = part ? map.components.find(component => component.id === part) : undefined
  const other = isBefore ? [] : [...new Set(sessions.flatMap(item => item.impacts.filter(impact => impact.componentId === 'unclassified').flatMap(impact => impact.paths)))]
  /** A part without a link and without a change says nothing in a picture of links. */
  const isInGraph = (id: string) => !map.edges.length || map.edges.some(edge => edge.from === id || edge.to === id) || sessions.some(item => item.impacts.some(impact => impact.componentId === id))
  const linked: ProjectMap = { ...map, components: map.components.filter(component => isInGraph(component.id)) }
  return (
    <div className="impact">
      <div className="bar">
        <select aria-label="Project" value={map.project.id} onChange={event => { onProject(event.target.value); setPart(null) }}>{[...app.maps.values()].map(item => <option key={item.project.id} value={item.project.id}>{item.project.label}</option>)}</select>
        <span className="view-switch" role="group" aria-label="How to show it"><button className={isGraph ? '' : 'on'} aria-pressed={!isGraph} onClick={() => setGraph(false)}>Changes</button><button className={isGraph ? 'on' : ''} aria-pressed={isGraph} onClick={() => setGraph(true)}>Links</button></span>
        <span>{isOwn ? <>Shows one chat: <b>{nameOf(session)}</b> <button className="link" onClick={() => onSelect(null)}>Show all live chats</button></> : <>{sessions.length} live {sessions.length === 1 ? 'chat' : 'chats'}</>}</span>
        {isGraph && <span className="toggles">{layerInfo.map(layer => <label key={layer.id} className={`legend ${layer.id}`} title={layer.note}><input type="checkbox" checked={layers[layer.id]} disabled={isBefore} onChange={event => setLayers({ ...layers, [layer.id]: event.target.checked })} />{layer.label}</label>)}</span>}
        {isGraph && <button className="button" aria-pressed={isBefore} onClick={() => setBefore(!isBefore)}>{isBefore ? 'Show the changes' : 'Show the system only'}</button>}
      </div>
      <div className="impact-body">
        {!isGraph ? <ImpactList map={map} sessions={sessions} part={part} onPart={setPart} onSelect={onSelect} /> : <Graph key={map.project.id} app={app} map={linked} sessions={isBefore ? [] : sessions} layers={layers} part={part} onPart={setPart} scoped={isOwn ? session : undefined} />}
        {open && <PartPanel key={open.id} component={open} map={map} app={app} onSelect={onSelect} onClose={() => setPart(null)} />}
      </div>
      <div className="bar foot">
        <span>{map.project.mappedAt ? `Made from the folders and imports. ${map.note}` : 'The map is not made yet.'}</span>
        {isGraph && linked.components.length < map.components.length && <span>{map.components.length - linked.components.length} parts without links are not shown</span>}
        {isGraph && other.length > 0 && <span title={other.join('\n')}>{other.length} changed or planned files are in no part</span>}
        {app.mode === 'real' && <button className="button" onClick={() => void post('/api/map/build', { id: map.project.id })}>{map.project.mappedAt ? 'Read the code again' : 'Read the code and make the map'}</button>}
        <AddPart projectId={map.project.id} />
      </div>
    </div>
  )
}

const countSessions = (app: AppState, map: ProjectMap) => [...app.sessions.values()].filter(session => session.projectId === map.project.id && session.connection === 'live').length

type GraphProps = { app: AppState; map: ProjectMap; sessions: SessionView[]; layers: Record<Layer, boolean>; part: string | null; onPart: (id: string | null) => void; scoped: SessionView | undefined }
function Graph({ app, map, sessions, layers, part, onPart, scoped }: GraphProps) {
  const placeKey = `impact:${map.project.id}`
  const places = useMemo(() => placeParts(map, app.layout[placeKey] ?? {}), [map, app.layout, placeKey])
  const built = useMemo(() => {
    const cards = [...app.cards.values()].filter(card => isCardOpen(card) && card.projectId === map.project.id)
    return map.components.map((component): Node<PartData> => {
      const touching = sessions.flatMap(session => session.impacts.filter(impact => impact.componentId === component.id && layers[impact.layer]).map(impact => ({ session, impact })))
      const users = new Set(touching.filter(item => item.impact.layer !== 'downstream').map(item => item.session.id))
      const scope = scoped?.scope
      return {
        id: component.id, type: 'part', position: places.get(component.id)!, width: 200, height: 104, selected: part === component.id,
        data: {
          component, layers: [...new Set(touching.map(item => item.impact.layer))], isOut: touching.some(item => item.impact.outOfScope), sessions: users.size, cards: cards.filter(card => users.has(card.sessionId)).length,
          files: new Set(touching.flatMap(item => item.impact.paths)).size, isFaded: sessions.length > 0 && touching.length === 0, scopeMark: scope?.mode && scope.mode !== 'off' ? (scope.excluded.includes(component.id) ? 'never change' : scope.included.includes(component.id) ? 'allowed' : '') : '',
        },
      }
    })
  }, [app.cards, map, sessions, layers, places, part, scoped])
  const [nodes, setNodes] = useState<Node[]>(built)
  useEffect(() => setNodes(built), [built])
  const active = new Set(built.filter(node => node.data.layers.length > 0).map(node => node.id))
  const edges: Edge[] = map.edges.map(edge => {
    const isHot = active.has(edge.from) && active.has(edge.to) || part === edge.from || part === edge.to
    return { id: `${edge.from}>${edge.to}`, source: edge.from, target: edge.to, className: isHot ? 'hot' : '', style: edge.confidence === 'inferred' ? { strokeDasharray: '4 4' } : undefined, markerEnd: { type: MarkerType.ArrowClosed, color: isHot ? 'var(--ink-2)' : 'var(--line-2)' } }
  })
  const onNodesChange: OnNodesChange = useCallback(changes => setNodes(current => changes.applyTo(current)), [])
  if (!map.components.length) return <div className="empty"><h2>No parts found</h2><p>Add the parts of this system by hand, or press "Read the code again".</p></div>
  return (
    <div className="canvas">
      <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange} fitView fitViewOptions={{ minZoom: 0.75, maxZoom: 1.1 }} minZoom={0.15} nodesConnectable={false} deleteKeyCode={null}
        onNodeClick={(_, node) => onPart(node.id)} onPaneClick={() => onPart(null)} onNodeDragStop={(_, node) => saveLayout(placeKey, { ...app.layout[placeKey], [node.id]: node.position })}>
        <Background gap={28} /><Controls showInteractive={false} />
      </ReactFlow>
    </div>
  )
}

function PartPanel({ component, map, app, onSelect, onClose }: { component: ProjectComponent; map: ProjectMap; app: AppState; onSelect: (id: string) => void; onClose: () => void }) {
  const [isEditing, setEditing] = useState(false)
  const users = [...app.sessions.values()].map(session => ({ session, impacts: session.impacts.filter(impact => impact.componentId === component.id && impact.layer !== 'downstream') })).filter(item => item.impacts.length)
  const names = new Map(map.components.map(item => [item.id, item.label]))
  const uses = map.edges.filter(edge => edge.from === component.id)
  const usedBy = map.edges.filter(edge => edge.to === component.id)
  return (
    <aside className="part-panel" aria-label={component.label}>
      <div className="line"><h2>{component.label}</h2><button className="button" onClick={onClose}>Close</button></div>
      <p className="where">{componentKinds[component.kind]}{component.sensitive && ' · sensitive'} · {component.origin === 'found' ? 'found in the folders' : 'set by you'}<br /><code>{component.patterns.join(', ')}</code></p>
      <Section title="Sessions here">{users.length ? users.map(({ session, impacts }) => <div key={session.id}><p><button className="link" onClick={() => onSelect(session.id)}>{nameOf(session)}</button> <StateMark session={session} /></p><ul className="files">{impacts.flatMap(impact => impact.paths.map(path => <li key={impact.layer + path}>{path} <span className="hint">{impact.layer === 'planned' ? 'planned' : 'changed'}{impact.outOfScope && ', outside the scope'}</span></li>)).slice(0, 12)}</ul></div>) : <p className="hint">No known session changes this part.</p>}</Section>
      <Section title="Uses">{uses.length ? <ul>{uses.map(edge => <EdgeLine key={edge.to} name={names.get(edge.to)} edge={edge} projectId={map.project.id} />)}</ul> : <p className="hint">Nothing found.</p>}</Section>
      <Section title="Used by">{usedBy.length ? <ul>{usedBy.map(edge => <EdgeLine key={edge.from} name={names.get(edge.from)} edge={edge} projectId={map.project.id} />)}</ul> : <p className="hint">Nothing found.</p>}</Section>
      {isEditing ? <PartForm component={component} map={map} projectId={map.project.id} onDone={() => setEditing(false)} /> : <button className="button" onClick={() => setEditing(true)}>Edit this part</button>}
    </aside>
  )
}

function EdgeLine({ name, edge, projectId }: { name: string | undefined; edge: ProjectMap['edges'][number]; projectId: string }) {
  return <li>{name} <span className="hint">{edge.kind === 'import' ? `${edge.count} imports` : edge.kind === 'dependency' ? 'package file' : <>added by you <button className="link" onClick={() => void post('/api/edge', { projectId, from: edge.from, to: edge.to, remove: true })}>remove</button></>}</span></li>
}

function AddPart({ projectId }: { projectId: string }) {
  const [isOpen, setOpen] = useState(false)
  return isOpen ? <div className="popup"><PartForm projectId={projectId} onDone={() => setOpen(false)} /></div> : <button className="button" onClick={() => setOpen(true)}>Add a part</button>
}

function PartForm({ component, map, projectId, onDone }: { component?: ProjectComponent; map?: ProjectMap; projectId: string; onDone: () => void }) {
  const [label, setLabel] = useState(component?.label ?? '')
  const [kind, setKind] = useState<ComponentKind>(component?.kind ?? 'other')
  const [patterns, setPatterns] = useState(component?.patterns.join('\n') ?? '')
  const [isSensitive, setSensitive] = useState(component?.sensitive ?? false)
  const [target, setTarget] = useState('')
  const [problem, setProblem] = useState('')
  const run = (work: Promise<unknown>) => work.then(onDone, error => setProblem(error.message))
  const save = async () => {
    await post('/api/component', { id: component?.id, projectId, label: label.trim(), kind, patterns: patterns.split('\n').map(line => line.trim()).filter(Boolean), sensitive: isSensitive })
    if (component && target) await post('/api/edge', { projectId, from: component.id, to: target })
  }
  return (
    <div className="form">
      <label>Name<input type="text" value={label} onChange={event => setLabel(event.target.value)} /></label>
      <label>Kind<select value={kind} onChange={event => setKind(event.target.value as ComponentKind)}>{Object.entries(componentKinds).map(([id, text]) => <option key={id} value={id}>{text}</option>)}</select></label>
      <label>Folders or files, one per line<textarea rows={2} value={patterns} placeholder="server/billing/**" onChange={event => setPatterns(event.target.value)} /></label>
      <label className="field">Sensitive<input type="checkbox" checked={isSensitive} onChange={event => setSensitive(event.target.checked)} /></label>
      {map && component && <label>Add a link: this part uses<select value={target} onChange={event => setTarget(event.target.value)}><option value="">No new link</option>{map.components.filter(item => item.id !== component.id).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>}
      <Problem text={problem} />
      <div className="small-actions"><button className="button strong" disabled={!label.trim() || !patterns.trim()} onClick={() => run(save())}>Save</button><button className="button" onClick={onDone}>Cancel</button>{component?.origin === 'manual' && <button className="button" onClick={() => run(post('/api/component/remove', { id: component.id }))}>Delete</button>}</div>
    </div>
  )
}
