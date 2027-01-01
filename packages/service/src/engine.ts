import { EventEmitter } from 'node:events'
import { existsSync, realpathSync } from 'node:fs'
import {
  applyEvent, cardsFor, defaultSettings, inGroups, isAsk, isDanger, isInside, isOpen, newCard, newSession, ownWords, redact, relativeTo, scopeCard, scopeOptions, shorten, textQuestionCard, toPosix,
  type Action, type AgentEvent, type AttentionItem, type CardChange, type Impact, type Project, type ProjectComponent, type ProjectEdge, type Scope, type Session, type Settings, isTextQuestion, sessionEnded,
} from '@acc/core'
import { componentOf, coverageOf, findViolations, matchesGlob, pathInRoot, toPolicy, type Coverage, type ScopePolicy } from '@acc/policy'
import { discoverComponents, discoverEdges, impactsOf, mentionedComponents } from '@acc/project-graph'
import { isSpareFolder, type AgentAdapter, type SessionSnapshot } from '@acc/adapters'
import type { Database } from './database'
import { findPlace, isHomeOrAbove, isScratch, projectLabel, projectOf, type Place, type WorkState } from './git'

export type SessionView = Session & { impacts: Impact[]; coverage: Coverage; scope: Scope | null }
export type ProjectMap = { project: Project; components: ProjectComponent[]; edges: ProjectEdge[]; note: string }
export type FolderInfo = { cwd: string; count: number; live: number; approved: boolean }
export type Patch =
  | { type: 'session'; value: SessionView } | { type: 'card'; value: AttentionItem } | { type: 'action'; value: Action } | { type: 'map'; value: ProjectMap }
  | { type: 'status'; value: unknown } | { type: 'settings'; value: Settings } | { type: 'reload' }

const bridgeTimeout = 15_000
const day = 86_400_000
const busyReadPause = 30_000
const noScopeRevision = 0
/** A closed chat that waited longer than this is not brought back by itself. */
const waitingDays = 7
const partSize = 200
/** The text and the buttons that the AI made for an old question must not stay on a changed card. */
const withoutBriefing = (card: AttentionItem): AttentionItem => ({ ...card, briefing: null, briefingState: 'none', options: card.options.filter(option => option.source !== 'ai') })
const lostAfter = 5 * 60_000
const placesAtOnce = 8
/** Chats that run come first, then chats that wait, then the newest. */
function newestFirst(snapshots: SessionSnapshot[]): SessionSnapshot[] {
  const isWaiting = ({ needs, updatedAt }: SessionSnapshot) => Boolean(needs) && Date.now() - updatedAt < waitingDays * day
  const rank = (snapshot: SessionSnapshot) => (snapshot.live ? 0 : isWaiting(snapshot) ? 1 : 2)
  return [...snapshots].sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt)
}
const isQuietCard = (card: AttentionItem) => card.id.includes('|quiet|')
const scopeOptionIds = ['keep', 'propose', 'expand']

export class Engine extends EventEmitter {
  readonly sessions = new Map<string, Session>()
  readonly cards = new Map<string, AttentionItem>()
  readonly projects = new Map<string, Project>()
  readonly components = new Map<string, ProjectComponent>()
  readonly edges = new Map<string, ProjectEdge[]>()
  readonly scopes = new Map<string, Scope>()
  settings: Settings
  folders: FolderInfo[] = []
  lastSync = 0
  private readonly mapNotes = new Map<string, string>()
  private readonly baselines = new Map<string, WorkState>()
  private readonly lastStates = new Map<string, WorkState>()
  private readonly lastUsers = new Map<string, string>()
  /** Changed files that Git does not show now, for example during a stash. */
  private readonly putAway = new Map<string, Session['changedPaths']>()
  private readonly lastReads = new Map<string, number>()
  private readonly lastLive = new Map<string, number>()
  private readonly lookedAt = new Set<string>()
  private readonly lostSince = new Map<string, number>()
  /** Closed chats whose last message is an answer from Claude. */
  private readonly endedWithAnswer = new Set<string>()
  private readonly readUntil = new Map<string, string>()

  constructor(readonly db: Database, readonly adapter: AgentAdapter, readonly hostId: string, private readonly locate: (cwd: string) => Promise<Place> = findPlace) {
    super()
    this.setMaxListeners(0)
    this.settings = { ...defaultSettings, ...db.get<Partial<Settings>>('settings', 'main') }
    for (const session of db.all<Session>('sessions')) this.sessions.set(session.id, { ...newSession(session), ...session, turnAt: session.turnAt ?? (session.turnId ? session.executionAt : 0) })
    for (const card of db.all<AttentionItem>('cards')) this.cards.set(card.id, { ...this.withoutWrongEnd(card), scopeNote: card.scopeNote ?? '', outsidePaths: card.outsidePaths ?? [], briefing: card.briefing ?? null, briefingState: card.briefing ? 'ready' : 'none' })
    for (const project of db.all<Project>('projects')) this.projects.set(project.id, { ...project, label: projectLabel(project.id) })
    this.renewProjects()
    for (const component of db.all<ProjectComponent>('components')) this.components.set(component.id, component)
    for (const row of db.all<{ projectId: string; edges: ProjectEdge[] }>('edges')) this.edges.set(row.projectId, row.edges)
    for (const scope of db.all<Scope>('scopes')) if (this.sessions.has(scope.sessionId)) this.scopes.set(scope.sessionId, { ...scope, patterns: scope.patterns ?? Object.fromEntries([...scope.included, ...scope.excluded].map(id => [id, this.components.get(id)?.patterns ?? []])) })
  }

  private isRecent(time: number) { return Date.now() - time < Math.min(waitingDays, this.settings.retentionDays) * day }
  private isClosedButWaiting(session: Session, { live, needs, isListed, updatedAt }: SessionSnapshot) {
    return live === null && !this.isBridgeLive(session) && Boolean(needs) && isListed !== false && this.isRecent(updatedAt)
  }

