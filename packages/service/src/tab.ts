import { type Briefing, canTakeAnswer, chatsBelow, nameOf, childrenOf, formatAge, goalLine, inFamilies, isAsk, isWaitingForHuman, kindNames, oneLine, shorten, sortCards, type AttentionItem, type DecisionOption, type Session } from '@acc/core'
import type { Engine } from './engine'
import { openPullRequests } from './family'

export type TabChoice = { id: string; label: string; text: string; isBest: boolean }
export type TabCard = { id: string; sessionId: string; revision: number; name: string; goal: string; title: string; text: string; age: string; foot: string; isDanger: boolean; note: string; briefing: Briefing | null; isBriefing: boolean; isOwn: boolean; canReply: boolean; canOpen: boolean; choices: TabChoice[]; startedBy: { id: string; name: string } | null; below: TabChat[]; hiddenBelow: number; /** One line about parent and children. */ family: string }
export type TabChat = { id: string; name: string; note: string; place: string; age: string; tone: 'run' | 'ask' | 'review' | 'calm'; isOwn: boolean; canOpen: boolean; /** 0 for a chat that stands alone, 1 for a chat below it, and so on. */ level: number }
export type TabView = { asks: TabCard[]; looks: TabCard[]; recent: TabChat[]; running: number; chats: number; prs: number; isReading: boolean }

const maxRecent = 10
const maxText = 6000
const isRunning = (session: Session) => session.connection === 'live' && session.execution === 'running'

/** What the tab inside Claude shows: the same chats, in the same order, as the first screen of the page. */
export function tabView(engine: Engine, ownNativeId: string, now = Date.now()): TabView {
  const ownId = engine.idOf(ownNativeId)
  const sessions = [...engine.sessions.values()].filter(session => session.isListed).sort((a, b) => b.lastEventAt - a.lastEventAt)
  const listed = new Set(sessions.map(session => session.id))
  const waiting = [...engine.cards.values()].filter(card => listed.has(card.sessionId) && isWaitingForHuman(card, now))
  const cards = sortCards(waiting, engine.sessions, now).map(item => item.card)
  const running = sessions.filter(isRunning)
  const recent = [...running, ...sessions.filter(session => !isRunning(session))].slice(0, maxRecent)
  const children = childrenOf(engine.sessions.values())
  const toChat = (session: Session, level: number) => chatOf(session, engine, cards, ownId, now, level)
  const toCard = (card: AttentionItem): TabCard => {
    const session = engine.sessions.get(card.sessionId)!
    const parent = engine.sessions.get(session.parentId ?? '')
    const all = chatsBelow(session.id, children).map(({ item }) => item)
    const below = inFamilies(all.filter(item => item.isListed), engine.sessions).map(({ item, level }) => toChat(item, level))
    return { ...cardOf(card, engine, ownId, now), startedBy: parent ? { id: parent.id, name: nameOf(parent) } : null, below, hiddenBelow: all.length - below.length, family: familyLine(parent, below) }
  }
  return {
    asks: cards.filter(isAsk).map(toCard),
    looks: cards.filter(card => !isAsk(card)).map(toCard),
    recent: inFamilies(recent, engine.sessions).map(({ item, level }) => toChat(item, level)),
    prs: openPullRequests(engine).length,
    running: running.length,
    chats: sessions.length,
    isReading: engine.isReading,
  }
}

const count = (number: number, one: string, many: string) => `${number} ${number === 1 ? one : many}`
/** The page writes the same line (`familyText` in Home.tsx). */
function familyLine(parent: Session | undefined, below: TabChat[]): string {
  const waiting = below.filter(chat => chat.tone === 'ask').length
  return [parent && `started by ${nameOf(parent)}`, below.length && `${count(below.length, 'chat', 'chats')} below${waiting ? `, ${count(waiting, 'waits', 'wait')}` : ''}`].filter(Boolean).join(' · ')
}

/** The project and the feature. Names that tell nothing are left out. */
function placeOf(session: Session, engine: Engine): string {
  const feature = session.featureOverride ?? session.feature
  return [engine.projects.get(session.projectId)?.label ?? '', feature].filter(name => name && name !== 'No project' && name !== 'General').join(' · ')
}

