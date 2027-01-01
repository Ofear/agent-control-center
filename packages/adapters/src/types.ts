import type { ActionPayload, AgentEvent, Capabilities, ChatFacts, ChatPullRequest, Health, Surface } from '@acc/core'

export type SessionSnapshot = {
  nativeId: string
  hostId: string
  title: string
  cwd: string
  branch: string
  surface: Surface
  goal: string
  startedAt: number
  updatedAt: number
  desktopId?: string
  /** The `nativeId` of the chat that started this one. */
  parentId?: string | null
  /** False for archived sessions and old terminal sessions: Claude Desktop does not list them. */
  isListed?: boolean
  isPinned?: boolean
  /** A run of a scheduled task. The newest one is listed while it needs the user, an older one only in case of danger. */
  taskRun?: 'newest' | 'older'
  /** What Claude Desktop says that the chat needs from the user after its last turn. */
  needs?: { action: string; detail: string } | null
  live: null | { status: 'busy' | 'waiting' | 'idle'; waitingFor?: string }
}

export type TranscriptLine = { role: 'user' | 'assistant'; text: string; tools: string[]; at: number }
export type OpenResult = { ok: boolean; detail: string }
export type Delivery = { actionId: string; nativeId: string; payload: ActionPayload }

/** What every provider must offer. `reply` is absent when the provider cannot deliver. */
export interface AgentAdapter {
  readonly provider: 'claude' | 'example'
  health(): Health[]
  /** `isRunning`: its program runs, with or without the mod. `hasMod`: new programs load the mod. */
  capabilities(session: { nativeId: string; desktopId: string | null; isBridgeLive: boolean; isRunning?: boolean; hasMod?: boolean }): Capabilities
  discover(): Promise<SessionSnapshot[]>
  /** Events that the adapter reads by itself, for sessions that do not run the mod. */
  readEvents(nativeId: string, cwd: string, live: SessionSnapshot['live']): Promise<AgentEvent[]>
  transcript(nativeId: string, cwd: string): Promise<TranscriptLine[]>
  /** What the chat used, and its pull requests and links. */
  facts(nativeId: string): Promise<ChatFacts>
  /** All known pull requests of all chats. It reads no files. */
  pullRequests(): { nativeId: string; pr: ChatPullRequest }[]
  /** Each answer of a model since this time. The cost is null for a model without a known price. */
  costs(since: number): Promise<{ nativeId: string; at: number; cost: number | null }[]>
  open(session: { nativeId: string; desktopId: string | null }): Promise<OpenResult>
}
