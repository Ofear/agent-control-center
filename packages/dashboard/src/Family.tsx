import { useEffect, useState } from 'react'
import { chatsBelow, childrenOf, inFamilies, type FamilyFacts } from '@acc/core'
import type { SessionView } from '@acc/service/src/engine'
import { costText, short } from './ChatNumbers'
import { nameOf, stateFor } from './labels'
import { post, type AppState } from './store'
import { Mark, Section } from './ui'

const belowOf = (session: SessionView, app: AppState) => chatsBelow(session.id, childrenOf(app.sessions.values())).map(({ item }) => item)

/** The numbers of the chat together with all chats that it started. Null without such chats, or while they are read. */
export function useFamily(session: SessionView | undefined, app: AppState): FamilyFacts | null {
  const [found, setFound] = useState<{ id: string; facts: FamilyFacts } | null>(null)
  const id = session?.id ?? ''
  const below = session ? belowOf(session, app) : []
  const hasBelow = below.length > 0
  /** A new chat or a new turn anywhere in the family changes the numbers. */
  const mark = `${below.length}:${Math.max(session?.turnAt ?? 0, ...below.map(chat => chat.turnAt))}`
  useEffect(() => {
    let isOld = false
    const read = async (withStates: boolean) => { const facts = await post<FamilyFacts>('/api/family', { id, withStates }); if (!isOld) setFound({ id, facts }) }
    if (hasBelow) read(false).then(() => (isOld ? undefined : read(true))).catch(() => {})
    return () => { isOld = true }
  }, [id, hasBelow, mark])
  return found?.id === id && hasBelow ? found.facts : null
}

/** The place under the parent is only for the eyes. A screen reader gets the words. */
export function Below({ session, app }: { session: SessionView; app: AppState }) {
  const parent = app.sessions.get(session.parentId ?? '')
  return parent ? <span className="sr">Started by {nameOf(parent)}. </span> : null
}

export function StartedBy({ session, app, onOpen }: { session: SessionView; app: AppState; onOpen: (id: string) => void }) {
  const parent = app.sessions.get(session.parentId ?? '')
  return parent ? <p className="where">Started by <button className="link" onClick={() => onOpen(parent.id)}>{nameOf(parent)}</button></p> : null
}

/** All chats that this chat started, and the ones that they started. */
export function ChatsBelow({ session, app, asking, family, onOpen }: { session: SessionView; app: AppState; asking: Set<string>; family: FamilyFacts | null; onOpen: (id: string) => void }) {
  const below = belowOf(session, app)
  const listed = inFamilies(below.filter(item => item.isListed), app.sessions)
  if (!below.length) return null
  return (
    <Section title={`Chats started from here (${below.length})`}>
      <ul className="family">{listed.map(({ item, level }) => (
        <li key={item.id} style={{ paddingInlineStart: level * 18 }}>{level > 0 && <Below session={item} app={app} />}<button className="link" dir="auto" onClick={() => onOpen(item.id)}>{nameOf(item)}</button><Mark {...stateFor(item, asking)} /></li>
      ))}</ul>
      <p className="hint">{[family && `All ${family.chats} chats together: ${short.format(family.tokens.total)} tokens, ${costText(family)} at API prices.`, listed.length < below.length && `${below.length - listed.length} archived ${below.length - listed.length === 1 ? 'chat is' : 'chats are'} not in the list.`].filter(Boolean).join(' ')}</p>
    </Section>
  )
}
