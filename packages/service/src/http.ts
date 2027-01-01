import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { extname, join, normalize, sep } from 'node:path'
import { z } from 'zod'
import { parseEvent, redact, type ProjectComponent } from '@acc/core'
import type { ActionRouter } from './actions'
import type { Auth } from './auth'
import type { BridgeInstaller } from './bridge-install'
import type { Briefings } from './briefings'
import type { Engine, Patch } from './engine'
import { readDiff } from './git'
import type { PhoneNews } from './phone-news'
import { familyFacts, pullRequestList } from './family'
import { addStates } from './pull-requests'
import { costView } from './usage'
import { tabView } from './tab'
import type { PhoneAccess, PhoneAccessState } from './tailscale'

export type AppParts = { engine: Engine; router: ActionRouter; auth: Auth; installer: BridgeInstaller; phoneAccess: PhoneAccess; phoneNews: PhoneNews; briefings: Briefings; webDir: string; mode: 'real' | 'fixtures'; version: string; status: () => unknown; refresh: () => Promise<void>; port: () => number; stop: () => void }
type Context = { request: IncomingMessage; response: ServerResponse; url: URL; body: unknown }
type Route = (context: Context) => unknown | Promise<unknown>

class HttpError extends Error { constructor(readonly status: number, message: string) { super(message) } }
const maxBody = 5_000_000
const files: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' }
const secretPath = /(^|\/)(\.env[^/]*|[^/]*\.(pem|key|p12|pfx)|id_[a-z0-9]+)$/i

const syncBody = z.object({ sessionId: z.string().min(1).max(100), bootId: z.number().default(0), desktopId: z.string().max(100).optional(), cwd: z.string().max(4000), turnId: z.string().nullable(), events: z.array(z.unknown()).max(1000), results: z.array(z.object({ id: z.string(), ok: z.boolean(), error: z.string() })), received: z.array(z.string()), open: z.array(z.string()) })
export type SyncBody = z.infer<typeof syncBody>
const actionBody = z.object({ sessionId: z.string(), cardId: z.string().optional(), revision: z.number().optional(), optionId: z.string().optional(), text: z.string().max(50_000).optional(), answers: z.record(z.string(), z.string()).optional(), key: z.string().min(8).max(100), confirmed: z.boolean().optional(), back: z.string().max(100).optional() })
const cardBody = z.object({ id: z.string(), do: z.enum(['present', 'snooze', 'wake', 'done', 'brief']), minutes: z.number().positive().optional() })
const sessionBody = z.object({ id: z.string(), titleOverride: z.string().max(200).nullable().optional(), featureOverride: z.string().max(100).nullable().optional(), pinned: z.boolean().optional(), tags: z.array(z.string().max(60)).max(30).optional(), isDone: z.boolean().optional() })
const globs = z.array(z.string().min(1).max(300)).max(200)
const scopeBody = z.object({ sessionId: z.string(), included: z.array(z.string()), excluded: z.array(z.string()), includedPaths: globs, excludedPaths: globs, exemptions: globs, mode: z.enum(['off', 'warn', 'enforce']), note: z.string().max(500) })
const settingsBody = z.object({ approvedRoots: z.array(z.string().min(1)).optional(), autoOpen: z.enum(['off', 'urgent', 'all']).optional(), quietFrom: z.string().optional(), quietTo: z.string().optional(), stuckMinutes: z.number().min(1).optional(), retentionDays: z.number().min(1).optional(), notifications: z.boolean().optional(), githubLinks: z.boolean().optional(), aiSummariesPerHour: z.number().min(0).optional(), briefings: z.boolean().optional() })
const componentBody = z.object({ id: z.string().optional(), projectId: z.string(), label: z.string().min(1).max(80), kind: z.enum(['frontend', 'backend', 'database', 'rag', 'agents', 'voice', 'integration', 'auth', 'infra', 'tests', 'shared', 'docs', 'other']), patterns: globs, sensitive: z.boolean() })
const edgeBody = z.object({ projectId: z.string(), from: z.string(), to: z.string(), remove: z.boolean().optional() })
const loginBody = z.object({ code: z.string().max(200), name: z.string().min(1).max(60).optional() })
const pushBody = z.object({ target: z.object({ endpoint: z.url({ protocol: /^https$/ }).max(2000), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }) }).nullable() })
/** GitHub is slower than the files of the chat, so its states come with a second call. */
const factsBody = z.object({ id: z.string(), withStates: z.boolean().optional() })
const tabBody = z.object({ sessionId: z.string().min(1).max(100) })
/** The tab inside Claude can do these things of the page. */
const tabActions: Record<string, string> = { '/bridge/tab/answer': '/api/action', '/bridge/tab/card': '/api/card', '/bridge/tab/open': '/api/open', '/bridge/tab/facts': '/api/facts', '/bridge/tab/family': '/api/family', '/bridge/tab/prs': '/api/prs' }
const layoutBody = z.object({ id: z.string().max(300), value: z.unknown() })