  /** Until version 0.5.0 a question was closed when its chat was closed, for example at a restart of Claude Desktop. */
  private withoutWrongEnd(card: AttentionItem): AttentionItem {
    const isWrong = card.state === 'obsolete' && card.stateNote === sessionEnded && isTextQuestion(card) && this.isRecent(card.updatedAt)
    const session = this.sessions.get(card.sessionId)
    const canGoOn = session?.turnId === card.turnId && session.isListed && session.surface !== 'sdk'
    return isWrong && canGoOn ? { ...card, state: 'new', stateNote: '' } : card
  }

  /** Older versions put chats of a deleted worktree, and of a home folder in Git, in a wrong project. Chats with changed files or a scope stay, because their paths start from the old folder. */
  private renewProjects() {
    if (this.settings.approvedRoots.length) return
    const scoped = new Set(this.db.all<Scope>('scopes').map(scope => scope.sessionId))
    for (const session of this.sessions.values()) {
      if (scoped.has(session.id) || Object.keys(session.changedPaths).length) continue
      const root = isHomeOrAbove(session.root) ? session.cwd : session.root
      const projectId = isHomeOrAbove(session.projectId) ? projectOf(root) : projectOf(session.projectId)
      if (root === session.root && projectId === session.projectId) continue
      this.sessions.set(session.id, { ...session, root, projectId })
      this.db.put('sessions', session.id, this.sessions.get(session.id))
      this.ensureProject(projectId)
      for (const card of this.cards.values()) if (card.sessionId === session.id) { this.cards.set(card.id, { ...card, projectId }); this.db.put('cards', card.id, this.cards.get(card.id)) }
    }
  }

  send(patch: Patch) { this.emit('patch', patch) }
  idOf(nativeId: string) { return `${this.adapter.provider}:${this.hostId}:${nativeId}` }
  isApproved(cwd: string) { return !this.settings.approvedRoots.length || this.settings.approvedRoots.some(root => isInside(root, cwd)) }
  isBridgeLive(session: Session, now = Date.now()) { return session.bridgeSeenAt !== null && now - session.bridgeSeenAt < bridgeTimeout }

  // ---- Views ----

  componentsOf(projectId: string) { return [...this.components.values()].filter(component => component.projectId === projectId) }
  mapOf(projectId: string): ProjectMap | null {
    const project = this.projects.get(projectId)
    return project ? { project, components: this.componentsOf(projectId), edges: this.edges.get(projectId) ?? [], note: this.mapNotes.get(projectId) ?? '' } : null
  }
  policyOf(session: Session): ScopePolicy | null {
    const scope = this.scopes.get(session.id)
    return scope ? toPolicy(scope, session.root) : null
  }
  viewOf(session: Session): SessionView {
    const scope = this.scopes.get(session.id) ?? null
    const impacts = impactsOf(session, { components: this.componentsOf(session.projectId), edges: this.edges.get(session.projectId) ?? [] }, this.policyOf(session))
    return { ...session, impacts, scope, coverage: coverageOf(scope, session.capabilities.guard) }
  }

  // ---- Saving ----

  saveSession(session: Session) {
    this.sessions.set(session.id, session)
    this.db.put('sessions', session.id, session)
    this.send({ type: 'session', value: this.viewOf(session) })
  }
  saveCard(card: AttentionItem) {
    this.cards.set(card.id, card)
    this.db.put('cards', card.id, card)
    this.send({ type: 'card', value: card })
  }
  updateCard(id: string, change: Partial<AttentionItem>) {
    const card = this.cards.get(id)
    if (!card) return
    const isChanged = change.revision !== undefined && change.revision !== card.revision
    this.saveCard({ ...(isChanged ? withoutBriefing(card) : card), ...change, updatedAt: Date.now() })
  }

  /** A briefing is no news from the chat. So the time of the card stays, and the phone gets no message for it. */
  setBriefing(id: string, change: Pick<AttentionItem, 'briefingState'> & Partial<Pick<AttentionItem, 'briefing' | 'options'>>) {
    const card = this.cards.get(id)
    if (card) this.saveCard({ ...card, ...change })
  }

  // ---- Sessions ----

  async ensureSession(input: { nativeId: string; cwd: string } & Partial<SessionSnapshot>): Promise<Session | null> {
    if (!this.isApproved(input.cwd)) return null
    const id = this.idOf(input.nativeId)
    const known = this.sessions.get(id)
    if (known) return known
    const place = this.keepInside(input.cwd, await this.locate(input.cwd))
    const again = this.sessions.get(id)
    if (again) return again
    this.ensureProject(place.project)
    const session = newSession({
      id, provider: this.adapter.provider, hostId: this.hostId, nativeId: input.nativeId, cwd: toPosix(input.cwd), root: place.root, projectId: place.project,
      title: redact(input.title ?? 'Untitled session'), goal: redact(ownWords(input.goal ?? '')), branch: input.branch ?? '', surface: input.surface ?? 'unknown', startedAt: input.startedAt ?? Date.now(), lastEventAt: input.updatedAt ?? 0,
      feature: featureFrom(input.branch ?? '', input.cwd, place), desktopId: input.desktopId ?? null, isListed: input.isListed ?? !isSpareFolder(input.cwd), pinned: input.isPinned ?? false,
    })
    this.saveSession(session)
    return session
  }

  /** Git can point to a bigger folder than the user allowed. Then the allowed folder is the limit. */
  private keepInside(cwd: string, place: Place): Place {
    if (!this.settings.approvedRoots.length) return place
    const allowed = this.settings.approvedRoots.filter(root => isInside(root, cwd)).sort((a, b) => a.length - b.length)[0]!
    const root = this.asAllowed(place.root) ?? toPosix(allowed)
    return { ...place, root, project: this.asAllowed(place.project) ?? root }
  }

