import { useEffect, useState } from 'react'
import type { ChatFacts, ChatPullRequest } from '@acc/core'
import type { SessionView } from '@acc/service/src/engine'
import { post } from './store'
import { Age, Section } from './ui'

const firstLinks = 8
const short = new Intl.NumberFormat('en', { notation: 'compact', maximumSignificantDigits: 3 })
const states: Record<ChatPullRequest['state'], string> = { open: 'open', draft: 'draft', merged: 'merged', closed: 'closed', unknown: 'not known' }

/** The tab writes the same text (`costText` in tab.tsx). */
function costText({ cost, isCostPartial }: ChatFacts): string {
  if (cost < 0.01) return isCostPartial ? 'not known' : 'less than $0.01'
  return `${isCostPartial ? 'more than ' : ''}$${cost < 10 ? cost.toFixed(2) : Math.round(cost)}`
}

export type FactsState = { facts: ChatFacts | null; hasProblem: boolean }

/** Read when the user opens the chat, and again after each turn. */
export function useFacts(session: SessionView | undefined): FactsState {
  const [state, setState] = useState<FactsState & { id: string }>({ facts: null, hasProblem: false, id: '' })
  const id = session?.id ?? ''
  useEffect(() => {
    let isOld = false
    const read = async (withStates: boolean) => {
      const facts = await post<ChatFacts>('/api/facts', { id, withStates })
      if (!isOld) setState({ facts, hasProblem: false, id })
      return facts
    }
    // GitHub is slower than the files of the chat, so its states come after the numbers.
    if (id) read(false).then(facts => { if (facts.prs.length && !isOld) read(true).catch(() => {}) }, () => { if (!isOld) setState({ facts: null, hasProblem: true, id }) })
    return () => { isOld = true }
  }, [id, session?.turnAt])
  return state.id === id ? state : { facts: null, hasProblem: false }
}

/** What the chat used, and its pull requests and links. */
export function ChatNumbers({ facts, hasProblem }: FactsState) {
  const [showsAll, setShowsAll] = useState(false)
  if (!facts) return <p className="hint" role="status">{hasProblem ? 'The numbers of this chat could not be read.' : 'Reading the numbers of this chat…'}</p>
  const { turns, tokens, models, prs, links, startedAt } = facts
  return (
    <>
      <Section title="This chat in numbers">
        <dl className="numbers">
          <div><dt>Turns</dt><dd>{turns}</dd></div>
          <div title={`Written by the agent: ${tokens.written.toLocaleString()}. New text for the agent: ${tokens.fresh.toLocaleString()}. Read again: ${tokens.reread.toLocaleString()}.`}><dt>Tokens</dt><dd>{short.format(tokens.total)}</dd></div>
          <div><dt>Written by the agent</dt><dd>{short.format(tokens.written)}</dd></div>
          <div><dt>Cost at API prices</dt><dd>{costText(facts)}</dd></div>
          {turns > 0 && <div><dt>Started</dt><dd><Age at={startedAt} /></dd></div>}
        </dl>
        <p className="hint">The cost is an estimate. With a plan at a fixed price you do not pay it.{models.length > 0 && ` Models: ${models.map(model => model.replace('claude-', '')).join(', ')}.`}</p>
      </Section>
      {prs.length > 0 && <Section title={`Pull requests (${prs.length})`}><ul className="prs">{prs.slice(0, showsAll ? undefined : firstLinks).map(pr => (
        <li key={pr.url}><span className={`pr ${pr.state}`}>{states[pr.state]}</span><a href={pr.url} target="_blank" rel="noreferrer">{pr.repo.split('/')[1]} #{pr.number}</a><span dir="auto">{pr.title}</span><small>{[pr.note, !pr.isOwn && 'only mentioned'].filter(Boolean).join(', ')}</small></li>
      ))}</ul></Section>}
      {links.length > 0 && <Section title={`Links (${links.length})`}><ul className="prs">{links.slice(0, showsAll ? undefined : firstLinks).map(({ url, kind, label }) => <li key={url}><span className="pr">{kind}</span><a href={url} target="_blank" rel="noreferrer">{label}</a></li>)}</ul></Section>}
      {Math.max(prs.length, links.length) > firstLinks && <button className="button" onClick={() => setShowsAll(!showsAll)}>{showsAll ? 'Show fewer' : 'Show all'}</button>}
    </>
  )
}
