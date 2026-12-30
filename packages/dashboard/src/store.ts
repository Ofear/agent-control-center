import { useSyncExternalStore } from 'react'
import type { Action, AttentionItem, Health, Settings } from '@acc/core'
import type { FolderInfo, Patch, ProjectMap, SessionView } from '@acc/service/src/engine'
import type { BridgeState } from '@acc/service/src/bridge-install'

export type AppState = {
  mode: 'real' | 'fixtures'
  version: string
  status: { lastSync: number; health: Health[] }
  settings: Settings
  folders: FolderInfo[]
  bridge: BridgeState
  sessions: Map<string, SessionView>
  cards: Map<string, AttentionItem>
  actions: Map<string, Action>
  maps: Map<string, ProjectMap>
  layout: Record<string, any>
  isOnline: boolean
}

let state: AppState | null = null
let loadError = ''
const listeners = new Set<() => void>()
const tell = () => listeners.forEach(listener => listener())
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }

export const useApp = () => useSyncExternalStore(subscribe, () => state)
export const useLoadError = () => useSyncExternalStore(subscribe, () => loadError)
export const setState = (change: Partial<AppState>) => { if (state) { state = { ...state, ...change }; tell() } }

/** The key stays in this browser, for this address and port only. A cookie would also go to other local servers. */
const keyName = 'control-center-key'
const headers = () => ({ 'x-control-center': localStorage.getItem(keyName) ?? '' })

async function read<T>(response: Response): Promise<T> {
  const body = await response.json()
  if (!response.ok) throw new Error(body.error)
  return body
}
export const get = async <T,>(path: string) => read<T>(await fetch(path, { headers: headers() }))
export const post = async <T = { ok: boolean }>(path: string, body: unknown = {}) => read<T>(await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers() }, body: JSON.stringify(body) }))

/** The start link has a code that works one time. It is changed for the key. */
export async function logIn() {
  const code = new URLSearchParams(location.search).get('code')
  if (!code) return
  history.replaceState(null, '', '/')
  const reply = await post<{ key: string }>('/local/login', { code }).catch(() => null)
  if (reply) localStorage.setItem(keyName, reply.key)
}

export async function saveExport() {
  const blob = await (await fetch('/api/export', { headers: headers() })).blob()
  const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'agent-control-center.json' })
  link.click()
  URL.revokeObjectURL(link.href)
}

const byId = <T extends { id: string }>(items: T[]) => new Map(items.map(item => [item.id, item]))

/** Changes that arrive while everything loads. They are newer than the loaded data. */
let early: Patch[] | null = null

export async function load() {
  early = []
  try {
    const data = await get<any>('/api/state')
    state = { ...data, sessions: byId(data.sessions), cards: byId(data.cards), actions: byId(data.actions), maps: new Map(data.maps.map((map: ProjectMap) => [map.project.id, map])), isOnline: true }
    loadError = ''
  } catch (error) {
    loadError = (error as Error).message
  }
  const patches = early ?? []
  early = null
  applyPatches(patches)
  tell()
}

function applyPatches(patches: Patch[]) {
  if (early) { early.push(...patches); return }
  if (!state) return
  if (patches.some(patch => patch.type === 'reload')) { void load(); return }
  const next = { ...state, sessions: state.sessions, cards: state.cards, actions: state.actions, maps: state.maps }
  const changed = new Set<string>()
  const editable = <K extends 'sessions' | 'cards' | 'actions' | 'maps'>(key: K) => { if (!changed.has(key)) { next[key] = new Map(next[key] as any) as any; changed.add(key) } return next[key] as Map<string, any> }
  for (const patch of patches) {
    if (patch.type === 'session') editable('sessions').set(patch.value.id, patch.value)
    if (patch.type === 'card') editable('cards').set(patch.value.id, patch.value)
    if (patch.type === 'action') editable('actions').set(patch.value.id, patch.value)
    if (patch.type === 'map') editable('maps').set(patch.value.project.id, patch.value)
    if (patch.type === 'settings') next.settings = patch.value
    if (patch.type === 'status') { const { folders, ...status } = patch.value as any; next.status = status; next.folders = folders ?? next.folders }
  }
  state = next
  tell()
}

const isHidden = () => document.visibilityState === 'hidden'
const pause = (ms: number) => new Promise<void>(resolve => {
  const timer = setTimeout(resolve, ms)
  document.addEventListener('visibilitychange', () => { clearTimeout(timer); resolve() }, { once: true })
})

/** A browser allows only six open connections. So only one hidden tab keeps the live changes. The others load every 15 seconds. */
export async function connect() {
  for (;;) {
    if (!isHidden()) await readStream()
    else await navigator.locks.request('hidden-stream', { ifAvailable: true }, async lock => {
      if (lock) return readStream()
      await load()
      if (isHidden()) await pause(15_000)
    })
  }
}

/** Reads the live changes until the connection ends or the tab is hidden or shown. */
async function readStream() {
  const stop = new AbortController()
  const onChange = () => stop.abort()
  document.addEventListener('visibilitychange', onChange)
  try {
    const response = await fetch('/api/stream', { headers: headers(), signal: stop.signal })
    void load()
    if (!response.ok) throw new Error('No access')
    let rest = ''
    for await (const text of response.body!.pipeThrough(new TextDecoderStream()) as unknown as AsyncIterable<string>) {
      const parts = (rest + text).split('\n\n')
      rest = parts.pop()!
      for (const part of parts) if (part.startsWith('data: ')) applyPatches(JSON.parse(part.slice(6)))
    }
  } catch { /* The program is closed, the key is wrong, or the tab changed. */ } finally {
    document.removeEventListener('visibilitychange', onChange)
  }
  if (stop.signal.aborted) return
  setState({ isOnline: false })
  await pause(2000)
}

/** Saves the place of nodes, the zoom and closed groups. */
const timers = new Map<string, number>()
export function saveLayout(id: string, value: unknown) {
  if (!state) return
  setState({ layout: { ...state.layout, [id]: value } })
  clearTimeout(timers.get(id))
  timers.set(id, window.setTimeout(() => void post('/api/layout', { id, value }).catch(() => {}), 500))
}