  /** The same folder, written the way the user allowed it. Git gives the real path of a linked folder. */
  private asAllowed(path: string): string | null {
    if (this.isApproved(path)) return path
    for (const root of this.settings.approvedRoots) {
      const below = existsSync(root) ? relativeTo(toPosix(realpathSync(root)), path) : null
      if (below !== null) return below ? `${toPosix(root)}/${below}` : toPosix(root)
    }
    return null
  }

  ensureProject(id: string) {
    if (this.projects.has(id)) return
    const project: Project = { id, root: id, label: projectLabel(id), aiSummaries: false, mappedAt: null }
    this.projects.set(id, project)
    this.db.put('projects', id, project)
    this.send({ type: 'map', value: this.mapOf(id)! })
  }

  isReading = false
  private hasSeenAll = false
  /** One look at all chats. The first look takes small parts, the newest first: with thousands of chats the user sees the important ones at once. */
  async look(snapshots: SessionSnapshot[], afterPart = () => {}) {
    const sorted = newestFirst(snapshots)
    const size = !this.hasSeenAll ? partSize : Math.max(1, sorted.length)
    this.isReading = sorted.length > size
    try {
      for (let start = 0; start === 0 || start < sorted.length; start += size) {
        const part = sorted.slice(start, start + size)
        await this.takeSnapshots(part, sorted)
        await this.readQuietSessions(part)
        this.takeNeeds(part)
        afterPart()
      }
      this.hideLost(sorted)
      this.hasSeenAll = true
    } finally { this.isReading = false }
  }

  /** A chat that is not on this computer any more stays in the database, but not in the list. One bad look must not hide it, so it must be away for some minutes. */
  private hideLost(all: SessionSnapshot[], now = Date.now()) {
    if (!all.length) return
    const known = new Set(all.map(snapshot => this.idOf(snapshot.nativeId)))
    for (const session of this.sessions.values()) {
      if (!session.isListed || known.has(session.id) || this.isBridgeLive(session)) { this.lostSince.delete(session.id); continue }
      const since = this.lostSince.get(session.id) ?? now
      this.lostSince.set(session.id, since)
      if (now - since > lostAfter) this.saveSession({ ...session, isListed: false })
    }
  }

  /** Takes the list of sessions from the adapter, or a part of it. Folders that are not approved stay out of the database. */
  async takeSnapshots(snapshots: SessionSnapshot[], all = snapshots) {
    this.folders = countFolders(all, cwd => this.isApproved(cwd))
    const isNew = ({ nativeId, cwd }: SessionSnapshot) => !this.sessions.has(this.idOf(nativeId)) && this.isApproved(cwd)
    await inGroups([...new Set(snapshots.filter(isNew).map(snapshot => snapshot.cwd))], placesAtOnce, cwd => this.locate(cwd))
    for (const snapshot of snapshots) {
      const session = await this.ensureSession(snapshot)
      if (!session) continue
      if (snapshot.live) this.lastLive.set(session.id, Date.now())
      const next = this.mergeSnapshot(this.sessions.get(session.id)!, snapshot)
      if (!next) continue
      if (next.lastEventAt > session.lastEventAt) this.closeCards(session.id, 'resolved', 'The session sent news', isQuietCard, next.lastEventAt)
      this.saveSession(next)
    }
    const live = all.filter(snapshot => snapshot.live && this.sessions.has(this.idOf(snapshot.nativeId)))
    this.refreshConnections(new Set(live.map(snapshot => this.idOf(snapshot.nativeId))))
    this.lastSync = Date.now()
  }

  /** The adapter knows the time of the last message. While the mod runs, its events are newer than that. */
  private lastEventOf(session: Session, snapshot: SessionSnapshot): number {
    const isFirstLook = !this.lookedAt.has(session.id)
    this.lookedAt.add(session.id)
    // The list of old chats is up to 30 seconds late, so a chat that just closed keeps its newer time.
    const isQuiet = !snapshot.live && Date.now() - Math.max(session.bridgeSeenAt ?? 0, this.lastLive.get(session.id) ?? 0) > 60_000
    if (!snapshot.updatedAt) return session.lastEventAt
    // At the first look the saved time can be wrong. Only a turn that the mod told is newer than the list.
    if (isFirstLook) return Math.max(snapshot.updatedAt, this.isBridgeLive(session) ? session.turnAt : 0)
    return isQuiet ? snapshot.updatedAt : Math.max(session.lastEventAt, snapshot.updatedAt)
  }

  private mergeSnapshot(session: Session, snapshot: SessionSnapshot): Session | null {
    const next = { ...session, title: redact(snapshot.title) || session.title, goal: redact(ownWords(snapshot.goal)) || session.goal, branch: (snapshot.live && this.lastStates.get(session.root)?.branch) || snapshot.branch || session.branch, lastEventAt: this.lastEventOf(session, snapshot), isListed: this.isInList(session, snapshot) }
    if (snapshot.desktopId) Object.assign(next, { desktopId: snapshot.desktopId, surface: 'desktop' })
    if (snapshot.parentId !== undefined) next.parentId = snapshot.parentId === null ? null : this.idOf(snapshot.parentId)
    if (!this.isBridgeLive(session) && snapshot.live && this.adapter.provider === 'claude') {
      next.execution = snapshot.live.status === 'busy' ? 'running' : snapshot.live.status === 'waiting' ? 'blocked' : 'idle'
      next.waitingFor = snapshot.live.waitingFor ?? null
      if (next.execution === 'running' && session.execution !== 'running') Object.assign(next, { isDone: false, aiSummary: null })
    }
    return JSON.stringify(next) === JSON.stringify(session) ? null : next
  }

