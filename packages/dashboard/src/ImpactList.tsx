import { useMemo } from 'react'
import type { ComponentKind, ProjectComponent } from '@acc/core'
import type { ProjectMap, SessionView } from '@acc/service/src/engine'
import { changedParts, filesOf, type ChangedPart, type ChatWork } from './changed-parts'
import { componentKinds, nameOf } from './labels'
import { Mark } from './ui'

const maxChats = 3
const maxNames = 3
const count = (number: number, one: string, many: string) => `${number} ${number === 1 ? one : many}`
const shortList = (names: string[]) => [...names.slice(0, maxNames), names.length > maxNames ? `${names.length - maxNames} more` : ''].filter(Boolean).join(', ')

type Props = { map: ProjectMap; sessions: SessionView[]; part: string | null; onPart: (id: string) => void; onSelect: (id: string) => void }

/** Answers one question for a project of any size: which parts change now, and which chat does it? */
export function ImpactList({ map, sessions, part, onPart, onSelect }: Props) {
  const parts = useMemo(() => changedParts(map, sessions), [map, sessions])
  const known = parts.filter(item => item.component)
  const quiet = map.components.filter(component => !parts.some(item => item.id === component.id))
  const crowded = known.filter(item => item.chats.length > 1).length
  return (
    <div className="impact-list">
      <header className="headline"><div>
        <h2>{known.length ? `${count(known.length, 'part changes', 'parts change')} now` : 'No part changes now'}</h2>
        <p>{[crowded && `${count(crowded, 'part has', 'parts have')} more than one chat`, `${quiet.length} of ${count(map.components.length, 'part', 'parts')} without a change`].filter(Boolean).join(' · ')}</p>
      </div></header>
      {parts.length > 0 && <ul className="part-cards">{parts.map(item => <li key={item.id}><PartCard part={item} isOn={part === item.id} onPart={onPart} onSelect={onSelect} /></li>)}</ul>}
      {quiet.length > 0 && <QuietParts components={quiet} isOpen={parts.length === 0 && quiet.length <= 12} onPart={onPart} />}
    </div>
  )
}

function PartCard({ part, isOn, onPart, onSelect }: { part: ChangedPart; isOn: boolean; onPart: (id: string) => void; onSelect: (id: string) => void }) {
  const { component, chats, sameFiles, usedBy, isOut } = part
  const files = filesOf(part)
  const kind = component && component.kind !== 'other' && componentKinds[component.kind] !== component.label ? componentKinds[component.kind] : ''
  return (
    <article className={`part-card ${isOut ? 'out' : ''} ${isOn ? 'on' : ''}`} aria-label={component?.label ?? 'Other files'}>
      <div className="part-card-top">
        {component ? <button className="part-name" onClick={() => onPart(component.id)}>{component.label}</button> : <b className="part-name">Other files</b>}
        {isOut && <Mark tone="danger" label="Outside the scope" />}
        {sameFiles.length > 0 && <Mark tone="wait" label="Same file in 2 chats" />}
      </div>
      <p className="hint">{[kind, component?.sensitive && 'sensitive', count(files.length, 'file', 'files'), !component && 'in no part of the map'].filter(Boolean).join(' · ')}</p>
      <ul className="part-chats">{chats.slice(0, maxChats).map(chat => <ChatLine key={chat.session.id} chat={chat} onSelect={onSelect} />)}</ul>
      {chats.length > maxChats && component && <button className="link" onClick={() => onPart(component.id)}>{chats.length - maxChats} more {chats.length - maxChats === 1 ? 'chat' : 'chats'}</button>}
      {sameFiles.length > 0 && <p className="hint">Same file: <code>{shortList(sameFiles)}</code></p>}
      {!component && <p className="hint"><code>{shortList(files)}</code></p>}
      {usedBy.length > 0 && <p className="hint">May affect: {shortList(usedBy)}</p>}
    </article>
  )
}

function ChatLine({ chat: { session, changed, planned }, onSelect }: { chat: ChatWork; onSelect: (id: string) => void }) {
  return (
    <li>
      <button className="link" dir="auto" onClick={() => onSelect(session.id)}>{nameOf(session)}</button>
      <span className="hint">{[changed.length && `${changed.length} changed`, planned.length && `${planned.length} planned`].filter(Boolean).join(', ')}</span>
    </li>
  )
}

/** Big projects have many parts where nothing happens. They stay closed, so they do not hide the others. */
function QuietParts({ components, isOpen, onPart }: { components: ProjectComponent[]; isOpen: boolean; onPart: (id: string) => void }) {
  const kinds = (Object.keys(componentKinds) as ComponentKind[]).filter(kind => components.some(component => component.kind === kind))
  return (
    <details className="quiet-parts" open={isOpen}>
      <summary>{count(components.length, 'part', 'parts')} without a change</summary>
      <dl>{kinds.map(kind => <div key={kind}><dt>{componentKinds[kind]}</dt><dd>{components.filter(component => component.kind === kind).map(component => <button key={component.id} className="chip" onClick={() => onPart(component.id)}>{component.label}</button>)}</dd></div>)}</dl>
    </details>
  )
}
