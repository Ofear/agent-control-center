import { useEffect, useMemo, useRef, useState } from 'react'
import { canTakeAnswer, priorityOf, type AttentionItem, type Briefing, type DecisionOption, type Impact } from '@acc/core'
import type { SessionView } from '@acc/service/src/engine'
import type { SubmitResult } from '@acc/service/src/actions'
import { ChatNumbers, useFacts } from './ChatNumbers'
import { Details } from './Details'
import { ChatsBelow, StartedBy, useFamily } from './Family'
import { useDraft } from './drafts'
import { sameQuestions } from './filters'
import { branchText, cardStates, goalText, markOf, nameOf, placeText, stateOf } from './labels'
import { LongText } from './Markdown'
import { isPhone, isTouch, openWord } from './device'
import { post, type AppState } from './store'
import { Age, Mark, Problem, Section } from './ui'

type Props = { card: AttentionItem; app: AppState; asking: Set<string>; onNext: () => void; onPutAway: (what: 'snooze' | 'done') => void; onOpenSession: (id: string) => void; onShowMap: () => void; onSettings: () => void }
type Reply = { optionId?: string; text?: string; answers?: Record<string, string> }

const investigate = 'Before I decide: look into this and give me the facts for each choice, with files as proof. Change nothing yet.'
/** The card already shows these: as its title, its text, or its question. */
const repeats = ['Question from Claude', 'Plan from Claude', 'State from Claude', 'Last message']
const isClosed = (card: AttentionItem) => ['resolved', 'obsolete'].includes(card.state)