  /** The start of the program sets this. Without the mod, a chat that is opened cannot take an answer. */
  isModInstalled = () => true
  private liveIds = new Set<string>()
  refreshConnections(live = this.liveIds) {
    // Before the first look, no chat is known as running. A check now would close the cards of all of them.
    if (live === this.liveIds && !this.lastSync) return
    this.liveIds = live
    const now = Date.now()
    const hasMod = this.isModInstalled()
    for (const session of this.sessions.values()) {
      const isBridgeLive = this.isBridgeLive(session, now)
      const connection = isBridgeLive || live.has(session.id) ? 'live' : session.bridgeSeenAt && now - session.bridgeSeenAt < day ? 'disconnected' : 'historical'
      const capabilities = this.adapter.capabilities({ nativeId: session.nativeId, desktopId: session.desktopId, isBridgeLive, isRunning: live.has(session.id), hasMod })
      const isGone = connection !== 'live' && ['running', 'blocked', 'idle', 'discovered'].includes(session.execution)
      const execution = isGone ? (session.execution === 'running' || session.execution === 'blocked' ? 'unknown' : 'stopped') : session.execution
      if (connection === session.connection && execution === session.execution && JSON.stringify(capabilities) === JSON.stringify(session.capabilities)) continue
      this.saveSession({ ...session, connection, capabilities, execution })
      if (connection !== 'live') this.readUntil.delete(session.id)
      if (connection !== 'live') this.closeCards(session.id, 'obsolete', 'The session is not running any more', card => isQuietCard(card) || (card.blocking && card.kind !== 'scope_violation'))
    }
    this.closeOldConflicts()
  }

  /** The mod tells everything that happens while it runs. The transcript tells what was before that. */
  private shouldRead(session: Session, snapshot: SessionSnapshot): boolean {
    const hasMissedTurn = snapshot.live?.status === 'idle' && snapshot.updatedAt > session.turnAt
    if (this.openQuestionWithoutChoices(session)) return true
    if (this.isBridgeLive(session)) return hasMissedTurn
    return snapshot.live !== null || this.isClosedButWaiting(session, snapshot) || this.hasOlderQuestion(session, snapshot)
  }

  private isInList(session: Session, { isListed = true, taskRun }: SessionSnapshot): boolean {
    if (isListed || (this.isBridgeLive(session) && session.surface !== 'sdk')) return true
    if (!taskRun) return false
    const needsUser = taskRun === 'newest' ? isAsk : isDanger
    return [...this.cards.values()].some(card => card.sessionId === session.id && isOpen(card) && needsUser(card))
  }

  private openQuestionWithoutChoices(session: Session): AttentionItem | undefined {
    return [...this.cards.values()].find(card => card.sessionId === session.id && isOpen(card) && isTextQuestion(card) && !card.options.length)
  }

  /** Older versions did not find all choices, so an old card can have no buttons. The text of the chat has them. */
  private addMissingChoices(session: Session, events: AgentEvent[]) {
    const card = this.openQuestionWithoutChoices(session)
    const last = events.findLast(event => event.kind === 'turn.completed')
    if (!card || last?.kind !== 'turn.completed' || last.payload.answer !== card.body) return
    const { title, options } = textQuestionCard(session, last.payload.nextStep?.question ?? card.title, card.body, card.createdAt, last.payload.nextStep)
    if (options.length) this.updateCard(card.id, { title, options, revision: card.revision + 1 })
  }

  /** The chat went on after its question, for example while this program was closed. */
  private hasOlderQuestion(session: Session, snapshot: SessionSnapshot): boolean {
    return [...this.cards.values()].some(card => card.sessionId === session.id && isOpen(card) && isTextQuestion(card) && card.createdAt < snapshot.updatedAt)
  }

  /**
   * Reads the transcript of live sessions that do not run the mod. Reads again only after a change.
   * Also read: a chat that was opened again and did nothing yet, and a closed chat that Claude Desktop marks as waiting. The mod does not tell what was before it.
   */
  async readQuietSessions(snapshots: SessionSnapshot[]) {
    for (const snapshot of snapshots) {
      const session = this.sessions.get(this.idOf(snapshot.nativeId))
      if (!session || !this.shouldRead(session, snapshot)) continue
      const mark = `${snapshot.updatedAt}:${snapshot.live?.status}:${snapshot.live?.waitingFor ?? ''}`
      if (snapshot.live?.status !== 'waiting') this.closeCards(session.id, 'resolved', 'Claude does not wait any more', card => card.kind === 'permission' || card.requestId !== null)
      const isBusyAgain = snapshot.live?.status === 'busy' && Date.now() - (this.lastReads.get(session.id) ?? 0) < busyReadPause
      if (this.readUntil.get(session.id) === mark || isBusyAgain) continue
      this.lastReads.set(session.id, Date.now())
      this.readUntil.set(session.id, mark)
      const events = await this.adapter.readEvents(snapshot.nativeId, snapshot.cwd, snapshot.live).catch(() => [])
      if (events.some(event => event.kind === 'turn.completed')) this.endedWithAnswer.add(session.id)
      else this.endedWithAnswer.delete(session.id)
      const modSawUntil = session.bridgeSeenAt ?? 0
      this.ingest(events.filter(event => event.kind !== 'file.changed' || event.occurredAt > modSawUntil))
      this.addMissingChoices(session, redact(events))
      this.reopenQuestions(session.id, events.flatMap(event => (event.kind === 'question.asked' ? [event.payload.requestId] : [])))
      if (snapshot.live?.status === 'waiting' && snapshot.live.waitingFor !== 'input needed') this.ingest([stateEvent(snapshot)])
    }
  }

