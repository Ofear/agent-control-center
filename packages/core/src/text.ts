import type { AttentionItem, Briefing, NextStep, DecisionOption, Question, Session } from './types'

export const shorten = (text: string, max: number) => (text.length <= max ? text : text.slice(0, max - 1).trimEnd() + '…')
/** Runs a job for each item, some at the same time. */
export async function inGroups<T>(items: T[], size: number, job: (item: T) => Promise<unknown>) {
  for (let start = 0; start < items.length; start += size) await Promise.all(items.slice(start, start + size).map(job))
}

/** A chat that sleeps can take a new message after it was opened. A question or a plan ended together with its program. */
export const canTakeAnswer = ({ capabilities }: Session, card?: AttentionItem) => capabilities.reply || (capabilities.wake === true && !card?.requestId)

/** The name that the user gave, or the one from Claude. */
export const nameOf = (session: Session) => session.titleOverride ?? session.title

export const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

/** Claude adds hidden notes to some prompts. The user did not write them, so they are left out. */
export const ownWords = (text: string) => text.replace(/<(system-reminder|command-[a-z]+|local-command-[a-z]+)>[\s\S]*?<\/\1>/g, '').replace(/<\/?pasted_content[^>]*>/g, '').trim()

export function firstSentence(text: string, max = 160): string {
  const plain = oneLine(text.replace(/```[\s\S]*?```/g, ' ').replace(/[*_#`>|]/g, ''))
  const end = plain.search(/[.!?](\s|$)/)
  return shorten(end > 0 ? plain.slice(0, end + 1) : plain, max)
}

/** Commands that change Claude Code itself. They are no request to the agent. */
export const isSettingCommand = (text: string) => /^\/(model|effort|fast|config|clear|compact|context|cost|usage|status|statusline|permissions|mcp|plugin|plugins|reload-plugins|login|logout|resume|rename|theme|output-style|hooks|agents|memory|help|exit|doctor|add-dir|ide|vim|keybindings|terminal-setup|control-center)(\s|$)/.test(text.trim())

/** "/api/orders" is an address of a page. It tells something, so it stays. */
const isFilePath = (path: string) => /^@?(~|[A-Za-z]:|[\\/](home|Users|root|mnt|opt|usr|var|tmp|etc)[\\/])/.test(path) || /\.[A-Za-z]\w{0,7}$/.test(path)

/** The first request in one short line. Files keep only their name, because a full path tells nothing about the goal. */
export function goalLine(goal: string, max = 140): string {
  const nameOf = (path: string) => path.split(/[\\/]/).at(-1)!
  const withNames = goal.replace(/@"([^"\n]+)"/g, (_, path: string) => nameOf(path)).replace(/(?<![\w:/\\.])@?(?:~|[A-Za-z]:)?(?:[\\/][^\s"\\/]+){2,}/g, path => (isFilePath(path) ? nameOf(path) : path))
  const plain = withNames.replace(/```\w*/g, ' ').replace(/^[\s#>*-]+/gm, ' ')
  const line = oneLine(plain)
  return isSettingCommand(line) ? '' : shorten(line, max)
}

/** The question an agent wrote at the end of its text, or null when it did not ask. */
export function findClosingQuestion(answer: string): string | null {
  const lines = answer.replace(/```[\s\S]*?```/g, '').split('\n').map(line => line.trim()).filter(Boolean)
  const tail = lines.slice(-12).reverse()
  const asked = tail.find(line => /\?["'*_)\s]*$/.test(line))
  return asked ? oneLine(asked.replace(/^[-*>#\s]+/, '').replace(/[*_`]/g, '')) : null
}

