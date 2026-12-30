import { useEffect, useState, type ReactNode } from 'react'
import { formatAge, type Session } from '@acc/core'
import { stateFor, type Tone } from './labels'

export function useNow(ms: number): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(timer) }, [ms])
  return now
}
export function useMedia(query: string): boolean {
  const [isOn, setOn] = useState(() => matchMedia(query).matches)
  useEffect(() => { const list = matchMedia(query); const onChange = () => setOn(list.matches); onChange(); list.addEventListener('change', onChange); return () => list.removeEventListener('change', onChange) }, [query])
  return isOn
}
export function Age({ at }: { at: number }) {
  const now = useNow(5000)
  const text = at ? formatAge(now - at) : 'never'
  return <time title={at ? new Date(at).toLocaleString() : ''}>{text === 'now' || text === 'never' ? text : `${text} ago`}</time>
}
export const Mark = ({ tone, label }: { tone: Tone; label: string }) => <span className={`mark ${tone}`}>{label}</span>
export function StateMark({ session, isAsking = false }: { session: Session; isAsking?: boolean }) { return <Mark {...stateFor(session, new Set(isAsking ? [session.id] : []))} /> }
export const Section = ({ title, children, note }: { title: string; children: ReactNode; note?: ReactNode }) => <section className="part"><h3>{title}{note && <small>{note}</small>}</h3>{children}</section>
export const Problem = ({ text }: { text: string }) => (text ? <p className="problem" role="alert">{text}</p> : null)