  /** Not every request ends with a question mark. Claude Desktop also marks a chat that waits for an action of the user. */
  takeNeeds(snapshots: SessionSnapshot[]) {
    for (const snapshot of snapshots) {
      const { nativeId, needs, live } = snapshot
      const session = this.sessions.get(this.idOf(nativeId))
      if (!session?.turnId || !needs) continue
      const isIdle = live?.status === 'idle' && session.execution === 'idle'
      const isClosed = this.isClosedButWaiting(session, snapshot) && this.endedWithAnswer.has(session.id)
      if (!isIdle && !isClosed) continue
      const isKnown = [...this.cards.values()].some(card => card.sessionId === session.id && card.kind === 'decision' && card.turnId === session.turnId)
      if (isKnown) continue
      const action = redact(needs.action).replace(/\*\*/g, '').replace(/^./, first => first.toUpperCase())
      this.openCard({ ...textQuestionCard(session, action, session.latestAnswer, session.lastEventAt), whyNow: redact(needs.detail) || 'Claude Desktop marks this chat as waiting for you.' })
    }
  }

  // ---- Events ----

  /** Takes events of known sessions. An event that is already stored changes nothing. */
  ingest(events: AgentEvent[]): number {
    let count = 0
    for (const raw of events) {
      const session = this.sessions.get(this.idOf(raw.sessionId))
      if (!session) continue
      const event = this.cleanEvent(redact(raw), session)
      const isNew = this.db.together(() => {
        if (!this.db.addEvent(event, session.id)) return false
        const next = applyEvent(session, event)
        this.sessions.set(next.id, next)
        for (const change of cardsFor(event, next)) this.applyCardChange(change, next, event.occurredAt)
        this.saveSession(event.kind === 'turn.completed' ? { ...next, turnChanged: 0 } : next)
        return true
      })
      if (!isNew) continue
      count += 1
      if (event.kind === 'session.started' && event.payload.replaces) this.keepScope(this.idOf(event.payload.replaces), session.id)
      if (event.kind === 'file.changed') this.checkChanges(this.sessions.get(session.id)!, [event.payload.path], event.occurredAt)
      this.emit('event', event, session.id)
    }
    return count
  }

  private cleanEvent(event: AgentEvent, session: Session): AgentEvent {
    if (event.kind !== 'file.changed' && event.kind !== 'scope.blocked' && event.kind !== 'scope.warned') return event
    const path = pathInRoot(session.root, event.payload.path) ?? toPosix(event.payload.path)
    return { ...event, payload: { ...event.payload, path } } as AgentEvent
  }

  private applyCardChange(change: CardChange, session: Session, at: number) {
    if (change.op === 'close') return this.closeCards(session.id, change.state, change.note, card => card.createdAt <= at && change.when(card), at)
    this.openCard(this.markScope(change.card, session))
  }

  openCard(card: AttentionItem) {
    const old = this.cards.get(card.id)
    if (!old) return this.saveCard(card)
    // The briefing adds its own texts to the buttons. They do not make another question.
    const ownOptions = (item: AttentionItem) => item.options.filter(option => option.source !== 'ai').map(option => ({ ...option, rationale: '' }))
    const content = (item: AttentionItem) => JSON.stringify([item.title, item.body, ownOptions(item), item.paths, item.relatedSessions, item.scopeNote, item.scopeRevision])
    const isSame = content(old) === content(card)
    if (card.kind === 'conflict' && old.state === 'resolved' && isSame) return
    if (isOpen(old)) { if (!isSame) this.saveCard({ ...withoutBriefing(card), createdAt: card.kind === 'review' ? card.createdAt : old.createdAt, revision: old.revision + 1, state: old.state, snoozedUntil: old.snoozedUntil }) }
    else if (card.createdAt >= old.updatedAt || (!isSame && card.createdAt >= old.createdAt && old.state === 'obsolete')) this.saveCard({ ...withoutBriefing(card), revision: old.revision + 1 })
  }

  closeCards(sessionId: string, state: 'resolved' | 'obsolete', note: string, when: (card: AttentionItem) => boolean, at = Date.now()) {
    for (const card of this.cards.values()) {
      if (card.sessionId !== sessionId || !isOpen(card) || !when(card)) continue
      this.saveCard({ ...card, state, stateNote: note, updatedAt: at })
    }
  }

  /** The mod says which questions still wait. A short lost connection must not hide them. */
  reopenQuestions(sessionId: string, requestIds: string[]) {
    for (const card of this.cards.values()) {
      if (card.sessionId !== sessionId || card.state !== 'obsolete' || !card.requestId || !requestIds.includes(card.requestId)) continue
      this.updateCard(card.id, { state: 'new', stateNote: '', revision: card.revision + 1 })
      this.saveSession({ ...this.sessions.get(sessionId)!, execution: 'blocked', waitingFor: 'input needed' })
    }
  }

  // ---- Scope ----

  /** When a question or plan goes outside the scope, the card says so and gets the scope answers first. */
  private markScope(card: AttentionItem, session: Session): AttentionItem {
    const scope = this.scopes.get(session.id)
    const policy = this.policyOf(session)
    const scopeRevision = scope?.revision ?? noScopeRevision
    if (card.kind !== 'decision') return { ...card, scopeRevision }
    const own = card.options.filter(option => !scopeOptionIds.includes(option.id))
    const plain = { ...card, options: own, scopeNote: '', outsidePaths: [], scopeRevision }
    if (!scope || !policy || policy.mode === 'off') return plain
    const paths = findViolations(policy, card.paths)
    const text = [card.title, card.body, ...card.questions.flatMap(question => [question.question, ...question.options.map(option => `${option.label} ${option.description}`)])].join('\n')
    const named = mentionedComponents(text, this.componentsOf(session.projectId)).filter(component => scope.excluded.includes(component.id))
    if (!paths.length && !named.length) return plain
    const target = paths.length ? shorten(paths.join(', '), 160) : named.map(component => component.label).join(', ')
    const expand = paths.length ? [] : named.map(component => component.id)
    const answers = scopeOptions(target, expand).map(option => (card.requestId && option.action === 'message' ? { ...option, action: 'answer' as const } : option))
    return { ...plain, outsidePaths: paths, options: [...answers, ...own], scopeNote: `The agent plans a change outside the approved scope: ${target}. Nothing is changed yet.` }
  }