/** Reads a numbered or lettered list that stands near the end of the text. */
export function findListedChoices(answer: string): string[] {
  const lines = answer.split('\n').map(line => line.trim()).filter(Boolean).slice(-14)
  const choices: string[] = []
  for (const line of lines) {
    const match = /^(?:[-*]\s*)?\**(?:option\s+)?([1-6]|[A-F])\**[.):]\s+(.{3,})$/i.exec(line)
    if (match?.[2]) choices.push(oneLine(match[2].replace(/[*_`]/g, '')))
  }
  const areQuestions = choices.some(choice => choice.endsWith('?'))
  return choices.length >= 2 && choices.length <= 4 && !areQuestions ? choices : []
}

type Choice = { text: string; reason: string; isBest: boolean; message?: string }
const isPraise = (reason: string) => /\b(my pick|recommend\w*|i suggest|best)\b/i.test(reason) && !/\b(not|never|no)\b|n't\b/i.test(reason)
/** "Your choices: " or "Reply **yes** or **no**". */
const choicesStart = /\b(?:(?:choices?|options?|choose|pick)\b[^:*]{0,40}:|(?:reply|say|answer|type)\s+(?:with\s+)?(?=\*\*))/i
const boldPart = /\*\*([^*]{2,60}?)[.:]?\*\*(?:\s*\(([^)]*)\))?/g

/** Reads choices from a sentence such as: Your choices: **Fix it** (my pick), **Wait**, or **Stop**. */
export function findNamedChoices(answer: string): Choice[] {
  const line = answer.split('\n').slice(-14).findLast(text => choicesStart.test(text))
  if (!line) return []
  const start = choicesStart.exec(line)!
  const startAt = start.index + start[0].length - 1
  const found = [...line.matchAll(boldPart)].filter(match => match.index > startAt).map(([, text, reason = '']) => ({ text: oneLine(text!), reason: oneLine(reason), isBest: isPraise(reason) }))
  return found.length >= 2 && found.length <= 5 ? found : []
}

const yesNoQuestion = /^(should|shall|do|does|may|can|could|would|is|are|want)\b/i
/** Reads short answers from the end of a question such as: Shall I publish it: yes, or not yet? */
export function findShortAnswers(question: string): string[] {
  const end = /:\s+([^:?]*\bor\b[^:?]*)\?*$/.exec(question)?.[1]
  const parts = end?.split(/\s*,\s*or\s+|\s+or\s+|\s*,\s*/).map(part => part.trim()).filter(Boolean) ?? []
  if (parts.length < 2 || parts.length > 4 || parts.some(part => part.length > 40)) return []
  // "Should I delete these: old-1, old-2?" names things. It does not name answers.
  if (yesNoQuestion.test(question) && !parts.some(part => /^(yes|no|not)\b/i.test(part))) return []
  return parts.map(part => part.replace(/^[a-z](?=[a-z]*(\s|$))/, first => first.toUpperCase()))
}

/** An answer that only stops something is safe, also when the question is about something big. */
const isRefusal = (text: string) => /^(no\b|not\b|don.t\b|do not\b|later\b|wait\b|stop\b|skip\b|cancel\b|keep\b)/i.test(text.trim())

const isRisky = (text: string) => /\b(delet(?:e|es|ing)|drops?|remove all|force[- ]push|push(?:es)?|deploys?|releases?|publish(?:es)?|merges?|migrat\w*|reset --hard|rm -\w+|wipes?|erases?|production|pays?|send (?:it|the|an?) (?:mail|email|message))\b/i.test(text)
export const riskOf = (text: string): 'low' | 'high' => (isRisky(text) ? 'high' : 'low')

export function optionsFromQuestion(question: Question): DecisionOption[] {
  const marked = question.options.findIndex(option => /recommended/i.test(option.label))
  const options = question.options.map((option, index): DecisionOption => ({
    id: `q${index}`,
    label: option.label.replace(/\s*\(recommended\)\s*/i, ''),
    instruction: option.label,
    rationale: option.description,
    tradeoff: '',
    recommended: index === marked,
    risk: riskOf(`${option.label} ${option.description}`),
    action: 'answer',
    source: 'agent',
  }))
  return [...options.filter(option => option.recommended), ...options.filter(option => !option.recommended)]
}

/** Buttons for a question the agent wrote as plain text. Each one quotes the question or its list. */
export function optionsFromText(question: string, answer: string, nextStep?: NextStep): DecisionOption[] {
  const make = (id: string, label: string, instruction: string, rationale: string): DecisionOption =>
    ({ id, label, instruction, rationale, tradeoff: '', recommended: false, risk: riskOf(instruction), action: 'message', source: 'rules' })
  const choose = ({ text, reason, isBest, message }: Choice, index: number): DecisionOption => {
    const option = make(`t${index}`, shorten(text, 60), message || `About your question "${question}": choose this option: ${text}`, reason)
    return { ...option, recommended: isBest, risk: isRefusal(text) && !isRisky(`${text} ${message ?? ''}`) ? 'low' : riskOf([question, text, reason, message].join(' ')) }
  }
  const plain = (texts: string[]) => texts.map(text => ({ text, reason: '', isBest: false }))
  // The answers that Claude made for its own box are the best ones, and the first of them is what Claude suggests.
  if (nextStep?.choices.length) return nextStep.choices.map(({ label, text, message }, index) => choose({ text: label, reason: text, isBest: index === 0 && nextStep.choices.length > 1, message }, index))
  const choices = [plain(findListedChoices(answer)), findNamedChoices(answer), plain(findShortAnswers(question))].find(list => list.length)
  if (choices) return choices.map(choose)

  const proposal = /^(?:should i|shall i|do you want me to|would you like me to|may i|can i|want me to)\s+(.+?)\?*$/i.exec(question)?.[1]
  if (!proposal) return []
  return [
    make('yes', `Yes: ${shorten(proposal, 48)}`, `Yes. Please ${proposal}. Do only this, and stop if it needs more changes than you described.`, 'Accepts what the agent proposed'),
    make('no', `No: do not ${shorten(proposal, 40)}`, `No. Do not ${proposal}. Leave this as it is and tell me what you suggest next.`, 'Refuses the proposal and asks for the next idea'),
  ]
}

const pathPattern = /(?:^|[\s`"'(\[])((?:\.{0,2}\/)?(?:[\w@.-]+\/)+[\w@.-]*\.[A-Za-z]\w{0,7})(?=$|[\s`"'),:;\]]|[.?!](?:\s|$))/g

/** Files with a folder and an ending, such as web/page.ts. Words such as "yes/no" and names with no folder do not count. */
export function findPaths(text: string): string[] {
  const found = new Set<string>()
  for (const match of text.matchAll(pathPattern)) {
    const path = match[1]!
    found.add(path.replace(/^\.\//, ''))
  }
  return [...found]
}

/** The buttons of the agent stay as they are, and only get the missing text below them. Without buttons, the answers of the AI become buttons, and each one shows the text that it sends. */
export function optionsFromBriefing(card: AttentionItem, briefing: Briefing): DecisionOption[] {
  const same = (label: string) => briefing.answers.find(answer => answer.label.trim().toLowerCase() === label.trim().toLowerCase())
  if (card.options.length) return card.options.map(option => ({ ...option, rationale: option.rationale || (same(option.label)?.effect ?? '') }))
  // A plan is approved in the chat only, and a question with several parts has its own form. A button here would send the wrong thing.
  if (card.kind !== 'decision' || card.requestId !== null) return []
  return briefing.answers.filter(answer => answer.reply.trim()).map(({ label, reply, effect }, index): DecisionOption => ({
    id: `ai${index}`, label, instruction: reply, rationale: effect, tradeoff: '', recommended: false, action: 'message', source: 'ai',
    risk: isRefusal(label) && !isRisky(`${label} ${reply}`) ? 'low' : riskOf([card.title, label, reply, effect].join(' ')),
  }))
}