export function CardSheet({ card, app, asking, onNext, onPutAway, onOpenSession, onShowMap, onSettings }: Props) {
  const session = app.sessions.get(card.sessionId)
  const [problem, setProblem] = useState('')
  const [confirming, setConfirming] = useState<string | null>(null)
  const [isBusy, setBusy] = useState(false)
  const [isOpened, setOpened] = useState(false)
  const [showMessage, setShowMessage] = useState(false)
  useEffect(() => { if (['none', 'failed'].includes(card.briefingState) && !isClosed(card)) void post('/api/card', { id: card.id, do: 'brief' }).catch(() => {}) }, [card.id, card.revision])
  const keys = useRef(new Map<string, string>())
  const twins = useMemo(() => sameQuestions(card, app.cards, app.sessions), [card, app.cards, app.sessions])
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  useEffect(() => setConfirming(null), [card.revision])
  const factsState = useFacts(session)
  const family = useFamily(session, app)
  const [showOwnMessage, setShowOwnMessage] = useState(false)
  if (!session) return null

  const briefing = app.settings.briefings ? card.briefing : null
  const canReply = canTakeAnswer(session, card) && !isClosed(card)
  const goal = briefing?.goal || goalText(session)
  const isSending = isBusy || ['sending', 'acknowledged'].includes(card.state)
  const isDueAgain = card.state === 'deferred' && (card.snoozedUntil ?? 0) <= Date.now()
  const isPermission = card.kind === 'permission'
  const isPlan = card.requestId !== null && !card.questions.length
  const question = card.questions.length === 1 && card.questions[0]!.question !== card.title ? card.questions[0]!.question : ''
  const hasForm = card.requestId !== null && card.questions.length > 0 && !card.options.some(option => option.source === 'agent')
  const sent = [...app.actions.values()].filter(action => action.attentionId === card.id && action.status !== 'failed').at(-1)
  const sentText = !sent ? '' : sent.payload.type === 'answer' ? Object.values(sent.payload.answers).join(', ') : sent.payload.text
  const evidence = card.evidence.filter(item => !repeats.includes(item.label))

  /** The same click keeps the same key, so a lost connection cannot send it two times. */
  const keyOf = (target: AttentionItem, reply: Reply) => {
    const name = JSON.stringify([target.id, target.revision, ['failed', 'uncertain'].includes(target.state) ? target.updatedAt : 0, reply])
    if (!keys.current.has(name)) keys.current.set(name, crypto.randomUUID())
    return keys.current.get(name)!
  }
  async function send(reply: Reply, confirmed = false) {
    setBusy(true)
    setProblem('')
    const targets = [card, ...twins.filter(twin => chosen.has(twin.id))]
    for (const target of targets) {
      try {
        const result = await post<SubmitResult>('/api/action', { ...reply, sessionId: target.sessionId, cardId: target.id, revision: target.revision, key: keyOf(target, reply), confirmed })
        if (!result.ok && result.code === 'confirm') { setConfirming(reply.optionId ?? null); break }
        if (!result.ok) { setProblem(`${nameOf(app.sessions.get(target.sessionId)!)}: ${result.message}`); break }
      } catch (error) { setProblem((error as Error).message); break }
    }
    setBusy(false)
  }
  const open = async () => { const result = await post('/api/open', { id: session.id }) as { ok: boolean; detail: string }; setProblem(result.ok ? '' : result.detail); setOpened(result.ok) }

  return (
    <article className="sheet" aria-label="Open point">
      <div className="line"><span title={`About this card: ${priorityOf(card, session, Date.now()).reasons.join(', ')}`}><Mark {...markOf(card)} /></span><Age at={card.createdAt} />{card.confidence === 'inferred' && <span className="hint" title="Claude did not mark it as a question.">from Claude's last message</span>}</div>
      {goal && <p className="goal" dir="auto"><b>Goal:</b> {goal}</p>}
      <h2 dir="auto">{card.title}</h2>
      <p className="where"><button className="link" onClick={() => onOpenSession(session.id)}>{nameOf(session)}</button>{placeText(session, app.maps) && ` · ${placeText(session, app.maps)}`}{branchText(session) && <> · <code>{branchText(session)}</code></>}</p>
      <StartedBy session={session} app={app} onOpen={onOpenSession} />
      {card.scopeNote && <p><b>{card.scopeNote}</b></p>}
      {!['new', 'presented'].includes(card.state) && !isDueAgain && <p className={`status ${card.state}`} role="status"><b>{cardStates[card.state]}</b> {card.stateNote}</p>}

      {isClosed(card) && sentText.length > 60 && <div className="said"><h3>You answered</h3><LongText text={sentText} lines={6} /></div>}
      {question && <p dir="auto">{question}</p>}
      {briefing ? <BriefingText briefing={briefing} /> : app.settings.briefings && card.briefingState === 'making' && <p className="hint" role="status">Writing a short briefing for you…</p>}
      <button className="link" onClick={() => setShowOwnMessage(!showOwnMessage)} aria-expanded={showOwnMessage}>{showOwnMessage ? 'Hide your last message' : 'Show your last message'}</button>
      {showOwnMessage && <div className="said"><h3>You wrote</h3><LongText text={factsState.facts ? factsState.facts.lastMessage || 'You did not write in this chat.' : factsState.hasProblem ? 'The chat could not be read.' : 'Reading…'} lines={12} /></div>}
      {briefing && card.body && !isPermission && <button className="link" onClick={() => setShowMessage(!showMessage)} aria-expanded={showMessage}>{showMessage ? 'Hide the last message' : 'Show the last message of the agent'}</button>}
      {card.body && (!briefing || isPermission || showMessage) && <div className="said"><h3>{isPermission ? 'What Claude wants to do' : isPlan ? 'The plan' : 'Claude wrote'}</h3>{isPermission ? <pre className="exact">{card.body}</pre> : <LongText text={card.body} lines={12} />}</div>}
      {!isClosed(card) && (!card.body || isPlan) && <p className="hint">{card.whyNow}</p>}

      {!isClosed(card) && <div className="answers">
        {isPermission && <button className="choice main" onClick={open} disabled={!session.capabilities.open}><b>{isPhone ? openWord : 'Open it in Claude'}</b><span>{session.capabilities.open ? 'Only Claude can take this OK.' : 'This chat cannot be opened from here. Go to it in Claude.'}</span></button>}
        {card.options.map((option, index) => <Choice key={option.id} option={option} isBest={option.recommended && !(card.scopeNote && option.source === 'agent')} hotkey={index + 1} canReply={canReply} isBusy={isSending} isConfirming={confirming === option.id} onSend={confirmed => send({ optionId: option.id }, confirmed)} />)}
        {hasForm && <QuestionForm card={card} canReply={canReply} isBusy={isSending} onSend={answers => send({ answers })} />}
        {twins.length > 0 && canReply && <fieldset className="twins"><legend>{twins.length} other {twins.length === 1 ? 'session asks' : 'sessions ask'} the same. Send your answer there too:</legend>{twins.map(twin => <label key={twin.id}><input type="checkbox" checked={chosen.has(twin.id)} onChange={event => setChosen(current => { const next = new Set(current); if (event.target.checked) next.add(twin.id); else next.delete(twin.id); return next })} />{nameOf(app.sessions.get(twin.sessionId)!)}</label>)}</fieldset>}
        {!isPermission && !hasForm && <OwnAnswer card={card} canReply={canReply} isBusy={isSending} onSend={text => send({ text })} />}
        {!canReply && !isPermission && <><button className="button strong big" onClick={open} disabled={!session.capabilities.open}>{isPhone ? openWord : 'Answer in Claude'}</button><ReadOnlyHint session={session} app={app} onSettings={onSettings} /></>}
        {canReply && session.capabilities.wake && <p className="hint">{session.capabilities.why}</p>}
        <Problem text={problem} />
        {isPhone && isOpened && <p className="hint" role="status">The chat is open on the computer.</p>}
        <div className="small-actions">
          {canReply && card.kind === 'decision' && <button className="button" disabled={isSending} title={investigate} onClick={() => send({ text: investigate })}>Ask for more facts</button>}
          {!isPermission && canReply && <button className="button" onClick={open} disabled={!session.capabilities.open} title={session.capabilities.open ? 'Shortcut: O' : 'This session cannot be opened from here'}>{openWord}</button>}
          <button className="button" onClick={() => onPutAway('snooze')} title="Shortcut: S">Later (1 hour)</button>
          <button className="button" onClick={() => onPutAway('done')}>{card.kind === 'review' ? 'I looked at it' : 'Mark as done'}</button>
        </div>
      </div>}
      {isClosed(card) && <button className="button" onClick={onNext}>Next open point</button>}

      <ChatsBelow session={session} app={app} asking={asking} family={family} onOpen={onOpenSession} />
      <ChatNumbers {...factsState} family={family} />
      <ImpactSummary session={session} app={app} onShowMap={onShowMap} />
      <Progress session={session} />
      {session.goal && <Section title="Your first message"><LongText text={session.goal} lines={4} /></Section>}
      {card.relatedSessions.length > 0 && <Section title="Other sessions in this">{card.relatedSessions.map(id => { const other = app.sessions.get(id); return other && <p key={id}><button className="link" onClick={() => onOpenSession(id)}>{nameOf(other)}</button> · {stateOf(other).label}</p> })}</Section>}
      {evidence.length > 0 && <Section title="Files and links"><ul className="facts-list">{evidence.map((item, index) => <li key={index}><span>{item.label}</span> {/^https:\/\/github\.com\//.test(item.detail) ? <a href={item.detail} target="_blank" rel="noreferrer">{item.detail}</a> : item.detail} <Age at={item.at} /></li>)}</ul></Section>}
      <Details session={session} />
    </article>
  )
}

function BriefingText({ briefing: { about, done, wants } }: { briefing: Briefing }) {
  return (
    <section className="briefing" aria-label="Briefing">
      <div><h3>What this is about</h3><p dir="auto">{about}</p></div>
      {done.length > 0 && <div><h3>Done so far</h3><LongText text={done.map(line => `- ${line}`).join('\n')} lines={20} /></div>}
      <div className="wants"><h3>What it needs from you</h3><p dir="auto">{wants}</p></div>
      <small>Short text by AI. It can be wrong.</small>
    </section>
  )
}

export function ReadOnlyHint({ session, app, onSettings }: { session: SessionView; app: AppState; onSettings: () => void }) {
  if (app.mode === 'real' && !app.bridge.installed) return <p className="hint">You can only read this chat here. To answer from this page, <button className="link" onClick={onSettings}>add the Claude mod</button>.</p>
  return <p className="hint">{session.capabilities.why}</p>
}

function useHotkey(key: string, isOn: boolean, action: () => void) {
  const latest = useRef(action)
  latest.current = action
  useEffect(() => {
    if (!isOn) return
    const onKey = (event: KeyboardEvent) => { if (event.key === key && !event.ctrlKey && !event.metaKey && !event.altKey && !document.querySelector('[role=dialog]') && !document.activeElement?.matches('input, textarea, select')) latest.current() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [key, isOn])
}

type ChoiceProps = { option: DecisionOption; isBest: boolean; hotkey: number; canReply: boolean; isBusy: boolean; isConfirming: boolean; onSend: (confirmed: boolean) => void }
function Choice({ option, isBest, hotkey, canReply, isBusy, isConfirming, onSend }: ChoiceProps) {
  const [showText, setShowText] = useState(false)
  const [copied, setCopied] = useState(false)
  const copy = async () => { await navigator.clipboard.writeText(option.instruction); setCopied(true) }
  const act = () => (canReply ? onSend(false) : void copy())
  useHotkey(String(hotkey), !isBusy && canReply, act)
  return (
    <div className={isBest ? 'choice-box main' : 'choice-box'}>
      <button className="choice" disabled={isBusy} onClick={act}>
        <b><kbd>{hotkey}</kbd>{option.label}{isBest && <em>recommended</em>}{option.risk === 'high' && <em className="risk">big change</em>}{!canReply && <em>{copied ? 'copied' : 'copy'}</em>}</b>
        {(option.rationale || option.tradeoff) && <span>{[option.rationale, option.tradeoff].filter(Boolean).join('. Downside: ')}</span>}
        {option.source === 'ai' && option.instruction !== option.label && <span>It sends: "{option.instruction}"</span>}
      </button>
      <button className="link" onClick={() => setShowText(!showText)} aria-expanded={showText}>{showText ? 'Hide the exact text' : 'See the exact text'}</button>
      {(showText || isConfirming) && <blockquote>{option.instruction}</blockquote>}
      {isConfirming && <button className="button danger" disabled={isBusy} onClick={() => onSend(true)}>Yes, send exactly this</button>}
    </div>
  )
}

/** For several questions at once, or a question with more than one right choice. */
function QuestionForm({ card, canReply, isBusy, onSend }: { card: AttentionItem; canReply: boolean; isBusy: boolean; onSend: (answers: Record<string, string>) => void }) {
  const [picked, setPicked] = useDraft<Record<string, string[]>>(`picked|${card.id}|${card.revision}`, {})
  const [own, setOwn] = useDraft<Record<string, string>>(`own|${card.id}|${card.revision}`, {})
  const answers = Object.fromEntries(card.questions.map(item => [item.question, own[item.question]?.trim() || (picked[item.question] ?? []).join(', ')]))
  const isComplete = Object.values(answers).every(Boolean)
  const toggle = (question: string, label: string, isMulti: boolean) => {
    const now = picked[question] ?? []
    setPicked({ ...picked, [question]: isMulti ? (now.includes(label) ? now.filter(item => item !== label) : [...now, label]) : [label] })
  }
  return (
    <div className="form">
      {card.questions.map(item => (
        <fieldset key={item.question}>
          <legend>{item.question}</legend>
          {item.options.map(option => <label key={option.label}><input type={item.multiSelect ? 'checkbox' : 'radio'} name={`${card.id}${item.question}`} checked={(picked[item.question] ?? []).includes(option.label)} onChange={() => toggle(item.question, option.label, item.multiSelect)} /><span><b>{option.label}</b>{option.description && <small>{option.description}</small>}</span></label>)}
          <input type="text" placeholder="Or write your own answer" aria-label={`Own answer: ${item.question}`} value={own[item.question] ?? ''} onChange={event => setOwn({ ...own, [item.question]: event.target.value })} />
        </fieldset>
      ))}
      <button className="button strong" disabled={!canReply || isBusy || !isComplete} onClick={() => onSend(answers)}>Send the answers</button>
    </div>
  )
}

function OwnAnswer({ card, canReply, isBusy, onSend }: { card: AttentionItem; canReply: boolean; isBusy: boolean; onSend: (text: string) => void }) {
  const [text, setText] = useDraft(`answer|${card.id}|${card.revision}`, '')
  const isPlan = card.requestId !== null && card.questions.length === 0
  if (card.questions.length > 1 || (!canReply && !text)) return null
  const submit = () => { if (canReply && !isBusy && text.trim()) onSend(text.trim()) }
  return (
    <div className="own">
      <textarea rows={2} value={text} placeholder={isPlan ? 'Write what to change in the plan' : 'Write or dictate your own answer'} aria-label="Your own answer" onChange={event => setText(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !isTouch && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); submit() } }} />
      <button className="button strong" disabled={!canReply || isBusy || !text.trim()} onClick={submit}>{isPlan ? 'Send changes' : 'Send'}</button>
      <small>{canReply ? (isTouch ? '' : 'Enter sends. Shift + Enter makes a new line.') : 'The chat cannot take an answer now. Your text stays here.'}</small>
    </div>
  )
}

const layerNames = { planned: 'Planned', actual: 'Changed', downstream: 'May be affected' } as const
export function ImpactSummary({ session, app, onShowMap }: { session: SessionView; app: AppState; onShowMap: () => void }) {
  const labels = new Map(app.maps.get(session.projectId)?.components.map(component => [component.id, component.label]))
  const line = (layer: Impact['layer']) => {
    const items = session.impacts.filter(impact => impact.layer === layer)
    return items.length > 0 && <div key={layer} className="impact-line"><span>{layerNames[layer]}</span><div>{items.map(impact => <span key={impact.componentId} className={`chip ${impact.layer} ${impact.outOfScope ? 'out' : ''}`} title={impact.paths.join('\n') || impact.reason}>{labels.get(impact.componentId) ?? 'Other files'}{impact.paths.length > 0 && ` ${impact.paths.length}`}{impact.outOfScope && ' · outside the scope'}</span>)}</div></div>
  }
  if (!session.impacts.length && !session.scope) return null
  return (
    <Section title="Parts of your system" note={<button className="link" onClick={onShowMap}>Show on the map</button>}>
      {(['planned', 'actual', 'downstream'] as const).map(line)}
      {session.scope && <p className="hint" title={session.coverage.detail}>Scope: <b>{session.coverage.mode}</b>. {session.coverage.detail}</p>}
    </Section>
  )
}

export function Progress({ session }: { session: SessionView }) {
  const summary = session.aiSummary
  if (!summary && session.done.length < 2 && !(session.execution === 'running' && session.latestPrompt)) return null
  return (
    <Section title="Work so far">
      {session.done.length > 0 ? <ul>{session.done.slice(-5).map((line, index) => <li key={index}>{line}</li>)}</ul> : <p className="hint">Nothing is reported yet.</p>}
      <p><b>Now:</b> {summary?.now || `${stateOf(session).label}${session.latestPrompt && session.execution === 'running' ? `, on: ${session.latestPrompt.slice(0, 160)}` : ''}`}</p>
      {summary?.next && <p><b>Next:</b> {summary.next}</p>}
      {summary && <p className="hint">Short text by AI, <Age at={summary.at} />. It can be wrong.</p>}
    </Section>
  )
}
