import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isQuietTime, type AttentionItem } from '@acc/core'
import { CardSheet } from './CardSheet'
import { isInList, matches, noFilters, nextCard, queueOf, type Filters } from './filters'
import { Costs } from './Costs'
import { FilterBar } from './FilterBar'
import { Home } from './Home'
import { ImpactMap } from './ImpactMap'
import { isAsk, nameOf } from './labels'
import { PullRequests } from './PullRequests'
import { SessionMap } from './SessionMap'
import { SessionSheet } from './SessionSheet'
import { SessionTable } from './SessionTable'
import { SettingsPanel } from './SettingsPanel'
import { isPhone } from './device'
import { startPhone } from './phone'
import { CodeForm, PhoneTips } from './PhoneStart'
import { useBackButton } from './back-button'
import { post, useApp, useIsLoggedOut, useLoadError } from './store'
import { useMedia, useNow } from './ui'

export type View = 'home' | 'table' | 'prs' | 'costs' | 'sessions' | 'impact' | 'focus'
const views: { id: View; label: string }[] = [{ id: 'home', label: 'Home' }, { id: 'table', label: 'All chats' }, { id: 'prs', label: 'Pull requests' }, { id: 'costs', label: 'Costs' }, { id: 'sessions', label: 'Map' }, { id: 'impact', label: 'Project impact' }]
const isTyping = () => document.activeElement?.matches('input, textarea, select, [contenteditable]') ?? false

