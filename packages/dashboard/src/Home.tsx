import { useState } from 'react'
import { chatsBelow, childrenOf, formatAge, inFamilies, type AttentionItem } from '@acc/core'
import type { SessionView } from '@acc/service/src/engine'
import { Below } from './Family'
import type { Queued } from './filters'
import { goalText, isAsk, markOf, nameOf, placeText, stateOf } from './labels'
import type { AppState } from './store'
import { Age, Mark } from './ui'

/** `all`: with archived chats too. A listed chat can have an archived parent. */
type Props = { app: AppState; all: AppState; shown: Set<string>; queue: Queued[]; waiting: number; search: string; selectedCard: string | null; selected: string | null; onCard: (card: AttentionItem) => void; onSession: (id: string) => void; onSettings: () => void; onFocus: () => void; onAll: (state?: string) => void }

const maxNotes = 9
/** With many notes only the first ones have the strong colour, so the top of the list still stands out. */
const fewNotes = 6
const strongNotes = 3
const maxRecent = 10
const maxOlder = 12
const keys: [string[], string][] = [[['J', 'K'], 'next, previous'], [['1–9'], 'answer'], [['S'], 'later'], [['O'], 'open in Claude'], [['F'], 'one by one'], [['/'], 'search'], [['Esc'], 'close']]
const count = (number: number, one: string, many: string) => `${number} ${number === 1 ? one : many}`

export function Home({ app, all, shown, queue, waiting, search, selectedCard, selected, onCard, onSession, onSettings, onFocus, onAll }: Props) {
  const [showAll, setShowAll] = useState(false)
  const sessions = [...app.sessions.values()].filter(session => shown.has(session.id)).sort((a, b) => b.lastEventAt - a.lastEventAt)
  const asks = queue.filter(item => isAsk(item.card))
  const looks = queue.filter(item => !isAsk(item.card))
  const asking = new Set(asks.map(item => item.card.sessionId))
  const isRunning = (session: SessionView) => session.connection === 'live' && session.execution === 'running'
  const running = sessions.filter(isRunning)
  /** What was used last, as in the sidebar of Claude Desktop. A chat that works for a long time stays on top. */
  const recent = [...running, ...sessions.filter(session => !isRunning(session))].slice(0, maxRecent)
  const rest = sessions.filter(session => !recent.includes(session))
  const pinned = rest.filter(session => session.pinned)
  const older = rest.filter(session => !session.pinned)
  const results = new Map(looks.map(({ card }) => [card.sessionId, resultText(card)]))
  const isReadOnly = app.mode === 'real' && !app.bridge.installed
  const list = (items: SessionView[]) => <ul className="chats">{inFamilies(items, all.sessions).map(({ item: session, level }) => <li key={session.id} style={{ paddingInlineStart: level * 20 }}>{level > 0 && <Below session={session} app={all} />}<ChatRow session={session} app={app} isAsking={asking.has(session.id)} result={results.get(session.id) ?? ''} isOn={selected === session.id} onSelect={onSession} /></li>)}</ul>

  return (
    <div className="home">
      <header className="headline">
        <div><h2>{search ? `${asking.size} of ${count(waiting, 'waiting chat', 'waiting chats')} fit your search` : asking.size ? count(asking.size, 'chat waits for you', 'chats wait for you') : 'Nothing waits for you'}</h2>
        <p>{[running.length && `${running.length} ${running.length === 1 ? 'runs' : 'run'} now`, looks.length && `${count(looks.length, 'result', 'results')} to look at`, count(sessions.length, 'chat', 'chats')].filter(Boolean).join(' · ')}</p>
        {isReadOnly && <p>You can only read here. <button className="link" onClick={onSettings}>Add the Claude mod</button> to answer from this page.</p>}</div>
        {asks.length > 1 && <button className="button" onClick={onFocus}>Go through them one by one</button>}
      </header>

      {asks.length > 0 && <section aria-label="Needs you">
        <ol className="notes">{asks.slice(0, showAll ? undefined : maxNotes).map(({ card }, index) => {
          const session = app.sessions.get(card.sessionId)!
          const mark = markOf(card)
          return (
            <li key={card.id}>
              <button className={`point note ${mark.tone === 'danger' ? 'danger' : index < strongNotes || asks.length <= fewNotes ? '' : 'quiet'} ${selectedCard === card.id ? 'on' : ''}`} onClick={() => onCard(card)}>
                <span className="note-top"><b dir="auto">{nameOf(session)}</b><time title={new Date(card.createdAt).toLocaleString()}>{formatAge(Date.now() - card.createdAt) === 'now' ? 'new' : `waits ${formatAge(Date.now() - card.createdAt)}`}</time></span>
                <strong dir="auto">{card.title}</strong>
                {noteText(card, session, app.settings.briefings) && <span className="note-about" dir="auto">{noteText(card, session, app.settings.briefings)}</span>}
                <span className="note-foot">{[card.scopeNote || card.kind !== 'decision' ? mark.label : '', placeText(session, app.maps), familyText(session, all, asking), ['failed', 'uncertain'].includes(card.state) ? card.stateNote : ''].filter(Boolean).join(' · ')}</span>
              </button>
            </li>
          )
        })}</ol>
        {asks.length > maxNotes && <button className="button" onClick={() => setShowAll(!showAll)}>{showAll ? 'Show fewer' : 'Show all'}</button>}
      </section>}

      {recent.length > 0 && <Group title="Last active">{list(recent)}{running.length > maxRecent && <button className="button" onClick={() => onAll('Running')}>Show all {running.length} running chats</button>}</Group>}
      {pinned.length > 0 && <Group title="Pinned">{list(pinned)}</Group>}
      {looks.length > 0 && <Group title="To look at"><ul className="chats">{looks.map(({ card }) => <li key={card.id}><button className={`point chat look ${selectedCard === card.id ? 'on' : ''}`} onClick={() => onCard(card)}><i className="dot review" /><b dir="auto">{nameOf(app.sessions.get(card.sessionId)!)}</b><span className="chat-note">{resultText(card)}</span><Age at={card.createdAt} /></button></li>)}</ul></Group>}
      {older.length > 0 && <Group title="Earlier">{list(older.slice(0, maxOlder))}{older.length > maxOlder && <button className="button" onClick={() => onAll()}>Show all {sessions.length} chats</button>}</Group>}
      {!search && <p className="keys" aria-label="Keys">{keys.map(([names, text]) => <span key={text}>{names.map(name => <kbd key={name}>{name}</kbd>)}{text}</span>)}</p>}
      {!sessions.length && <p className="nothing">{app.sessions.size ? 'No chat fits your search.' : 'No chat was found yet. New Claude Code chats show up here.'}</p>}
    </div>
  )
}