  setScope(sessionId: string, input: Omit<Scope, 'sessionId' | 'revision' | 'approvedAt' | 'originalText' | 'patterns'>): Scope {
    const session = this.sessions.get(sessionId)
    if (!session) throw new Error('Unknown session')
    const old = this.scopes.get(sessionId)
    const patterns = Object.fromEntries([...input.included, ...input.excluded].map(id => [id, this.components.get(id)?.patterns ?? old?.patterns[id] ?? fail(`Unknown part: ${id}`)]))
    const scope: Scope = { ...input, patterns, sessionId, revision: (old?.revision ?? 0) + 1, originalText: old?.originalText ?? session.goal, approvedAt: Date.now() }
    this.scopes.set(sessionId, scope)
    this.db.put('scopes', sessionId, scope)
    this.db.addScope(sessionId, scope.revision, scope)
    this.db.audit('scope', sessionId, `Revision ${scope.revision}: ${scope.mode}. ${scope.note}`)
    this.saveSession(session)
    this.closeCards(sessionId, 'obsolete', 'The scope changed', card => card.kind === 'scope_violation' && card.scopeRevision < scope.revision)
    for (const card of this.cards.values()) if (card.sessionId === sessionId && card.kind === 'decision' && isOpen(card)) this.openCard(this.markScope(card, session))
    this.checkChanges(session, Object.keys(session.changedPaths))
    this.emit('scope')
    return scope
  }

  /** After /clear the same window goes on as a new session. It keeps the scope of the old one. */
  private keepScope(oldId: string, newId: string) {
    const old = this.scopes.get(oldId)
    const isNew = !this.sessions.get(newId)?.goal && !this.scopes.has(newId)
    if (!old || old.mode === 'off' || !isNew) return
    this.scopes.set(newId, { ...old, sessionId: newId, revision: 0 })
    this.setScope(newId, { ...old, note: 'Taken over from the session before /clear' })
  }

  /** Adds only the paths or parts of one card to the scope. */
  expandScope(card: AttentionItem, components: string[]) {
    const old = this.scopes.get(card.sessionId)
    if (!old) return
    this.setScope(card.sessionId, {
      ...old, included: [...new Set([...old.included, ...components])], excluded: old.excluded.filter(id => !components.includes(id)),
      exemptions: components.length ? old.exemptions : [...new Set([...old.exemptions, ...outsideOf(card)])], note: `Added: ${components.length ? components.map(id => this.components.get(id)?.label ?? id).join(', ') : outsideOf(card).join(', ')}`,
    })
  }

  /** The user refused these plans, so they leave the map. */
  dropPlans(sessionId: string, paths: string[]) {
    const session = this.sessions.get(sessionId)
    if (session) this.saveSession({ ...session, plannedPaths: session.plannedPaths.filter(path => !paths.includes(path)) })
  }

  private checkChanges(session: Session, paths: string[], at = Date.now()) {
    const policy = this.policyOf(session)
    const revision = this.scopes.get(session.id)?.revision ?? 0
    if (policy) for (const path of findViolations(policy, paths)) this.openCard(scopeCard(session, path, revision, at, false))
    this.checkConflicts(session, paths)
  }

  /** One card for each file (or shared part) that two or more live sessions change. */
  private checkConflicts(session: Session, paths: string[]) {
    if (session.connection !== 'live' || isScratch(session.projectId)) return
    const live = [...this.sessions.values()].filter(item => item.projectId === session.projectId && item.connection === 'live')
    for (const path of paths) {
      const users = live.filter(item => path in item.changedPaths)
      if (users.length > 1) this.openConflict(users, `file|${path}`, `${users.length} sessions changed ${path}`, [path], 'verified')
    }
    const shared = this.componentsOf(session.projectId).filter(component => ['shared', 'database'].includes(component.kind))
    const changes = (item: Session, part: ProjectComponent) => Object.keys(item.changedPaths).filter(path => componentOf(path, shared, item.root)?.id === part.id)
    for (const part of shared) {
      if (!paths.some(path => componentOf(path, shared, session.root)?.id === part.id)) continue
      const users = live.filter(item => changes(item, part).length)
      const files = [...new Set(users.flatMap(item => changes(item, part)))].sort()
      if (users.length > 1 && files.length > 1) this.openConflict(users, `part|${part.id}`, `${users.length} sessions change ${part.label}`, files, 'inferred')
    }
  }

  private openConflict(users: Session[], key: string, title: string, paths: string[], confidence: 'verified' | 'inferred') {
    const id = `${users[0]!.projectId}|conflict|${key}`
    const owner = users.find(user => user.id === this.cards.get(id)?.sessionId) ?? users.sort((a, b) => a.id.localeCompare(b.id))[0]!
    const isSameFolder = new Set(users.map(user => user.root)).size < users.length
    this.openCard(newCard(owner, Math.max(...users.map(user => user.lastEventAt)), {
      key, id, kind: 'conflict', turnId: null, confidence, paths, title, body: '', relatedSessions: users.filter(user => user !== owner).map(user => user.id).sort(),
      whyNow: isSameFolder ? 'They work in the same folder, so one can write over the other.' : 'They work in different folders, so the merge can fail.',
      evidence: paths.slice(0, 10).map(path => ({ label: 'Changed file', detail: path, at: owner.lastEventAt })),
    }))
  }