export function syncBridge({ engine, router }: Pick<AppParts, 'engine' | 'router'>, input: SyncBody) {
  let session = engine.sessions.get(engine.idOf(input.sessionId))
  if (!session) return null
  const isFirst = !engine.isBridgeLive(session)
  const surface = input.desktopId ? 'desktop' : session.surface
  session = { ...session, bridgeSeenAt: Date.now(), desktopId: input.desktopId ?? session.desktopId, surface, turnId: input.turnId ?? session.turnId }
  if (isFirst || session.desktopId !== engine.sessions.get(session.id)!.desktopId) engine.saveSession({ ...session, connection: 'live', capabilities: engine.adapter.capabilities({ nativeId: session.nativeId, desktopId: session.desktopId, isBridgeLive: true }) })
  else engine.sessions.set(session.id, session)
  engine.ingest(input.events.map(parseEvent).filter(event => event !== null))
  engine.reopenQuestions(session.id, input.open)
  const actions = router.exchange(engine.sessions.get(session.id)!, input.bootId, input.results, input.received, input.open)
  return { policy: engine.policyOf(engine.sessions.get(session.id)!), actions: actions.map(({ id, payload }) => ({ id, payload })) }
}

export function createApp(parts: AppParts): Server {
  const { engine, router, auth, phoneAccess } = parts
  /** Calls through Tailscale come with this address. It is kept, so the phone works again right after a restart. */
  let phoneAddress = engine.db.get<{ address: string }>('settings', 'phone')?.address ?? ''
  const phonesOf = (request: IncomingMessage, state: PhoneAccessState) => {
    if (state.step === 'on') phoneAddress = state.address
    if (state.step === 'ready') phoneAddress = ''
    engine.db.put('settings', 'phone', { address: phoneAddress })
    return { ...state, phones: auth.phones.map(({ id, name, addedAt, push }) => ({ id, name, addedAt, hasNews: push !== null })), ownId: auth.phoneOf(request)?.id ?? null, pushKey: auth.pushKeys.publicKey }
  }
  const tellProblem = (error: Error) => fail(400, error.message)
  /** A lost phone must not let other devices in. */
  const needComputer = (request: IncomingMessage) => { if (auth.phoneOf(request)) fail(403, 'Do this on the computer.') }
  const need = <T>(schema: z.ZodType<T>, body: unknown): T => {
    const result = schema.safeParse(body)
    if (!result.success) throw new HttpError(400, 'The request has a wrong shape.')
    return result.data
  }
  const sessionOf = (id: string | null) => engine.sessions.get(id ?? '') ?? fail(404, 'This session is not known.')

  /** One takes about 10 seconds. The page and the tab see it on the card when it is ready. */
  const startBriefing = (id: string) => { void parts.briefings.make(id); return { ok: true } }

  const reads: Record<string, Route> = {
    '/api/state': () => snapshot(parts),
    '/api/transcript': ({ url }) => { const session = sessionOf(url.searchParams.get('id')); return engine.adapter.transcript(session.nativeId, session.cwd) },
    '/api/activity': ({ url }) => engine.db.eventsOf(sessionOf(url.searchParams.get('id')).id),
    '/api/scope-history': ({ url }) => engine.db.scopeHistory(sessionOf(url.searchParams.get('id')).id),
    '/api/diff': async ({ url }) => {
      const session = sessionOf(url.searchParams.get('id'))
      const path = url.searchParams.get('path') ?? ''
      if (!(path in session.changedPaths) || /^([A-Za-z]:|\/)/.test(path)) fail(404, 'This file is not in the list of changed files.')
      return { diff: secretPath.test(path) ? 'This file can hold secrets. It is not shown.' : await readDiff(session.root, path) }
    },
    '/api/audit': () => engine.db.auditRows(),
    '/api/export': () => engine.db.exportAll(),
    '/api/phones': async ({ request }) => phonesOf(request, await phoneAccess.read()),
    '/api/stream': context => stream(engine, context, () => auth.isBrowser(context.request)),
  }
  const writes: Record<string, Route> = {
    '/api/action': ({ body }) => router.submit(need(actionBody, body)),
    '/api/open': async ({ body }) => { const session = sessionOf(need(z.object({ id: z.string() }), body).id); return engine.adapter.open(session) },
    '/api/facts': async ({ body }) => { const { id, withStates } = need(factsBody, body); const facts = await engine.adapter.facts(sessionOf(id).nativeId); return redact({ ...facts, prs: withStates && parts.mode === 'real' ? await addStates(facts.prs) : facts.prs }) },
    '/api/family': async ({ body }) => { const { id, withStates } = need(factsBody, body); return redact(await familyFacts(engine, sessionOf(id).id, withStates === true && parts.mode === 'real')) },
    '/api/prs': async ({ body }) => redact(await pullRequestList(engine, need(z.object({ withStates: z.boolean() }), body).withStates)),
    '/api/costs': async ({ body }) => redact(await costView(engine, need(z.object({ days: z.union([z.literal(7), z.literal(30)]) }), body).days)),
    '/api/card': ({ body }) => { const input = need(cardBody, body); return input.do === 'brief' ? startBriefing(input.id) : changeCard(engine, input) },
    '/api/session': ({ body }) => { const { id, ...change } = need(sessionBody, body); engine.saveSession({ ...sessionOf(id), ...change }); return { ok: true } },
    '/api/scope': ({ body }) => { const input = need(scopeBody, body); const { sessionId, ...scope } = input; sessionOf(sessionId); return engine.setScope(sessionId, scope) },
    '/api/settings': async ({ body }) => { engine.saveSettings(need(settingsBody, body)); await parts.refresh(); return engine.settings },
    '/api/refresh': async () => { await parts.refresh(); return { ok: true } },
    '/api/project': ({ body }) => { const input = need(z.object({ id: z.string(), label: z.string().min(1).max(80).optional(), aiSummaries: z.boolean().optional() }), body); const project = engine.projects.get(input.id) ?? fail(404, 'This project is not known.'); const next = { ...project, ...input }; engine.projects.set(project.id, next); engine.db.put('projects', project.id, next); engine.sendMap(project.id); return next },
    '/api/map/build': async ({ body }) => { await engine.buildMap(need(z.object({ id: z.string() }), body).id); return { ok: true } },
    '/api/component': ({ body }) => { const input = need(componentBody, body); const component: ProjectComponent = { ...input, id: input.id ?? `${input.projectId}#own-${Date.now()}`, origin: 'manual' }; engine.saveComponent(component); engine.sendMap(input.projectId); return component },
    '/api/component/remove': ({ body }) => { const { id } = need(z.object({ id: z.string() }), body); const component = engine.components.get(id) ?? fail(404, 'This part is not known.'); engine.components.delete(id); engine.db.remove('components', id); engine.saveEdges(component.projectId, (engine.edges.get(component.projectId) ?? []).filter(edge => edge.from !== id && edge.to !== id)); engine.sendMap(component.projectId); return { ok: true } },
    '/api/edge': ({ body }) => { const input = need(edgeBody, body); const others = (engine.edges.get(input.projectId) ?? []).filter(edge => edge.from !== input.from || edge.to !== input.to); engine.saveEdges(input.projectId, input.remove ? others : [...others, { from: input.from, to: input.to, kind: 'manual', confidence: 'verified', count: 1 }]); engine.sendMap(input.projectId); return { ok: true } },
    '/api/layout': ({ body }) => { const input = need(layoutBody, body); engine.db.put('layout', input.id, { id: input.id, value: input.value }); return { ok: true } },
    '/api/phones/connect': async ({ request }) => { needComputer(request); const state = await phoneAccess.connect().catch(tellProblem); engine.db.audit('phone', '', 'Turned on phone access'); return phonesOf(request, state) },
    '/api/phones/disconnect': async ({ request }) => { needComputer(request); const state = await phoneAccess.disconnect().catch(tellProblem); engine.db.audit('phone', '', 'Turned off phone access'); return phonesOf(request, state) },
    '/api/phones/code': ({ request }) => { needComputer(request); const code = auth.newPhoneCode(); return { code, link: `${phoneAddress || fail(400, 'Phone access is off.')}/?code=${code}` } },
    '/api/phones/remove': async ({ request, body }) => { auth.removePhone(need(z.object({ id: z.string() }), body).id); engine.db.audit('phone', '', 'Removed a phone'); return phonesOf(request, await phoneAccess.read()) },
    '/api/phones/news': async ({ request, body }) => { const { target } = need(pushBody, body); const phone = auth.phoneOf(request) ?? fail(400, 'This works only on a phone.'); auth.setPush(phone.id, target); if (target && (await parts.phoneNews.tellOne(phone.id, { title: 'Messages are on', body: 'You get one when a chat waits for you.', cardId: '' })) !== 'sent') { auth.setPush(phone.id, null); fail(400, 'The message service of this phone did not take the test message. Try again.') } return phonesOf(request, await phoneAccess.read()) },
    '/api/bridge/install': () => { if (parts.mode === 'fixtures') fail(400, 'Not possible with example data.'); parts.installer.install(); engine.db.audit('bridge', '', 'Installed the Claude mod'); return parts.installer.state() },
    '/api/bridge/remove': () => { if (parts.mode === 'fixtures') fail(400, 'Not possible with example data.'); parts.installer.remove(); engine.db.audit('bridge', '', 'Removed the Claude mod'); return parts.installer.state() },
  }

  const ownAddresses = () => [`http://127.0.0.1:${parts.port()}`, `http://localhost:${parts.port()}`, phoneAddress].filter(Boolean)
  const isKnownHost = (host: string | undefined) => ownAddresses().some(address => new URL(address).host === host)

  const isFromPhone = (request: IncomingMessage) => phoneAddress !== '' && request.headers.host === new URL(phoneAddress).host

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (!isKnownHost(request.headers.host)) fail(403, 'Unknown host.')
    if (url.pathname === '/health') return sendJson(response, { app: 'agent-control-center', mode: parts.mode, version: parts.version })
    if (url.pathname === '/local/code') { if (!auth.isLocal(request)) fail(401, 'No access.'); return sendJson(response, { code: auth.newCode() }) }
    if (url.pathname === '/local/stop') { if (!auth.isLocal(request)) fail(401, 'No access.'); response.on('finish', parts.stop); return sendJson(response, { ok: true }) }
    if (url.pathname === '/local/login') { const { code, name } = need(loginBody, await readBody(request)); const key = auth.useCode(code, name) ?? fail(401, isFromPhone(request) ? 'This code is wrong or too old, or it was used before. On the computer, press "Add a phone" again.' : 'This start link is old. Start the program again, or type /control-center in Claude.'); return sendJson(response, { key }) }
    if (url.pathname === '/bridge/sync') {
      if (request.method !== 'POST' || !auth.isBridge(request)) fail(401, 'No access.')
      const input = need(syncBody, await readBody(request))
      if (parts.mode === 'real') await engine.ensureSession({ nativeId: input.sessionId, cwd: input.cwd })
      return sendJson(response, syncBridge(parts, input) ?? fail(403, 'This folder is not approved.'))
    }
    if (url.pathname === '/bridge/tab' || tabActions[url.pathname]) {
      if (request.method !== 'POST' || !auth.isBridge(request)) fail(401, 'No access.')
      const body = await readBody(request)
      if (url.pathname === '/bridge/tab') return sendJson(response, tabView(engine, need(tabBody, body).sessionId))
      return sendJson(response, (await writes[tabActions[url.pathname]!]!({ request, response, url, body })) ?? { ok: true })
    }
    if (!url.pathname.startsWith('/api/')) return sendFile(parts.webDir, url.pathname, response)
    if (!auth.isBrowser(request)) fail(401, 'Please start the dashboard again: open its start file, or type /control-center in Claude.')
    if (request.method === 'GET') {
      const route = reads[url.pathname] ?? fail(404, 'Unknown address.')
      const result = await route({ request, response, url, body: null })
      return result === undefined ? undefined : sendJson(response, result)
    }
    const origin = request.headers.origin
    if (request.method !== 'POST' || (origin && !ownAddresses().includes(origin))) fail(403, 'This request did not come from the dashboard.')
    const route = writes[url.pathname] ?? fail(404, 'Unknown address.')
    sendJson(response, (await route({ request, response, url, body: await readBody(request) })) ?? { ok: true })
  }

  return createServer((request, response) => {
    handle(request, response).catch(error => {
      if (response.headersSent) return response.destroy()
      const status = error instanceof HttpError ? error.status : 500
      if (status === 500) console.error(error)
      sendJson(response, { error: status === 500 ? 'Something went wrong. Look at the program window, or at service.log in the data folder.' : error.message }, status)
    })
  })
}