export function App() {
  const app = useApp()
  const error = useLoadError()
  const isLoggedOut = useIsLoggedOut()
  const now = useNow(15_000)
  const [view, setView] = useState<View>('home')
  const [filters, setFilters] = useState<Filters>(noFilters)
  const [cardId, setCardId] = useState<string | null>(null)
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  const [impactProject, setImpactProject] = useState('')
  const [toast, setToast] = useState<{ text: string; cardId: string } | null>(null)
  const search = useRef<HTMLInputElement>(null)
  const isNarrow = useMedia('(max-width: 1000px)')
  const hasFilterBar = view === 'table' || view === 'sessions'

  const queue = useMemo(() => (app ? queueOf(app.cards, app.sessions, now).filter(item => app.sessions.get(item.card.sessionId)?.isListed) : []), [app?.cards, app?.sessions, now])
  const asking = useMemo(() => new Set(queue.filter(item => isAsk(item.card)).map(item => item.card.sessionId)), [queue])
  /** Filters work only where the user sees them. The search box is always there. */
  const filtersHere = useMemo(() => (hasFilterBar ? filters : { ...noFilters, search: filters.search }), [hasFilterBar, filters])
  const shown = useMemo(() => new Set(app ? [...app.sessions.values()].filter(session => matches(session, filtersHere, now, asking)).map(session => session.id) : []), [app?.sessions, filtersHere, now, asking])
  const listed = useMemo(() => app && { ...app, sessions: new Map([...app.sessions].filter(([, session]) => isInList(session, filtersHere))) }, [app, filtersHere.list])
  const points = useMemo(() => queue.filter(item => shown.has(item.card.sessionId)), [queue, shown])
  const card = cardId ? app?.cards.get(cardId) : undefined
  /** Questions and results are two lines. Next and Previous stay in the same line. */
  const line = useMemo(() => {
    const asks = points.filter(item => isAsk(item.card))
    const looks = points.filter(item => !isAsk(item.card))
    return card ? (isAsk(card) ? asks : looks) : asks.length ? asks : looks
  }, [points, card])
  const at = line.findIndex(item => item.card.id === cardId)
  /** The line as it was when the open card was in it. */
  const oldLine = useRef<string[]>([])
  useEffect(() => { if (!cardId) oldLine.current = []; else if (at >= 0) oldLine.current = line.map(item => item.card.id) }, [cardId, at, line])

  const openCard = useCallback((item: AttentionItem | undefined) => {
    setCardId(item?.id ?? null)
    setSessionId(item?.sessionId ?? null)
    if (!item) return
    // A card that opened by itself while nobody looks is not seen yet, so the phone still gets a message.
    if (item.state === 'new' && document.hasFocus()) void post('/api/card', { id: item.id, do: 'present' }).catch(() => {})
  }, [])
  const openSession = useCallback((id: string | null) => { setSessionId(id); setCardId(null); setView(current => (current === 'focus' ? 'home' : current)) }, [])
  const step = useCallback((by: number) => openCard(nextCard(line.map(item => item.card), cardId, oldLine.current, by)), [line, cardId, openCard])
  /** Takes a card out of the line, shows the next one, and offers a way back. */
  const putAway = useCallback((what: 'snooze' | 'done') => {
    if (!card) return
    void post('/api/card', { id: card.id, do: what, minutes: 60 }).catch(() => {})
    setToast({ text: what === 'snooze' ? 'You see it again in 1 hour.' : 'Marked as done.', cardId: card.id })
    const rest = line.filter(item => item.card.id !== card.id)
    openCard(rest[Math.max(0, at) % Math.max(1, rest.length)]?.card)
  }, [card, line, at, openCard])
  const undo = async () => { if (toast) await post('/api/card', { id: toast.cardId, do: 'wake' }).catch(() => {}); openCard(toast ? app?.cards.get(toast.cardId) : undefined); setToast(null) }
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(null), 8000); return () => clearTimeout(timer) }, [toast])

  useAutoOpen(points, cardId !== null || sessionId !== null || showSettings, openCard)
  useNotifications(queue, app?.sessions)
  useEffect(() => { document.title = asking.size ? `(${asking.size}) Agent Control Center` : 'Agent Control Center' }, [asking.size])
  useEffect(() => { if (view === 'focus' && !card && line[0]) openCard(line[0].card) }, [view, card, line, openCard])
  /** A message on the phone brings the user to its card. */
  const [wantedCard, setWantedCard] = useState(() => new URLSearchParams(location.search).get('card') ?? '')
  useEffect(() => { if (location.search) history.replaceState(null, '', '/'); startPhone(id => { setShowSettings(false); if (id) setWantedCard(id); else { openSession(null); setView('home') } }) }, [openSession])
  /** After a sleep, the app knows the new card only some moments later. */
  const wanted = app?.cards.get(wantedCard)
  useEffect(() => { if (wanted) { openCard(wanted); setWantedCard('') } }, [wanted, openCard])
  const hasSheet = cardId !== null || sessionId !== null
  useBackButton(Number(view !== 'home') + Number(hasSheet) + Number(showSettings), () => { if (showSettings) setShowSettings(false); else if (hasSheet || view === 'focus') openSession(null); else setView('home') })
  const side = useRef<HTMLElement>(null)
  useFocusMove(cardId ?? sessionId, side)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { if (isTyping()) (document.activeElement as HTMLElement).blur(); else if (showSettings) setShowSettings(false); else openSession(null); return }
      if (isTyping() || event.ctrlKey || event.metaKey || event.altKey || showSettings) return
      if (event.key === '/') { event.preventDefault(); search.current?.focus() }
      if (event.key === 'j') step(1)
      if (event.key === 'k') step(-1)
      if (event.key === 's') putAway('snooze')
      if (event.key === 'o' && sessionId) void post('/api/open', { id: sessionId }).catch(() => {})
      if (event.key === 'f') setView(current => (current === 'focus' ? 'home' : 'focus'))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [step, putAway, sessionId, openSession, showSettings])

  if (!app || !listed) return <main className="blank"><h1>Agent Control Center</h1>{isPhone && isLoggedOut ? <CodeForm /> : <p>{error || 'Loading…'}</p>}</main>

  const broken = app.status.health.filter(item => !item.ok && item.id !== 'bridge')
  const selected = sessionId ? app.sessions.get(sessionId) : undefined
  const openSettings = () => setShowSettings(true)
  const showMap = () => setView('impact')
  const sheet = card
    ? <CardSheet key={card.id} card={card} app={app} asking={asking} onNext={() => step(1)} onPutAway={putAway} onOpenSession={openSession} onShowMap={showMap} onSettings={openSettings} />
    : selected ? <SessionSheet key={selected.id} session={selected} app={app} asking={asking} onOpenSession={openSession} onOpenCard={openCard} onShowMap={showMap} onSettings={openSettings} /> : null
  const steps = card && line.length > (at >= 0 ? 1 : 0) && <span className="steps"><button className="button" onClick={() => step(-1)} title="Shortcut: K">Previous</button><span>{at >= 0 ? `${at + 1} of ${line.length}` : `${line.length} left`}</span><button className="button" onClick={() => step(1)} title="Shortcut: J">Next</button></span>
  const isFocus = view === 'focus'

  return (
    <div className="app">
      <div className="page" inert={showSettings}>
      {app.mode === 'fixtures' && <div className="example-bar">EXAMPLE DATA. These sessions are made up. Nothing here goes to Claude.</div>}
      {!app.isOnline && <p className="offline" role="status">{isPhone ? 'The computer does not answer. You see the last known state.' : 'No connection. The program is closed.'}</p>}
      <header className="top">
        <h1>Control Center</h1>
        <nav aria-label="Views">{views.map(item => <button key={item.id} className={view === item.id ? 'tab on' : 'tab'} aria-pressed={view === item.id} onClick={() => setView(item.id)}><ViewIcon view={item.id} />{item.label}</button>)}</nav>
        <input ref={search} className="search" type="search" placeholder="Search" aria-label="Search chats" title="Shortcut: /" value={filters.search} onChange={event => setFilters({ ...filters, search: event.target.value })} />
        <button className="button" onClick={openSettings}>Settings{broken.length > 0 && <em className="count" title={broken.map(item => `${item.label}: ${item.detail}`).join('\n')}>{broken.length}</em>}</button>
      </header>
      {hasFilterBar && <FilterBar app={listed} filters={filters} onChange={setFilters} shown={shown} asking={asking} />}
      <div className={isFocus ? 'body focus' : sheet ? 'body split' : 'body'}>
        <main className="center" inert={sheet !== null && isNarrow && !isFocus}>
          {view === 'home' && <PhoneTips />}
          {view === 'home' && <Home app={listed} all={app} shown={shown} queue={points} waiting={asking.size} search={filters.search} selectedCard={cardId} selected={sessionId} onCard={openCard} onSession={openSession} onSettings={openSettings} onFocus={() => setView('focus')} onAll={(status = '') => { setFilters({ ...noFilters, status }); setView('table') }} />}
          {view === 'sessions' && <SessionMap app={listed} shown={shown} queue={queue} isNarrow={isNarrow} selected={sessionId} onSelect={openSession} />}
          {view === 'impact' && <ImpactMap app={app} project={impactProject || selected?.projectId || ''} selected={sessionId} shown={shown} onSelect={openSession} onProject={setImpactProject} />}
          {view === 'prs' && <PullRequests search={filters.search} selected={sessionId} onSession={openSession} />}
          {view === 'costs' && <Costs search={filters.search} onSession={openSession} />}
          {view === 'table' && <SessionTable app={app} shown={shown} queue={queue} selected={sessionId} onSelect={openSession} />}
          {isFocus && <><div className="side-top"><button className="button" onClick={() => openSession(null)} title="Shortcut: Esc">Back to home</button>{steps}</div>{card && shown.has(card.sessionId) ? sheet : <div className="empty"><h2>{filters.search ? 'Nothing fits your search' : 'Nothing needs you now'}</h2><p>{filters.search ? 'Clear the search to see all open points.' : 'New questions show up here.'}</p></div>}</>}
        </main>
        {sheet && !isFocus && <aside ref={side} tabIndex={-1} className="side" aria-label="Details"><div className="side-top"><button className="button" onClick={() => openSession(null)} title="Shortcut: Esc">Close</button>{steps}</div>{sheet}</aside>}
      </div>
      {toast && <p className="toast" role="status">{toast.text} <button className="link" onClick={() => void undo()}>Undo</button></p>}
      </div>
      {showSettings && <SettingsPanel app={app} onClose={() => setShowSettings(false)} />}
    </div>
  )
}