  private closeOldConflicts() {
    const isLive = (id: string) => this.sessions.get(id)?.connection === 'live'
    for (const card of this.cards.values()) {
      if (card.kind !== 'conflict' || !isOpen(card) || [card.sessionId, ...card.relatedSessions].filter(isLive).length > 1) continue
      this.saveCard({ ...card, state: 'obsolete', stateNote: 'Only one of these sessions still runs', updatedAt: Date.now() })
    }
  }

  // ---- Git ----

  /** Compares the working copy with the first look. Files that were already changed are not blamed on a session. */
  takeWorkState(root: string, state: WorkState) {
    const users = [...this.sessions.values()].filter(session => session.root === root && session.connection === 'live')
    const baseline = this.baselines.get(root)
    const previous = this.lastStates.get(root)
    const userIds = users.map(session => session.id).join()
    const isSameUsers = this.lastUsers.get(root) === userIds
    this.lastUsers.set(root, userIds)
    this.lastStates.set(root, state)
    if (!baseline || baseline.branch !== state.branch || !isSameUsers) this.baselines.set(root, state)
    for (const session of users) {
      const next: Session = { ...session, branch: state.branch || session.branch, changedPaths: { ...session.changedPaths } }
      const reverted = previous?.head === state.head ? Object.keys(next.changedPaths).filter(path => previous.files.has(path) && !state.files.has(path)) : []
      const away = this.putAway.get(session.id) ?? {}
      for (const path of reverted) { away[path] = next.changedPaths[path]!; delete next.changedPaths[path] }
      for (const path of Object.keys(away)) {
        if (!state.files.has(path)) continue
        const isOfOther = users.some(user => user.id !== session.id && path in user.changedPaths)
        if (!isOfOther) next.changedPaths[path] = away[path]!
        delete away[path]
      }
      this.putAway.set(session.id, away)
      if (session.pr && previous && previous.branch !== state.branch) { next.pr = null; this.closeCards(session.id, 'obsolete', 'The branch changed', card => card.kind === 'merge') }
      if (baseline && baseline.branch === state.branch && isSameUsers && users.length === 1) for (const path of state.files) if (!baseline.files.has(path)) next.changedPaths[path] ??= 'inferred'
      if (JSON.stringify(next) === JSON.stringify(session)) continue
      this.saveSession(next)
      if (reverted.length) this.closeCards(session.id, 'obsolete', 'The file is back to its old state', card => card.kind === 'scope_violation' && card.paths.every(path => reverted.includes(path)))
      this.checkChanges(next, Object.keys(next.changedPaths).filter(path => !(path in session.changedPaths)))
    }
  }

  // ---- Project map ----

  async buildMap(projectId: string) {
    const project = this.projects.get(projectId)
    if (!project) return
    const manual = this.componentsOf(projectId).filter(component => component.origin === 'manual')
    const found = (await discoverComponents(projectId, project.root)).filter(component => !manual.some(item => item.id === component.id))
    for (const component of this.componentsOf(projectId)) if (component.origin === 'found') { this.components.delete(component.id); this.db.remove('components', component.id) }
    for (const component of found) this.saveComponent(component)
    const components = this.componentsOf(projectId)
    const result = await discoverEdges(project.root, components, path => componentOf(path, components, project.root))
    const manualEdges = (this.edges.get(projectId) ?? []).filter(edge => edge.kind === 'manual')
    this.saveEdges(projectId, [...result.edges, ...manualEdges.filter(edge => !result.edges.some(item => item.from === edge.from && item.to === edge.to))])
    this.mapNotes.set(projectId, `${result.filesRead} code files read${result.wasCut ? ' (stopped at the limit)' : ''}`)
    this.projects.set(projectId, { ...this.projects.get(projectId)!, mappedAt: Date.now() })
    this.db.put('projects', projectId, this.projects.get(projectId))
    this.sendMap(projectId)
  }

  saveComponent(component: ProjectComponent) { this.components.set(component.id, component); this.db.put('components', component.id, component) }
  saveEdges(projectId: string, edges: ProjectEdge[]) { this.edges.set(projectId, edges); this.db.put('edges', projectId, { projectId, edges }) }
  sendMap(projectId: string) {
    const map = this.mapOf(projectId)
    if (map) this.send({ type: 'map', value: map })
    for (const session of this.sessions.values()) if (session.projectId === projectId) this.send({ type: 'session', value: this.viewOf(session) })
  }

  // ---- Settings and timers ----

  saveSettings(change: Partial<Settings>) {
    this.settings = { ...this.settings, ...change }
    this.db.put('settings', 'main', this.settings)
    this.folders = this.folders.map(folder => ({ ...folder, approved: this.isApproved(folder.cwd) }))
    this.removeUnapproved()
    this.emit('scope')
    this.send({ type: 'settings', value: this.settings })
  }

  private removeUnapproved() {
    const gone = [...this.sessions.values()].filter(session => !this.isApproved(session.cwd))
    for (const session of gone) {
      this.sessions.delete(session.id)
      this.scopes.delete(session.id)
      this.readUntil.delete(session.id)
      this.lastReads.delete(session.id)
      for (const card of [...this.cards.values()]) if (card.sessionId === session.id) this.cards.delete(card.id)
      this.emit('forget', session.id)
    }
    if (gone.length) this.db.forgetSessions(gone.map(session => session.id))
    const hasMoved = this.moveInside()
    if (gone.length || hasMoved) this.send({ type: 'reload' })
  }

