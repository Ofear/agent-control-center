import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { Background, Controls, MiniMap, ReactFlow, ReactFlowProvider, type Node, type NodeProps, type OnNodesChange } from '@xyflow/react'
import { formatAge } from '@acc/core'
import type { SessionView } from '@acc/service/src/engine'
import type { Queued } from './filters'
import { featureOf, isAsk, markOf, nameOf, stateOf } from './labels'
import { saveLayout, type AppState } from './store'
import { useNow } from './ui'

type Props = { app: AppState; shown: Set<string>; queue: Queued[]; selected: string | null; isNarrow: boolean; onSelect: (id: string | null) => void }
type Cluster = { id: string; project: string; feature: string; sessions: SessionView[] }
type ClusterMode = 'closed' | 'active' | 'all'
type ClusterData = { label: string; project: string; hidden: number; mode: ClusterMode; waiting: number; states: { label: string; count: number }[]; onMode: (mode: ClusterMode) => void; dim: boolean }
type SessionData = { session: SessionView; age: string; kind: string; waiting: number; isAsking: boolean; isDanger: boolean; dim: boolean; parts: string }

const card = { width: 226, height: 72, gap: 10 }
const perRow = 2
const clusterWidth = perRow * (card.width + card.gap) + card.gap
const headHeight = 50
const columns = 4

const ClusterNode = memo(({ data }: NodeProps<Node<ClusterData>>) => (
  <div className={`cluster ${data.mode} ${data.dim ? 'dim' : ''}`}>
    <div className="cluster-head">
      <span><b>{data.label}</b>{data.project && <small>{data.project}</small>}</span>
      {data.waiting > 0 && <b className="count" title={`${data.waiting} open points`}>{data.waiting}</b>}
      <button className="nodrag" onClick={() => data.onMode(data.mode === 'closed' ? 'active' : 'closed')} aria-label={data.mode === 'closed' ? `Open ${data.label}` : `Close ${data.label}`}>{data.mode === 'closed' ? '+' : '–'}</button>
    </div>
    {data.mode === 'closed' && <div className="cluster-sum">{data.states.map(state => <span key={state.label}>{state.count} {state.label.toLowerCase()}</span>)}</div>}
    {data.mode !== 'closed' && (data.hidden > 0 || data.mode === 'all') && <button className="nodrag older" onClick={() => data.onMode(data.mode === 'all' ? 'active' : 'all')}>{data.mode === 'all' ? 'Hide old chats' : `${data.hidden} old ${data.hidden === 1 ? 'chat' : 'chats'}`}</button>}
  </div>
))

const SessionNode = memo(({ data, selected }: NodeProps<Node<SessionData>>) => {
  const { session } = data
  const state = stateOf(session)
  return (
    <div className={`bubble ${state.tone} ${selected ? 'on' : ''} ${data.dim ? 'dim' : ''} ${data.isDanger ? 'danger' : data.isAsking ? 'asks' : ''}`} title={session.goal}>
      <span className="bubble-top"><i className={`dot ${data.isAsking ? 'ask' : data.waiting ? 'review' : state.tone}`} role="img" aria-label={state.label} /><b>{nameOf(session)}</b>{data.waiting > 1 && <em aria-label={`${data.waiting} open points`}>{data.waiting}</em>}</span>
      <span className="bubble-info">{data.kind || state.label} · {data.age}{data.parts && ` · ${data.parts}`}</span>
    </div>
  )
})
const nodeTypes = { cluster: ClusterNode, session: SessionNode }

function clustersOf(sessions: Iterable<SessionView>): Cluster[] {
  const clusters = new Map<string, Cluster>()
  for (const session of sessions) {
    const id = `${session.projectId}|${featureOf(session)}`
    const cluster = clusters.get(id) ?? { id, project: session.projectId, feature: featureOf(session), sessions: [] }
    cluster.sessions.push(session)
    clusters.set(id, cluster)
  }
  for (const cluster of clusters.values()) cluster.sessions.sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id))
  return inOrder([...clusters.values()])
}

const order = new Map<string, number>()
const columnOf = new Map<string, number>()
/** Groups with running sessions come first, then the newest. After that a group keeps its place until the page loads again. */
function inOrder(clusters: Cluster[]): Cluster[] {
  const live = (cluster: Cluster) => cluster.sessions.filter(session => session.connection === 'live').length
  const newest = (cluster: Cluster) => Math.max(...cluster.sessions.map(session => session.lastEventAt))
  const added = clusters.filter(cluster => !order.has(cluster.id)).sort((a, b) => live(b) - live(a) || newest(b) - newest(a) || a.id.localeCompare(b.id))
  for (const cluster of added) order.set(cluster.id, order.size)
  return clusters.sort((a, b) => order.get(a.id)! - order.get(b.id)!)
}