const iconLines: Partial<Record<View, string>> = { home: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z', table: 'M4 6h16M4 12h16M4 18h16', prs: 'M6 4v16M6 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM6 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 16V9a3 3 0 0 0-3-3h-4', costs: 'M5 20V11M12 20V4M19 20v-6', sessions: 'M4 4h7v7H4zM14 4h6v6h-6zM4 15h6v5H4zM14 14h6v6h-6z', impact: 'M5 5h5v5H5zM14 14h5v5h-5zM10 7.500h4a2.500 2.500 0 0 1 2.500 2.500v4' }
const ViewIcon = ({ view }: { view: View }) => <svg className="tab-icon" viewBox="0 0 24 24" aria-hidden="true"><path d={iconLines[view]} /></svg>

/** The keyboard follows the panel that opens, and goes back to the row when it closes. It never leaves a text box. */
function useFocusMove(open: string | null, side: React.RefObject<HTMLElement | null>) {
  const before = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (!open) { if (before.current?.isConnected && !isTyping()) before.current.focus({ preventScroll: true }); before.current = null; return }
    if (isTyping() || side.current?.contains(document.activeElement)) return
    before.current ??= document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
    side.current?.focus({ preventScroll: true })
  }, [open, side])
}

/** Opens the top card by itself, but only when the user does nothing else at this moment. */
function useAutoOpen(queue: ReturnType<typeof queueOf>, isBusy: boolean, open: (card: AttentionItem) => void) {
  const settings = useApp()?.settings
  const mode = settings && !isQuietTime(settings.quietFrom, settings.quietTo) ? settings.autoOpen : 'off'
  const seen = useRef(new Set<string>())
  useEffect(() => {
    const top = queue.find(item => !seen.current.has(item.card.id) && (mode === 'all' || item.card.blocking))
    if (mode === 'off' || isBusy || isTyping() || !top) return
    seen.current.add(top.card.id)
    open(top.card)
  }, [queue, isBusy, mode, open])
}

