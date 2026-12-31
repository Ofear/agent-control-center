type Choice = { id: string; label: string; text: string; isBest: boolean }
type Briefing = { about: string; done: string[]; wants: string }
type Card = { id: string; sessionId: string; revision: number; name: string; title: string; text: string; age: string; foot: string; isDanger: boolean; note: string; briefing: Briefing | null; isBriefing: boolean; isOwn: boolean; canReply: boolean; canOpen: boolean; choices: Choice[] }
type Chat = { id: string; name: string; note: string; place: string; age: string; tone: 'run' | 'ask' | 'review' | 'calm'; isOwn: boolean; canOpen: boolean }
type View = { asks: Card[]; looks: Card[]; recent: Chat[]; running: number; chats: number; isReading?: boolean }
export type Program = { config: { url: string; token: string } | null; sessionId: string; start: () => Promise<string>; openPage: () => Promise<string> }

export const tabId = 'control-center'
const slowTries = 3
/** The colors of the big page. Each card color has its own text colors, so it is easy to read in light and dark. */
const colors = {
  strong: { back: '#f2cc47', text: '#1b1700', soft: '#5a4c00' },
  /** Thin yellow over the background of Claude, with the text colors of Claude. */
  quiet: { back: '#f2cc4726', text: undefined, soft: undefined },
  danger: { back: '#b93325', text: '#ffffff', soft: '#ffe3de' },
}
const dotColors = { run: '#2fa56e', ask: '#d9ad1c', review: '#8d91ee', calm: 'inactive' }
/** With many cards only the first ones have the strong color, so the top still stands out. The page does the same. */
const fewCards = 6
const strongCards = 3
const twoColumns = 76
/** More rows are behind a button, so the last active chats are easy to reach. */
const firstRows = 4

let view: View | null = null
let lastText = ''
let isStarting = false
let hasStarted = false
let failedTries = 0
let problem = ''
let goodNews = ''
/** The card whose answer is being sent now. A second click on it does nothing. */
let sendingCard = ''
let confirming = ''
let sentCount = 0
/** The card that is open. Null: the tab shows all chats. */
let openCard: string | null = null
let showsAll = false
/** With a briefing, the message of the agent is closed until the user wants it. */
let showsMessage = false

const count = (number: number, one: string, many: string) => `${number} ${number === 1 ? one : many}`
function redraw($: any) {
  $.ui.invalidate('ui.render')
}

async function ask($: any, program: Program, path: string, body: unknown): Promise<any> {
  if (!program.config) throw new Error('The control center is closed.')
  const response = await $.http.fetch(`${program.config.url}/bridge/tab${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${program.config.token}` }, body: JSON.stringify(body), timeoutMs: 25_000,
  })
  if (!response.ok) throw new Error(`The control center did not take it (${response.status}).`)
  return response.text
}

/** Runs all the time while the tab is open. An old problem goes away when the chats change. */
export async function followChats($: any, program: Program) {
  const before = lastText
  await readTab($, program)
  if (lastText === before || isStarting || !view) return
  problem = ''
  goodNews = ''
  redraw($)
}

/** Reads the chats again. The tab is drawn again only when something changed. */
async function readTab($: any, program: Program) {
  try {
    const text = await ask($, program, '', { sessionId: program.sessionId })
    failedTries = 0
    if (text === lastText) return
    lastText = text
    view = JSON.parse(text)
    if (![...view!.asks, ...view!.looks].some(card => card.id === openCard)) openCard = null
    redraw($)
  } catch {
    failedTries += 1
    if (failedTries !== slowTries) return
    view = null
    lastText = ''
    redraw($)
  }
}

/** The first time the tab is on the screen, it starts the program. */
export async function startOnce($: any, program: () => Program) {
  if (hasStarted) return
  hasStarted = true
  await startProgram($, program)
}

export async function startProgram($: any, program: () => Program) {
  if (isStarting) return
  isStarting = true
  problem = ''
  redraw($)
  problem = await program().start()
  failedTries = 0
  await readTab($, program())
  if (view) problem = ''
  isStarting = false
  redraw($)
}

export function markClosed() {
  view = null
  lastText = ''
  failedTries = slowTries
}

