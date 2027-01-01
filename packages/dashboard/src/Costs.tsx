import { useEffect, useState } from 'react'
import type { CostLine, CostView } from '@acc/core'
import { post } from './store'

const firstLines = 10
const money = (dollars: number) => `$${dollars < 10 ? dollars.toFixed(2) : Math.round(dollars).toLocaleString('en')}`
/** "2027-01-31" is a day here, not midnight in London. */
const dateOf = (day: string) => new Date(`${day}T12:00:00`)
const dayText = (day: string) => dateOf(day).toLocaleDateString('en', { weekday: 'short', day: 'numeric', month: 'short' })

/** What all chats cost in the last days, with the prices of the Claude API. */
export function Costs({ search, onSession }: { search: string; onSession: (id: string) => void }) {
  const [days, setDays] = useState<7 | 30>(7)
  const [found, setFound] = useState<{ days: number; view: CostView } | null>(null)
  const [hasProblem, setProblem] = useState(false)
  useEffect(() => {
    let isOld = false
    setProblem(false)
    post<CostView>('/api/costs', { days }).then(view => { if (!isOld) setFound({ days, view }) }, () => { if (!isOld) setProblem(true) })
    return () => { isOld = true }
  }, [days])
  const view = found?.days === days ? found.view : null
  const words = search.toLowerCase().split(/\s+/).filter(Boolean)
  const fitting = (lines: CostLine[]) => lines.filter(({ name }) => words.every(word => name.toLowerCase().includes(word)))

  return (
    <div className="home costs">
      <header className="headline">
        <div><h2>{view ? `${view.isPartial ? 'More than ' : ''}${money(view.total)} in ${days} days` : 'Costs'}</h2>
        <p role="status">{hasProblem ? 'The chats could not be read.' : view ? 'With the prices of the Claude API. In a plan with a fixed price you do not pay this.' : 'Reading the chats of these days…'}</p></div>
        <div className="small-actions" role="group" aria-label="Time">{([7, 30] as const).map(item => <button key={item} className={item === days ? 'button strong' : 'button'} aria-pressed={item === days} onClick={() => setDays(item)}>{item} days</button>)}</div>
      </header>
      {view && <>
        {words.length > 0 && !fitting([...view.projects, ...view.families]).length && <p className="nothing">No project and no chat fits your search.</p>}
        <section className="group" aria-label="Each day"><h3>Each day</h3><DayBars key={days} days={view.days} /></section>
        <Lines title="Projects" lines={fitting(view.projects)} total={view.total} />
        <Lines title="Chats, each with the chats it started" lines={fitting(view.families)} total={view.total} onOpen={onSession} />
      </>}
    </div>
  )
}

function DayBars({ days }: { days: CostView['days'] }) {
  const most = Math.max(...days.map(item => item.cost), 0.01)
  const isLong = days.length > 10
  const top = days.findIndex(item => item.cost === most)
  /** All bars are one stop for the Tab key. The arrows go from day to day. */
  const [active, setActive] = useState(days.length - 1)
  const move = (event: React.KeyboardEvent<HTMLOListElement>) => {
    const next = active + (event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0)
    if (next === active || !days[next]) return
    event.preventDefault()
    setActive(next)
    ;(event.currentTarget.children[next] as HTMLElement).focus()
  }
  return (
    <ol className="bars" onKeyDown={move}>{days.map(({ day, cost }, index) => (
      <li key={day} tabIndex={index === active ? 0 : -1} onFocus={() => setActive(index)} aria-label={`${dayText(day)}: ${money(cost)}`}>
        <span className="bar-tip" aria-hidden="true">{dayText(day)}<b>{money(cost)}</b></span>
        <span className="bar-space"><i style={{ height: `${(cost / most) * 100}%` }}>{(!isLong || index === top) && <b>{money(cost)}</b>}</i></span>
        <small>{isLong ? (index % 7 === days.length % 7 || index === days.length - 1 ? dateOf(day).getDate() : '') : dateOf(day).toLocaleDateString('en', { weekday: 'short' })}</small>
      </li>
    ))}</ol>
  )
}

function Lines({ title, lines, total, onOpen }: { title: string; lines: CostLine[]; total: number; onOpen?: (id: string) => void }) {
  const [showsAll, setShowsAll] = useState(false)
  if (!lines.length) return null
  return (
    <section className="group" aria-label={title}><h3>{title}</h3>
      <table className="cost-lines"><thead><tr><th>Name</th><th>Chats</th><th>Part</th><th>Cost</th></tr></thead>
        <tbody>{lines.slice(0, showsAll ? undefined : firstLines).map(({ id, name, cost, chats }) => (
          <tr key={id}><td dir="auto">{onOpen && id ? <button className="link" onClick={() => onOpen(id)}>{name}</button> : name}</td><td>{chats}</td><td>{total ? `${Math.round((cost / total) * 100)}%` : ''}</td><td>{money(cost)}</td></tr>
        ))}</tbody></table>
      {lines.length > firstLines && <button className="button" onClick={() => setShowsAll(!showsAll)}>{showsAll ? 'Show fewer' : `Show all ${lines.length}`}</button>}
    </section>
  )
}