const markOfCard = ({ card }: { card: AttentionItem }) => `${card.id}:${card.revision}`

/** One system message for all new blocking cards. At most one per 30 seconds. */
function useNotifications(queue: ReturnType<typeof queueOf>, sessions: NonNullable<ReturnType<typeof useApp>>['sessions'] | undefined) {
  const settings = useApp()?.settings
  const known = useRef<Set<string> | null>(null)
  const last = useRef(0)
  useEffect(() => {
    if (!settings || !sessions) return
    const urgent = queue.filter(item => item.card.blocking)
    if (!known.current) { known.current = new Set(urgent.map(markOfCard)); return }
    const fresh = urgent.filter(item => !known.current!.has(markOfCard(item)))
    const canTell = !isPhone && settings.notifications && 'Notification' in window && Notification.permission === 'granted' && !document.hasFocus() && !isQuietTime(settings.quietFrom, settings.quietTo) && Date.now() - last.current > 30_000
    if (!fresh.length || !canTell) return
    for (const item of fresh) known.current.add(markOfCard(item))
    last.current = Date.now()
    const session = sessions.get(fresh[0]!.card.sessionId)
    new Notification(fresh.length === 1 ? fresh[0]!.card.title : `${fresh.length} sessions need you`, { body: session ? nameOf(session) : '', tag: 'acc', icon: '/icon.svg' }).onclick = () => window.focus()
  }, [queue, settings, sessions])
}
