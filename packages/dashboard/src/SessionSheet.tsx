import { useState } from 'react'
import { canTakeAnswer, isOpen, type AttentionItem } from '@acc/core'
import type { SubmitResult } from '@acc/service/src/actions'
import type { SessionView } from '@acc/service/src/engine'
import { ImpactSummary, Progress, ReadOnlyHint } from './CardSheet'
import { ChatNumbers, useFacts } from './ChatNumbers'
import { Details } from './Details'
import { ChatsBelow, StartedBy, useFamily } from './Family'
import { useDraft } from './drafts'
import { branchText, featureOf, goalText, markOf, nameOf, placeText, surfaces } from './labels'
import { LongText } from './Markdown'
import { ScopeEditor } from './ScopeEditor'
import { isPhone, isTouch, openWord } from './device'
import { post, type AppState } from './store'
import { Age, Mark, Problem, Section, StateMark } from './ui'

type Props = { session: SessionView; app: AppState; asking: Set<string>; onOpenSession: (id: string) => void; onOpenCard: (card: AttentionItem) => void; onShowMap: () => void; onSettings: () => void }

export function SessionSheet({ session, app, asking, onOpenSession, onOpenCard, onShowMap, onSettings }: Props) {
  const [problem, setProblem] = useState('')
  const [isEditing, setEditing] = useState(false)
  const [isOpened, setOpened] = useState(false)
  const factsState = useFacts(session)
  const family = useFamily(session, app)
  const cards = [...app.cards.values()].filter(card => card.sessionId === session.id && isOpen(card))
  const save = (change: Partial<SessionView>) => post('/api/session', { id: session.id, ...change }).catch(error => setProblem(error.message))
  const open = async () => { const result = await post('/api/open', { id: session.id }) as { ok: boolean; detail: string }; setProblem(result.ok ? '' : result.detail); setOpened(result.ok) }
  const lastAction = [...app.actions.values()].filter(action => action.sessionId === session.id).sort((a, b) => b.createdAt - a.createdAt)[0]

  return (
    <article className="sheet" aria-label="Session">
      <div className="line"><StateMark session={session} /><Age at={session.lastEventAt} /><span className="hint">{surfaces[session.surface]}</span></div>
      {isEditing ? <EditNames session={session} onDone={change => { if (change) void save(change); setEditing(false) }} /> : <h2>{nameOf(session)}</h2>}
      {goalText(session) && <p className="goal" dir="auto"><b>Goal:</b> {goalText(session)}</p>}
      <p className="where">{placeText(session, app.maps)}{branchText(session) && <> · <code>{branchText(session)}</code></>}{(placeText(session, app.maps) || branchText(session)) && <br />}<code>{session.cwd}</code></p>
      <StartedBy session={session} app={app} onOpen={onOpenSession} />
      <div className="small-actions">
        <button className="button strong" onClick={open} disabled={!session.capabilities.open}>{openWord}</button>
        <button className="button" onClick={() => setEditing(!isEditing)}>Edit name and group</button>
        <button className="button" onClick={() => save({ pinned: !session.pinned })}>{session.pinned ? 'Unpin' : 'Pin'}</button>
        <button className="button" onClick={() => save({ isDone: !session.isDone })}>{session.isDone ? 'Not done' : 'Mark as done'}</button>
      </div>
      <Problem text={problem} />
      {isPhone && isOpened && <p className="hint" role="status">The chat is open on the computer.</p>}
      <ChatsBelow session={session} app={app} asking={asking} family={family} onOpen={onOpenSession} />
      {cards.length > 0 && <Section title="Needs you">{cards.map(card => <button key={card.id} className="point ask-row" onClick={() => onOpenCard(card)}><strong>{card.title}</strong><span className="line"><Mark {...markOf(card)} /><Age at={card.createdAt} /></span></button>)}</Section>}
      {session.pr && <Section title="Pull request"><p><a href={session.pr.url} target="_blank" rel="noreferrer">Number {session.pr.number}</a>: {session.pr.note}</p></Section>}
      <SendBox session={session} />
      {!canTakeAnswer(session) && <ReadOnlyHint session={session} app={app} onSettings={onSettings} />}
      {lastAction && <p className={`status ${lastAction.status}`} role="status">Your last message "{lastAction.label}": <b>{{ queued: 'waits', sending: 'on its way', acknowledged: 'Claude accepted it', resolved: 'Claude works with it', failed: 'not sent', uncertain: 'not clear' }[lastAction.status]}</b> {lastAction.error}</p>}
      {session.latestAnswer && <Section title="Claude wrote"><LongText text={session.latestAnswer} lines={12} /></Section>}
      {session.goal && <Section title="Your first message"><LongText text={session.goal} lines={4} /></Section>}
      <Progress session={session} />
      <ImpactSummary session={session} app={app} onShowMap={onShowMap} />
      <ChatNumbers {...factsState} family={family} />
      <ScopeEditor session={session} app={app} />
      <Details session={session} />
    </article>
  )
}

function SendBox({ session }: { session: SessionView }) {
  /** The key belongs to the text. The same text keeps it, so it cannot be sent two times. */
  const [draft, setDraft] = useDraft(`message|${session.id}`, { text: '', key: crypto.randomUUID() as string })
  const [problem, setProblem] = useState('')
  const canReply = canTakeAnswer(session)
  if (!canReply && !draft.text) return null
  const write = (text: string) => setDraft({ text, key: crypto.randomUUID() })
  const send = async () => {
    if (!canReply || !draft.text.trim()) return
    try {
      const result = await post<SubmitResult>('/api/action', { sessionId: session.id, text: draft.text.trim(), key: draft.key })
      if (!result.ok) return setProblem(result.message)
      write(''); setProblem('')
    } catch (error) { setProblem((error as Error).message) }
  }
  return (
    <div className="own">
      <textarea rows={2} value={draft.text} placeholder="Send a message to this session" aria-label="Message to this session" onChange={event => write(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !isTouch && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send() } }} />
      <button className="button strong" disabled={!canReply || !draft.text.trim()} onClick={send}>Send</button>
      <small>{!canReply ? 'The chat cannot take a message now. Your text stays here.' : session.capabilities.wake ? 'This chat sleeps. Your message opens it in Claude Desktop.' : session.execution === 'running' ? 'The session works now. It reads this after the current turn.' : isTouch ? '' : 'Enter sends. Shift + Enter makes a new line.'}</small>
      <Problem text={problem} />
    </div>
  )
}

function EditNames({ session, onDone }: { session: SessionView; onDone: (change?: Partial<SessionView>) => void }) {
  const [title, setTitle] = useState(nameOf(session))
  const [feature, setFeature] = useState(featureOf(session))
  const [tags, setTags] = useState(session.tags.join(', '))
  const save = () => onDone({ titleOverride: title.trim() && title.trim() !== session.title ? title.trim() : null, featureOverride: feature.trim() && feature.trim() !== session.feature ? feature.trim() : null, tags: tags.split(',').map(tag => tag.trim()).filter(Boolean) })
  return (
    <div className="form">
      <label>Name<input type="text" value={title} onChange={event => setTitle(event.target.value)} /></label>
      <label>Feature group<input type="text" value={feature} onChange={event => setFeature(event.target.value)} /></label>
      <label>Tags, with commas<input type="text" value={tags} onChange={event => setTags(event.target.value)} /></label>
      <div className="small-actions"><button className="button strong" onClick={save}>Save</button><button className="button" onClick={() => onDone()}>Cancel</button></div>
    </div>
  )
}
