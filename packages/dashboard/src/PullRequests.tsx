import { useEffect, useState } from 'react'
import type { OpenPullRequest, PullRequestList } from '@acc/core'
import { post } from './store'

/** The open pull requests of all chats in one list. */
export function PullRequests({ search, selected, onSession }: { search: string; selected: string | null; onSession: (id: string) => void }) {
  const [list, setList] = useState<PullRequestList | null>(null)
  const [isAsking, setAsking] = useState(true)
  const [hasProblem, setProblem] = useState(false)
  const [round, setRound] = useState(0)
  useEffect(() => {
    let isOld = false
    const read = async (withStates: boolean) => { const found = await post<PullRequestList>('/api/prs', { withStates }); if (!isOld) setList(found) }
    setAsking(true)
    setProblem(false)
    // The last known states come at once. The states of now come from GitHub, some seconds later.
    read(false).then(() => read(true)).catch(() => { if (!isOld) setProblem(true) }).finally(() => { if (!isOld) setAsking(false) })
    return () => { isOld = true }
  }, [round])

  const missing = list?.unanswered ?? 0
  const isSilent = missing > 0 && missing === list!.count
  const words = search.toLowerCase().split(/\s+/).filter(Boolean)
  const fits = ({ pr, chats }: OpenPullRequest) => { const text = `${pr.repo} ${pr.number} ${pr.title} ${chats.map(chat => chat.name).join(' ')}`.toLowerCase(); return words.every(word => text.includes(word)) }
  const groups = (list?.groups ?? []).map(({ title, items }) => ({ title, items: items.filter(fits) })).filter(group => group.items.length)
  const shown = groups.reduce((sum, group) => sum + group.items.length, 0)
  return (
    <div className="home">
      <header className="headline">
        <div><h2>{list ? `${shown} open ${shown === 1 ? 'pull request' : 'pull requests'}` : 'Open pull requests'}</h2>
        <p role="status">{isAsking ? 'Asking GitHub for the states of now…' : hasProblem ? 'The list could not be read.' : isSilent ? 'GitHub gave no answer. Install the "gh" program and log in with "gh auth login". Until then you see only the last known states.' : missing ? `GitHub gave no state for ${missing} of them. Your login may not see these repositories.` : 'From all chats in Claude Desktop, also archived ones.'}</p></div>
        <button className="button" disabled={isAsking} onClick={() => setRound(round + 1)}>Ask GitHub again</button>
      </header>
      {groups.map(({ title, items }) => (
        <section key={title} className="group" aria-label={title}><h3>{title} ({items.length})</h3><ul className="prs open-prs">{items.map(({ pr, chats }) => (
          <li key={pr.url}>
            <a href={pr.url} target="_blank" rel="noreferrer">{pr.repo.split('/')[1]} #{pr.number}</a>
            <span dir="auto">{pr.title}</span>
            <small>{pr.note}</small>
            <span className="pr-chats">{chats.slice(0, 2).map(chat => <button key={chat.id} className={selected === chat.id ? 'link on' : 'link'} dir="auto" onClick={() => onSession(chat.id)}>{chat.name}</button>)}{chats.length > 2 && <small>and {chats.length - 2} more</small>}</span>
          </li>
        ))}</ul></section>
      ))}
      {list && !isAsking && !shown && <p className="nothing">{words.length ? 'No pull request fits your search.' : 'No open pull request. Claude Desktop knows the ones that its chats made.'}</p>}
    </div>
  )
}