async function act($: any, program: Program, job: () => Promise<string>) {
  problem = ''
  goodNews = ''
  redraw($)
  try { problem = await job() } catch (error) { problem = (error as Error).message }
  await readTab($, program)
  redraw($)
}

const confirmKey = (card: Card, optionId = '') => `${card.id}:${card.revision}:${optionId}`

async function answer($: any, program: Program, card: Card, reply: { optionId?: string; text?: string }): Promise<string> {
  if (sendingCard === card.id) return ''
  sendingCard = card.id
  try { return await sendAnswer($, program, card, reply) } finally { sendingCard = '' }
}

async function sendAnswer($: any, program: Program, card: Card, reply: { optionId?: string; text?: string }): Promise<string> {
  const confirmed = confirming === confirmKey(card, reply.optionId)
  confirming = ''
  sentCount += 1
  const key = `tab-${program.sessionId}-${await $.clock.now()}-${sentCount}`
  const result = JSON.parse(await ask($, program, '/answer', { ...reply, sessionId: card.sessionId, cardId: card.id, revision: card.revision, key, confirmed }))
  if (!result.ok && result.code === 'confirm') confirming = confirmKey(card, reply.optionId)
  if (!result.ok) return result.message
  if (openCard === card.id) openCard = null
  goodNews = `Your answer is on its way to "${card.name}".`
  return ''
}

async function openChat($: any, program: Program, id: string): Promise<string> {
  const result = JSON.parse(await ask($, program, '/open', { id }))
  return result.ok ? '' : result.detail
}