function fail(status: number, message: string): never { throw new HttpError(status, message) }

function snapshot({ engine, router, installer, mode, version, status }: AppParts) {
  const recent = Date.now() - 7 * 86_400_000
  return {
    mode, version, status: status(), settings: engine.settings, folders: engine.folders, bridge: installer.state(),
    sessions: [...engine.sessions.values()].map(session => engine.viewOf(session)),
    cards: [...engine.cards.values()].filter(card => card.updatedAt > recent || !['resolved', 'obsolete'].includes(card.state)),
    actions: [...router.actions.values()].filter(action => action.createdAt > recent),
    maps: [...engine.projects.keys()].map(id => engine.mapOf(id)),
    layout: Object.fromEntries(engine.db.all<{ id: string; value: unknown }>('layout').map(row => [row.id, row.value])),
  }
}

const closedByUser = 'You closed it'
function changeCard(engine: Engine, input: z.infer<typeof cardBody>) {
  const card = engine.cards.get(input.id) ?? fail(404, 'This card is not known.')
  const isUndo = input.do === 'wake' && card.stateNote === closedByUser
  if (['resolved', 'obsolete', 'sending'].includes(card.state) && !isUndo) return { ok: false }
  if (input.do === 'present' && card.state === 'new') engine.updateCard(card.id, { state: 'presented' })
  if (input.do === 'snooze') engine.updateCard(card.id, { state: 'deferred', snoozedUntil: Date.now() + (input.minutes ?? 60) * 60_000 })
  if (input.do === 'wake') engine.updateCard(card.id, { state: 'presented', stateNote: '', snoozedUntil: null })
  if (input.do === 'done') { engine.updateCard(card.id, { state: 'resolved', stateNote: closedByUser }); engine.db.audit('close', card.sessionId, card.title) }
  return { ok: true }
}