function chatOf(session: Session, engine: Engine, cards: AttentionItem[], ownId: string, now: number, level: number): TabChat {
  const own = cards.filter(card => card.sessionId === session.id)
  const result = own.find(card => !isAsk(card))
  const work = session.aiSummary?.now || (isRunning(session) && session.latestPrompt !== session.goal ? session.latestPrompt : '')
  const tone = own.some(isAsk) ? 'ask' : isRunning(session) ? 'run' : result ? 'review' : 'calm'
  const notes = { ask: 'waits for you', run: 'runs now', review: result ? titleOfResult(result) : '', calm: '' }
  return { id: session.id, name: nameOf(session), note: shorten(oneLine(work), 120) || notes[tone], place: placeOf(session, engine), age: formatAge(now - session.lastEventAt), tone, isOwn: session.id === ownId, canOpen: session.capabilities.open, level }
}

const titleOfResult = (card: AttentionItem) => (card.kind === 'review' ? card.title.replace(' ready to look at', '') : card.title)

function cardOf(card: AttentionItem, engine: Engine, ownId: string, now: number): Omit<TabCard, 'startedBy' | 'below' | 'hiddenBelow' | 'family'> {
  const session = engine.sessions.get(card.sessionId)!
  const isPermission = card.kind === 'permission'
  /** Several questions at once, or more than one choice: only the page has a form for them. */
  const needsForm = card.requestId !== null && card.questions.length > 0 && !card.options.some(option => option.source === 'agent')
  const isAwake = engine.isBridgeLive(session, now)
  const canReply = canTakeAnswer(session, card) && (isAwake || !session.capabilities.reply) && !isPermission && !needsForm
  const question = card.questions.length === 1 && card.questions[0]!.question !== card.title ? card.questions[0]!.question : ''
  const isProblem = ['failed', 'uncertain'].includes(card.state)
  return {
    id: card.id, sessionId: card.sessionId, revision: card.revision, name: nameOf(session), goal: (engine.settings.briefings && card.briefing?.goal) || goalLine(session.goal), title: isAsk(card) ? card.title : titleOfResult(card),
    text: shorten([question, card.body].filter(Boolean).join('\n\n').replace(/[\s-]+$/, ''), maxText),
    age: formatAge(now - card.createdAt),
    foot: [card.kind === 'decision' && !card.scopeNote ? '' : kindNames[card.scopeNote ? 'scope_violation' : card.kind], placeOf(session, engine)].filter(Boolean).join(' · '),
    isDanger: card.scopeNote !== '' || ['security', 'scope_violation'].includes(card.kind),
    note: [card.scopeNote, isProblem ? card.stateNote : '', whereToAnswer(card, needsForm, canReply, isAwake)].filter(Boolean).join(' '),
    briefing: engine.settings.briefings ? card.briefing : null, isBriefing: engine.settings.briefings && ['none', 'making'].includes(card.briefingState) && ( ['decision', 'permission', 'stuck'].includes(card.kind)),
    isOwn: session.id === ownId, canReply, canOpen: session.capabilities.open,
    choices: canReply ? card.options.map(option => ({ id: option.id, label: option.label, text: textOf(option), isBest: option.recommended && !(card.scopeNote && option.source === 'agent') })) : [],
  }
}

/** An answer that the AI wrote shows the exact text that goes to the chat. */
function textOf({ rationale, tradeoff, source, instruction, label }: DecisionOption): string {
  const text = [rationale, tradeoff].filter(Boolean).join('. Downside: ')
  return source === 'ai' && instruction !== label ? `${text} It sends: "${instruction}"` : text
}

function whereToAnswer(card: AttentionItem, needsForm: boolean, canReply: boolean, isAwake: boolean): string {
  if (card.kind === 'permission') return 'Only the chat itself can take this OK.'
  if (needsForm) return 'Answer this in the chat, or on the big page.'
  if (!canReply) return isAsk(card) ? 'Answer this in the chat.' : ''
  if (!isAwake) return 'It sleeps now. Your answer opens it for some seconds, and then you are back here.'
  const isPlan = card.requestId !== null && !card.questions.length
  return isPlan ? 'Approve the plan in the chat. From here you can send changes.' : ''
}