  /** After a smaller folder list, a session must not read its old, bigger folder. */
  private moveInside(): boolean {
    let hasMoved = false
    for (const session of this.sessions.values()) {
      if (this.isApproved(session.root) && this.isApproved(session.projectId)) continue
      hasMoved = true
      const place = this.keepInside(session.cwd, { root: session.root, project: session.projectId, isGit: true })
      const inside = (path: string) => pathInRoot(place.root, `${session.root}/${path}`)
      const below = pathInRoot(session.root, place.root) ?? ''
      this.moveScope(session.id, glob => inside(glob) || (inside(glob) === '' || (below && matchesGlob(glob, below, session.root)) ? '**' : glob))
      this.ensureProject(place.project)
      this.saveSession({
        ...session, root: place.root, projectId: place.project, plannedPaths: session.plannedPaths.map(inside).filter(path => path !== null),
        changedPaths: Object.fromEntries(Object.entries(session.changedPaths).flatMap(([path, source]) => { const next = inside(path); return next ? [[next, source]] : [] })),
      })
      for (const card of this.cards.values()) if (card.sessionId === session.id) this.saveCard({ ...card, projectId: place.project })
    }
    const used = new Set([...this.sessions.values()].map(session => session.projectId))
    for (const id of [...this.projects.keys()]) if (!used.has(id) && !this.isApproved(id)) this.forgetProject(id)
    return hasMoved
  }

  /** The path rules start from the session's folder, so they move with it. */
  private moveScope(sessionId: string, move: (glob: string) => string) {
    const old = this.scopes.get(sessionId)
    if (!old) return
    const patterns = Object.fromEntries(Object.entries(old.patterns).map(([id, globs]) => [id, globs.map(move)]))
    const scope: Scope = { ...old, patterns, includedPaths: old.includedPaths.map(move), excludedPaths: old.excludedPaths.map(move), exemptions: old.exemptions.map(move) }
    this.scopes.set(sessionId, scope)
    this.db.put('scopes', sessionId, scope)
  }

  private forgetProject(id: string) {
    this.projects.delete(id)
    this.edges.delete(id)
    this.db.remove('projects', id)
    this.db.remove('edges', id)
    for (const component of this.componentsOf(id)) { this.components.delete(component.id); this.db.remove('components', component.id) }
  }

  /** Marks long silence. Silence is not proof, so the card says only what was seen. */
  checkSilence(now = Date.now()) {
    if (!this.lastSync) return
    for (const session of this.sessions.values()) {
      if (session.execution !== 'running' || session.connection !== 'live' || !session.lastEventAt) continue
      const minutes = Math.floor((now - session.lastEventAt) / 60_000)
      if (minutes < this.settings.stuckMinutes) continue
      this.openCard(newCard(session, session.lastEventAt, { key: `quiet|${session.turnId}`, kind: 'stuck', confidence: 'inferred', title: `No news for more than ${this.settings.stuckMinutes} minutes`, body: '', whyNow: 'The session says it runs, but it sent no new event. A long command can also look like this.', evidence: [{ label: 'Last event', detail: new Date(session.lastEventAt).toISOString(), at: session.lastEventAt }] }))
    }
  }

  takePullRequest(sessionId: string, pr: Session['pr']) {
    const session = this.sessions.get(sessionId)
    if (!session || JSON.stringify(session.pr) === JSON.stringify(pr)) return
    this.saveSession({ ...session, pr })
    if (pr?.ready) this.openCard(newCard(session, Date.now(), { key: `merge|${pr.number}`, kind: 'merge', title: `Pull request ${pr.number} can be merged`, body: '', whyNow: 'All checks passed and GitHub sees no conflict. Merge it on GitHub.', evidence: [{ label: 'Pull request', detail: pr.url, at: Date.now() }] }))
    else this.closeCards(sessionId, 'obsolete', `Pull request: ${pr?.note ?? 'gone'}`, card => card.kind === 'merge')
  }

  /** Live sessions keep their closed cards. Else a question from the transcript would come back as new. */
  forgetOld(time: number) {
    this.db.deleteOlderThan(time, [...this.sessions.values()].filter(session => session.connection === 'live').map(session => session.id))
    for (const card of [...this.cards.values()]) {
      if (isOpen(card) || card.updatedAt >= time || this.sessions.get(card.sessionId)?.connection === 'live') continue
      this.cards.delete(card.id)
      this.db.remove('cards', card.id)
    }
  }

  saveAiSummary(sessionId: string, summary: Session['aiSummary']) {
    const session = this.sessions.get(sessionId)
    if (session && summary) this.saveSession({ ...session, aiSummary: redact(summary) })
  }
}



function featureFrom(branch: string, cwd: string, place: Place): string {
  const name = branch.replace(/^(feature|feat|fix|bugfix|chore|claude|worktree)[/-]/i, '').replace(/-[0-9a-f]{5,}$/i, '')
  if (name && !['main', 'master', 'develop', 'HEAD'].includes(name)) return shorten(name.replace(/[-_/]+/g, ' ').replace(/^./, first => first.toUpperCase()), 50)
  const below = pathInRoot(place.root, cwd)
  return below ? below.split('/').slice(0, 2).join(' / ') : 'General'
}

/** The files of a card that are outside the scope. */
export const outsideOf = (card: AttentionItem) => (card.kind === 'scope_violation' ? card.paths : card.outsidePaths)

function fail(message: string): never { throw new Error(message) }

function countFolders(snapshots: SessionSnapshot[], isApproved: (cwd: string) => boolean): FolderInfo[] {
  const folders = new Map<string, FolderInfo>()
  for (const { cwd, live } of snapshots) {
    const path = toPosix(cwd)
    const folder = folders.get(path) ?? { cwd: path, count: 0, live: 0, approved: isApproved(path) }
    folder.count += 1
    if (live) folder.live += 1
    folders.set(path, folder)
  }
  return [...folders.values()].sort((a, b) => b.live - a.live || b.count - a.count)
}

function stateEvent(snapshot: SessionSnapshot): AgentEvent {
  const at = Date.now()
  return { eventId: `list:${snapshot.nativeId}:${at}`, source: 'claude-agents', sessionId: snapshot.nativeId, seq: 0, occurredAt: at, schemaVersion: 1, kind: 'session.state', payload: snapshot.live! }
}