/** Sends changes to the browser. Many changes of the same thing in a short time become one. */
function stream(engine: Engine, { request, response }: Context, isAllowed: () => boolean) {
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
  response.write(': hello\n\n')
  const waiting = new Map<string, Patch>()
  const keep = (patch: Patch) => { const value = 'value' in patch ? (patch.value as any) : null; waiting.set(`${patch.type}:${value?.id ?? value?.project?.id ?? ''}`, patch) }
  const flush = setInterval(() => { if (!isAllowed()) return response.destroy(); if (waiting.size) { response.write(`data: ${JSON.stringify([...waiting.values()])}\n\n`); waiting.clear() } }, 120)
  const beat = setInterval(() => response.write(': beat\n\n'), 20_000)
  engine.on('patch', keep)
  request.on('close', () => { clearInterval(flush); clearInterval(beat); engine.off('patch', keep) })
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) { size += chunk.length; if (size > maxBody) fail(413, 'The request is too big.'); chunks.push(chunk) }
  try { return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {} } catch { return fail(400, 'The request is not JSON.') }
}

function sendJson(response: ServerResponse, value: unknown, status = 200) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(JSON.stringify(value))
}

function sendFile(webDir: string, pathname: string, response: ServerResponse) {
  const wanted = normalize(join(webDir, decodeURIComponent(pathname === '/' ? '/index.html' : pathname)))
  if (!wanted.startsWith(webDir + sep) || !existsSync(wanted) || !statSync(wanted).isFile()) fail(404, 'Not found.')
  response.writeHead(200, {
    'content-type': files[extname(wanted)] ?? 'application/octet-stream', 'cache-control': pathname.startsWith('/assets/') ? 'max-age=31536000, immutable' : 'no-cache', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  })
  createReadStream(wanted).pipe(response)
}
