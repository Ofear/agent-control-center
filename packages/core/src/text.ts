import type { DecisionOption, Question } from './types'

export const shorten = (text: string, max: number) => (text.length <= max ? text : text.slice(0, max - 1).trimEnd() + '…')
/** Runs a job for each item, some at the same time. */
export async function inGroups<T>(items: T[], size: number, job: (item: T) => Promise<unknown>) {
  for (let start = 0; start < items.length; start += size) await Promise.all(items.slice(start, start + size).map(job))
}

export const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

/** Claude adds hidden notes to some prompts. The user did not write them, so they are left out. */
export const ownWords = (text: string) => text.replace(/<(system-reminder|command-[a-z]+|local-command-[a-z]+)>[\s\S]*?<\/\1>/g, '').replace(/<\/?pasted_content[^>]*>/g, '').trim()

export function firstSentence(text: string, max = 160): string {
  const plain = oneLine(text.replace(/```[\s\S]*?```/g, ' ').replace(/[*_#`>|]/g, ''))
  const end = plain.search(/[.!?](\s|$)/)
  return shorten(end > 0 ? plain.slice(0, end + 1) : plain, max)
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
  return choices.length >= 2 && choices.length <= 4 ? choices : []
}

const isRisky = (text: string) => /\b(delete|drop|remove all|force[- ]push|push|deploy|release|publish|merge|migrat\w*|reset --hard|production|pay|send (?:it|the|an?) (?:mail|email|message))\b/i.test(text)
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
export function optionsFromText(question: string, answer: string): DecisionOption[] {
  const choices = findListedChoices(answer)
  const make = (id: string, label: string, instruction: string, rationale: string): DecisionOption =>
    ({ id, label, instruction, rationale, tradeoff: '', recommended: false, risk: riskOf(instruction), action: 'message', source: 'rules' })
  if (choices.length) return choices.map((choice, index) => make(`t${index}`, shorten(choice, 60), `About your question "${question}": choose this option: ${choice}`, 'From the list the agent wrote'))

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
