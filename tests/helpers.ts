import type { AgentEvent, ChatPullRequest, EventKind } from '@acc/core'
import type { AgentAdapter, SessionSnapshot } from '@acc/adapters'
import { ActionRouter, Database, Engine } from '@acc/service'
import { syncBridge, type SyncBody } from '../packages/service/src/http'

export class FakeAdapter implements AgentAdapter {
  readonly provider = 'claude' as const
  events: AgentEvent[] = []
  health() { return [] }
  capabilities({ isBridgeLive }: { isBridgeLive: boolean }) { return { read: true, live: isBridgeLive, open: true, reply: isBridgeLive, guard: isBridgeLive, why: isBridgeLive ? '' : 'read-only' } }
  async discover(): Promise<SessionSnapshot[]> { return [] }
  async readEvents() { return this.events }
  async transcript() { return [] }
  async facts() { return { startedAt: 1, turns: 0, lastMessage: '', models: [], tokens: { total: 0, written: 0, fresh: 0, reread: 0 }, cost: 0, isCostPartial: false, prs: [], links: [] } }
  pullRequests(): { nativeId: string; pr: ChatPullRequest }[] { return [] }
  async costs(): Promise<{ nativeId: string; at: number; cost: number | null }[]> { return [] }
  async open() { return { ok: true, detail: '' } }
}

export const snapshot = (nativeId: string, change: Partial<SessionSnapshot> = {}): SessionSnapshot =>
  ({ nativeId, hostId: 'pc', title: nativeId, cwd: '/repo', branch: '', surface: 'desktop', goal: 'Make the layout compact', startedAt: 1, updatedAt: 1, live: { status: 'busy' }, ...change })

let counter = 0
export function event(sessionId: string, kind: EventKind, payload: unknown, at = Date.now()): AgentEvent {
  counter += 1
  return { eventId: `e${counter}`, source: 'test', sessionId, kind, payload, seq: counter, occurredAt: at, schemaVersion: 1 } as AgentEvent
}

export async function makeWorld(names = ['a', 'b'], db = new Database(':memory:'), locate = async (cwd: string) => ({ root: cwd, project: '/repo', isGit: true })) {
  const adapter = new FakeAdapter()
  const engine = new Engine(db, adapter, 'pc', locate)
  engine.saveSettings({ approvedRoots: ['/repo'] })
  const router = new ActionRouter(engine)
  await engine.takeSnapshots(names.map(name => snapshot(name)))
  const waiting = (name: string) => [...engine.cards.values()].filter(card => card.sessionId === engine.idOf(name) && card.requestId && !['resolved', 'obsolete'].includes(card.state)).map(card => card.requestId!)
  const sync = (sessionId: string, input: Partial<SyncBody> = {}) => syncBridge({ engine, router }, { sessionId, bootId: 1, cwd: '/repo', turnId: null, events: [], results: [], received: [], open: waiting(sessionId), ...input })!
  const session = (name: string) => engine.sessions.get(engine.idOf(name))!
  const cards = (name: string) => [...engine.cards.values()].filter(card => card.sessionId === engine.idOf(name))
  return { adapter, engine, router, db, sync, session, cards }
}

export const question = (text = 'Which date?') => ({ question: text, header: 'Date', multiSelect: false, options: [{ label: 'New (Recommended)', description: 'Matches the calendar' }, { label: 'Old', description: 'Matches the plan' }] })