/** A chat with children says it, and a child says who started it. The tab writes the same line (`familyLine` in tab.ts). */
function familyText(session: SessionView, app: AppState, asking: Set<string>): string {
  const parent = app.sessions.get(session.parentId ?? '')
  const below = chatsBelow(session.id, childrenOf(app.sessions.values())).filter(({ item }) => item.isListed)
  const waiting = below.filter(({ item }) => asking.has(item.id)).length
  return [parent && `started by ${nameOf(parent)}`, below.length && `${count(below.length, 'chat', 'chats')} below${waiting ? `, ${waiting} ${waiting === 1 ? 'waits' : 'wait'}` : ''}`].filter(Boolean).join(' · ')
}

/** The goal tells what the chat is for. Without one, the briefing does. */
function noteText(card: AttentionItem, session: SessionView, hasBriefings: boolean): string {
  const briefing = hasBriefings ? card.briefing : null
  const goal = briefing?.goal || goalText(session)
  return goal ? `Goal: ${goal}` : (briefing?.about ?? '')
}

const resultText = (card: AttentionItem) => (card.kind === 'review' ? card.title.replace(' ready to look at', '') : card.title)

const Group = ({ title, children }: { title: string; children: React.ReactNode }) => <section className="group" aria-label={title}><h3>{title}</h3>{children}</section>

function ChatRow({ session, app, isAsking, result, isOn, onSelect }: { session: SessionView; app: AppState; isAsking: boolean; result: string; isOn: boolean; onSelect: (id: string) => void }) {
  const state = stateOf(session)
  const isQuiet = ['Idle', 'Not running', 'Unknown', 'Done'].includes(state.label)
  const work = session.aiSummary?.now || (session.execution === 'running' && session.latestPrompt !== session.goal ? session.latestPrompt : '')
  return (
    <button className={isOn ? 'chat on' : 'chat'} data-session={session.nativeId} onClick={() => onSelect(session.id)} title={session.goal.slice(0, 400)}>
      <i className={`dot ${isAsking ? 'ask' : !isQuiet ? state.tone : result ? 'review' : ''}`} aria-label={isAsking ? 'Waits for you' : state.label} role="img" />
      <b dir="auto">{session.pinned && '★ '}{nameOf(session)}</b>
      <span className="chat-note" dir="auto">{work || (isAsking ? 'waits for you' : result) || (isQuiet || state.label === 'Running' ? '' : state.label)}</span>
      <span className="chat-place">{placeText(session, app.maps)}</span>
      <Age at={session.lastEventAt} />
    </button>
  )
}