export function drawTab($: any, e: any, program: () => Program) {
  const { Box, Text, Button, Input, Markdown } = $.ui.resolve(e)
  const waiting = new Set(view?.asks.map(card => card.sessionId)).size
  const title = !view ? 'Control Center' : waiting ? count(waiting, 'chat waits for you', 'chats wait for you') : 'Nothing waits for you'
  const run = (job: () => Promise<string>) => () => act($, program(), job)
  const show = (cardId: string | null) => () => {
    openCard = cardId
    confirming = ''
    problem = ''
    goodNews = ''
    showsMessage = false
    redraw($)
    // Most briefings are ready before. This makes one for a card that is far down in the list.
    const card = [...(view?.asks ?? []), ...(view?.looks ?? [])].find(item => item.id === cardId)
    if (card && !card.briefing) void act($, program(), async () => { await ask($, program(), '/card', { id: card.id, do: 'brief' }); return '' })
  }

  if (e.props.placement === 'widget') return <Text color={waiting ? 'warning' : undefined} weight="semibold">{title}</Text>
  if (!view) return drawClosed()
  const opened = [...view.asks, ...view.looks].find(card => card.id === openCard)
  return opened ? drawOpenCard(opened) : drawHome(view)

  function drawClosed() {
    const isWaiting = isStarting || (failedTries < slowTries && !problem)
    return (
      <Box flexDirection="column" gap={2} padding={2}>
        <Text size="title" weight="bold">{title}</Text>
        <Text dimColor>{isWaiting ? 'Starting…' : problem || 'It is closed.'}</Text>
        {!isWaiting && <Box flexDirection="row"><Button key="start" variant="primary" label="Start it" onPress={() => startProgram($, program)} /></Box>}
      </Box>
    )
  }

  function drawHome({ asks, looks, recent, running, chats, isReading }: View) {
    const columns = e.props.bodyColumns >= twoColumns ? 2 : 1
    const rows = Array.from({ length: Math.ceil(asks.length / columns) }, (_, row) => asks.slice(row * columns, (row + 1) * columns))
    const facts = [running && `${running} ${running === 1 ? 'runs' : 'run'} now`, looks.length && `${count(looks.length, 'result', 'results')} to look at`, count(chats, 'chat', 'chats'), isReading && 'still reading the older chats']
    return (
      <Box flexDirection="column" gap={3} padding={2}>
        <Box flexDirection="row" justifyContent="space-between" alignItems="flex-start" gap={2}>
          <Box flexDirection="column" gap={0.5}>
            <Text size="title" weight="bold">{title}</Text>
            <Text dimColor>{facts.filter(Boolean).join(' · ')}</Text>
          </Box>
          <Button key="page" label="Open the big page" onPress={run(() => program().openPage())} />
        </Box>
        {drawNews()}
        {asks.length > 0 && <Box flexDirection="column" gap={1.5}>
          {rows.slice(0, showsAll ? undefined : firstRows).map((cards, row) => <Box key={`row-${row}`} flexDirection="row" gap={1.5}>{cards.map((card, column) => drawNote(card, row * columns + column, asks.length))}{cards.length < columns && row > 0 && <Box flexGrow={1} width="50%" minWidth={0} />}</Box>)}
          {rows.length > firstRows && <Box flexDirection="row"><Button key="all" label={showsAll ? 'Show fewer' : `Show all ${asks.length}`} onPress={() => { showsAll = !showsAll; redraw($) }} /></Box>}
        </Box>}
        {recent.length > 0 && drawGroup('Last active', recent.map(chat => drawRow({ key: `chat-${chat.id}`, ...chat, onPress: run(() => openChat($, program(), chat.id)) })))}
        {looks.length > 0 && drawGroup('To look at', looks.map(card => drawRow({ key: `card-${card.id}`, name: card.name, note: card.title, place: '', age: card.age, tone: 'review', canOpen: true, isOwn: card.isOwn, onPress: show(card.id) })))}
      </Box>
    )
  }

  function drawNews() {
    if (problem) return <Text color="error">{problem}</Text>
    return goodNews ? <Text color="success">{goodNews}</Text> : null
  }

  function drawNote(card: Card, place: number, total: number) {
    const color = card.isDanger ? colors.danger : place < strongCards || total <= fewCards ? colors.strong : colors.quiet
    return (
      <Box key={`note-${card.id}`} flexDirection="column" flexGrow={1} width="50%" minWidth={0} padding={0} borderStyle="round" borderColor={color === colors.quiet ? '#00000000' : color.back} backgroundColor={color.back}>
        <Button key={`card-${card.id}`} plain label={`${card.name}: ${card.title}`} onPress={show(card.id)}>
          <Box flexDirection="column" gap={0.75} paddingX={2} paddingY={1.25}>
            <Box flexDirection="row" justifyContent="space-between" gap={2}>
              <Text color={color.soft} dimColor={!color.soft} weight="semibold" wrap="truncate-end">{card.isOwn ? 'This chat' : card.name}</Text>
              <Box flexShrink={0}><Text color={color.soft} dimColor={!color.soft}>{card.age === 'now' ? 'new' : `waits ${card.age}`}</Text></Box>
            </Box>
            <Text color={color.text} size="heading" weight="bold" maxLines={4}>{card.title}</Text>
            {card.briefing && <Text color={color.soft} dimColor={!color.soft} maxLines={2}>{card.briefing.about}</Text>}
            {card.foot !== '' && <Text color={color.soft} dimColor={!color.soft} wrap="truncate-end">{card.foot}</Text>}
          </Box>
        </Button>
      </Box>
    )
  }

  function drawGroup(name: string, rows: unknown[]) {
    return <Box flexDirection="column" gap={1}><Text size="heading" weight="bold">{name}</Text><Box flexDirection="column">{rows}</Box></Box>
  }

  function drawRow(row: { key: string; name: string; note: string; place: string; age: string; tone: Chat['tone']; isOwn: boolean; canOpen: boolean; onPress: () => void }) {
    const line = (
      <Box flexDirection="row" alignItems="center" gap={1.5} paddingX={1} paddingY={0.75}>
        <Box flexShrink={0}><Text color={dotColors[row.tone]}>{row.tone === 'calm' ? '○' : '●'}</Text></Box>
        <Box flexShrink={0} width="38%"><Text weight="semibold" wrap="truncate-end">{row.isOwn ? `${row.name} (this chat)` : row.name}</Text></Box>
        <Box flexGrow={1} flexShrink={1} minWidth={0}><Text dimColor wrap="truncate-end">{row.note || row.place}</Text></Box>
        <Box flexShrink={0}><Text dimColor tabular>{row.age}</Text></Box>
      </Box>
    )
    return row.canOpen ? <Button key={row.key} plain label={`${row.name}, ${row.age}`} onPress={row.onPress}>{line}</Button> : line
  }

  function drawOpenCard(card: Card) {
    return (
      <Box key={`open-${card.id}`} flexDirection="column" gap={2} padding={2}>
        <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={2}>
          <Button key="back" label="← All chats" onPress={show(null)} />
          <Text dimColor>{card.age === 'now' ? 'new' : `waits ${card.age}`}</Text>
        </Box>
        <Box flexDirection="column" gap={0.5}>
          <Text size="title" weight="bold">{card.title}</Text>
          <Text dimColor>{[card.isOwn ? 'This chat' : card.name, card.foot].filter(Boolean).join(' · ')}</Text>
        </Box>
        {drawBriefing(card)}
        {card.note !== '' && <Text dimColor>{card.note}</Text>}
        {drawNews()}
        {card.choices.length > 0 && <Box flexDirection="column" gap={1}>{card.choices.map(choice => drawChoice(card, choice))}</Box>}
        {card.canReply && <Input key={`own-${card.id}`} rows={2} placeholder={card.choices.length ? 'Or write your own answer' : 'Write your answer'} submitLabel="send" onSubmit={(text: string) => { if (text.trim()) void act($, program(), () => answer($, program(), card, { text })) }} />}
        {drawSmallActions(card)}
      </Box>
    )
  }

  function drawBriefing({ id, text, briefing, isBriefing }: Card) {
    const message = text !== '' && <Markdown key={`text-${id}`} text={text} />
    if (!briefing) return <Box flexDirection="column" gap={1}>{isBriefing && <Text dimColor>Writing a short briefing for you…</Text>}{message}</Box>
    return (
      <Box flexDirection="column" gap={1.5}>
        {drawPart('What this is about', <Text>{briefing.about}</Text>)}
        {briefing.done.length > 0 && drawPart('Done so far', <Markdown key={`done-${id}`} text={briefing.done.map(line => `- ${line}`).join('\n')} />)}
        <Box flexDirection="column" gap={0.25} borderStyle="round" borderColor={colors.strong.back} backgroundColor={colors.quiet.back} paddingX={2} paddingY={1}>
          <Text weight="bold">What it needs from you</Text>
          <Text>{briefing.wants}</Text>
        </Box>
        {text !== '' && <Box flexDirection="row"><Button key="message" plain label={showsMessage ? '▾ Hide the last message' : '▸ Show the last message of the agent'} onPress={() => { showsMessage = !showsMessage; redraw($) }} /></Box>}
        {showsMessage && message}
        <Text dimColor size="footnote">Short text by AI. It can be wrong.</Text>
      </Box>
    )
  }

  function drawPart(name: string, content: unknown) {
    return <Box flexDirection="column" gap={0.25}><Text weight="bold">{name}</Text>{content}</Box>
  }

  function drawChoice(card: Card, choice: Choice) {
    const isAsking = confirming === confirmKey(card, choice.id)
    const color = isAsking ? colors.danger : choice.isBest ? colors.strong : null
    return (
      <Box key={`choice-${choice.id}`} flexDirection="column" padding={0} borderStyle="round" borderColor={color?.back ?? 'promptBorder'} backgroundColor={color?.back}>
        <Button key={`${card.id}:${choice.id}`} plain label={choice.label} onPress={run(() => answer($, program(), card, { optionId: choice.id }))}>
          <Box flexDirection="column" gap={0.25} paddingX={2} paddingY={1}>
            <Text color={color?.text} weight="semibold">{isAsking ? `Yes, send: ${choice.label}` : choice.label}</Text>
            {choice.text !== '' && <Text color={color?.soft} dimColor={!color}>{choice.text}</Text>}
          </Box>
        </Button>
      </Box>
    )
  }

  function drawSmallActions(card: Card) {
    const change = (what: string) => run(async () => { await ask($, program(), '/card', { id: card.id, do: what }); openCard = null; return '' })
    return (
      <Box flexDirection="row" flexWrap="wrap" gap={1}>
        {card.canOpen && !card.isOwn && <Button key={`open-${card.id}`} variant={card.canReply ? 'secondary' : 'primary'} label="Open the chat" onPress={run(() => openChat($, program(), card.sessionId))} />}
        <Button key={`later-${card.id}`} label="Later (1 hour)" onPress={change('snooze')} />
        <Button key={`done-${card.id}`} label="Mark as done" onPress={change('done')} />
      </Box>
    )
  }
}