function buildNodes({ app, shown, queue }: Omit<Props, 'selected' | 'onSelect' | 'isNarrow'>, now: number, onMode: (id: string, mode: ClusterMode) => void): Node[] {
  const waiting = new Map<string, Queued[]>()
  for (const item of queue) waiting.set(item.card.sessionId, [...(waiting.get(item.card.sessionId) ?? []), item])
  const modes = (app.layout['map:modes'] ?? {}) as Record<string, ClusterMode>
  const moved = (app.layout['map:places'] ?? {}) as Record<string, { x: number; y: number }>
  const clusters = clustersOf(app.sessions.values())
  const nodes: Node[] = []
  const bottoms = Array.from({ length: columns }, () => 0)
  for (const cluster of clusters) {
    const active = cluster.sessions.filter(session => session.connection === 'live' || waiting.has(session.id) || session.pinned)
    const mode = modes[cluster.id] ?? (active.length ? 'active' : 'closed')
    const visible = mode === 'closed' ? [] : mode === 'all' ? cluster.sessions : active
    const rows = Math.ceil(visible.length / perRow)
    const hidden = cluster.sessions.length - active.length
    const height = mode === 'closed' ? 80 : headHeight + rows * (card.height + card.gap) + card.gap + (hidden > 0 ? 30 : 0)
    const column = columnOf.get(cluster.id) ?? bottoms.indexOf(Math.min(...bottoms))
    columnOf.set(cluster.id, column)
    const position = moved[cluster.id] ?? { x: column * (clusterWidth + 24), y: bottoms[column]! }
    bottoms[column]! += height + 24
    const label = app.maps.get(cluster.project)?.project.label ?? cluster.project
    const calls = cluster.sessions.flatMap(session => waiting.get(session.id) ?? []).filter(item => isAsk(item.card))
    nodes.push({ id: cluster.id, type: 'cluster', position, width: clusterWidth, height, dragHandle: '.cluster-head', data: { label: cluster.feature === 'General' ? label : cluster.feature, project: cluster.feature === 'General' ? '' : label, hidden, mode, waiting: calls.length, states: countStates(cluster.sessions), onMode: (next: ClusterMode) => onMode(cluster.id, next), dim: !cluster.sessions.some(session => shown.has(session.id)) } satisfies ClusterData })
    visible.forEach((session, place) => {
      const own = waiting.get(session.id) ?? []
      const parts = session.impacts.filter(impact => impact.layer === 'actual').map(impact => app.maps.get(cluster.project)?.components.find(part => part.id === impact.componentId)?.label).filter(Boolean).join(', ')
      nodes.push({ id: session.id, type: 'session', parentId: cluster.id, extent: 'parent', draggable: false, width: card.width, height: card.height, position: { x: card.gap + (place % perRow) * (card.width + card.gap), y: headHeight + Math.floor(place / perRow) * (card.height + card.gap) }, data: { session, age: formatAge(now - session.lastEventAt), kind: own[0] ? markOf(own[0].card).label : '', waiting: own.length, isAsking: own.some(item => isAsk(item.card)), isDanger: own.some(item => markOf(item.card).tone === 'danger'), dim: !shown.has(session.id), parts } satisfies SessionData })
    })
  }
  return nodes
}

function countStates(sessions: SessionView[]) {
  const counts = new Map<string, number>()
  for (const session of sessions) counts.set(stateOf(session).label, (counts.get(stateOf(session).label) ?? 0) + 1)
  return [...counts].map(([label, count]) => ({ label, count }))
}

const zoomLevel = (zoom: number) => (zoom < 0.55 ? 'far' : zoom > 1.05 ? 'near' : 'mid')

function Canvas({ app, shown, queue, selected, isNarrow, onSelect }: Props) {
  const now = useNow(30_000)
  const setMode = useCallback((id: string, mode: ClusterMode) => saveLayout('map:modes', { ...app.layout['map:modes'], [id]: mode }), [app.layout])
  const built = useMemo(() => buildNodes({ app, shown, queue }, now, setMode), [app.sessions, app.maps, app.layout, shown, queue, now, setMode])
  const [nodes, setNodes] = useState<Node[]>(built)
  useEffect(() => setNodes(built.map(node => (node.id === selected ? { ...node, selected: true } : node))), [built, selected])
  const onNodesChange: OnNodesChange = useCallback(changes => setNodes(current => changes.applyTo(current)), [])
  const start = app.layout['map:view'] as { x: number; y: number; zoom: number } | undefined
  const [level, setLevel] = useState(zoomLevel(start?.zoom ?? 0.7))

  return (
    <div className={`canvas zoom-${level}`}>
      <ReactFlow
        nodes={nodes} edges={[]} nodeTypes={nodeTypes} onNodesChange={onNodesChange} onlyRenderVisibleElements minZoom={0.08} maxZoom={2} nodesConnectable={false} deleteKeyCode={null}
        defaultViewport={start ?? { x: 20, y: 20, zoom: 0.85 }}
        onMoveEnd={(_, view) => { setLevel(zoomLevel(view.zoom)); saveLayout('map:view', view) }}
        onNodeClick={(_, node) => { if (node.type === 'session') onSelect(node.id) }} onPaneClick={() => onSelect(null)}
        onNodeDragStop={(_, node) => { if (node.type === 'cluster') saveLayout('map:places', { ...app.layout['map:places'], [node.id]: node.position }) }}
      >
        <Background gap={28} />
        <Controls showInteractive={false} />
        {!isNarrow && <MiniMap pannable zoomable style={{ width: 150, height: 110 }} nodeColor={node => (node.type === 'cluster' ? 'var(--line)' : (node.data as SessionData).isDanger ? 'var(--danger)' : (node.data as SessionData).isAsking ? 'var(--note)' : 'var(--line-2)')} />}
      </ReactFlow>
      {!shown.size && <div className="empty over"><h2>No chat fits the filters</h2></div>}
      {app.layout['map:places'] && <button className="button reset" onClick={() => saveLayout('map:places', null)}>Put groups back in order</button>}
    </div>
  )
}

export const SessionMap = (props: Props) => <ReactFlowProvider><Canvas {...props} /></ReactFlowProvider>
