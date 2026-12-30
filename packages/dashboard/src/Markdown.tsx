import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

// One star alone stays as it is, because it is often part of a path or a command.
const inlinePattern = /(`+)(.+?)\1|(?<![\w*/.\\])\*\*(?=\S)(.+?)(?<=\S)\*\*(?![\w*/])|\[([^\]\n]+)\]\(([^)\s]+)\)/g

/** Text becomes React elements, never HTML, so a text from an agent cannot add code to the page. */
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(inlinePattern)) {
    const [all, , code, bold, label, link] = match
    out.push(text.slice(last, match.index))
    const key = match.index
    if (code) out.push(<code key={key}>{code}</code>)
    else if (bold) out.push(<b key={key}>{inline(bold)}</b>)
    else out.push(/^https:\/\//.test(link!) ? <a key={key} href={link} title={link} target="_blank" rel="noreferrer">{label}</a> : <span key={key} title={link}>{label}</span>)
    last = match.index + all.length
  }
  out.push(text.slice(last))
  return out
}

const listItem = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/
const cellsOf = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim())
type Kind = 'heading' | 'table' | 'quote' | 'list' | 'text' | 'empty'
const kindOf = (line: string): Kind => !line.trim() ? 'empty' : /^#{1,6}\s/.test(line) ? 'heading' : /^\s*\|/.test(line) ? 'table' : line.startsWith('>') ? 'quote' : listItem.test(line) ? 'list' : 'text'

/** Keeps the numbers of a list as they were written, because the user can answer with a number. */
function List({ lines }: { lines: string[] }) {
  const items: { depth: number; mark: string; text: string }[] = []
  for (const line of lines) {
    const [, space, mark, text] = listItem.exec(line) ?? []
    if (mark) items.push({ depth: Math.min(6, Math.floor(space!.length / 2)), mark: /\d/.test(mark) ? mark : '•', text: text! })
    else items.at(-1)!.text += ` ${line.trim()}`
  }
  return <ul>{items.map((item, index) => <li key={index} style={item.depth ? { marginLeft: `${item.depth * 1.3}em` } : undefined}><span>{item.mark}</span><div>{inline(item.text)}</div></li>)}</ul>
}

function Table({ lines }: { lines: string[] }) {
  const rows = lines.filter(line => !/^[|\s:-]+$/.test(line)).map(cellsOf)
  return <div className="md-table"><table><tbody>{rows.map((row, index) => <tr key={index}>{row.map((cell, place) => (index ? <td key={place}>{inline(cell)}</td> : <th key={place}>{inline(cell)}</th>))}</tr>)}</tbody></table></div>
}

/** Puts lines of the same kind together. A text line after a list item belongs to that item when it is indented. */
function groupsOf(text: string): { kind: Kind; lines: string[] }[] {
  const groups: { kind: Kind; lines: string[] }[] = []
  for (const line of text.split('\n')) {
    const last = groups.at(-1)
    const kind = last?.kind === 'list' && kindOf(line) === 'text' && /^\s/.test(line) ? 'list' : kindOf(line)
    if (last?.kind === kind && kind !== 'heading') last.lines.push(line)
    else groups.push({ kind, lines: [line] })
  }
  return groups.filter(group => group.kind !== 'empty')
}

function Block({ kind, lines }: { kind: Kind; lines: string[] }) {
  if (kind === 'heading') return <h4>{inline(lines[0]!.replace(/^#+\s*/, ''))}</h4>
  if (kind === 'list') return <List lines={lines} />
  if (kind === 'table' && lines.length > 1) return <Table lines={lines} />
  if (kind === 'quote') return <blockquote>{inline(lines.map(line => line.replace(/^>\s?/, '')).join('\n'))}</blockquote>
  return <p>{inline(lines.join('\n'))}</p>
}

export function Markdown({ text }: { text: string }) {
  const parts = text.split(/^```.*$/m)
  return <div className="md" dir="auto">{parts.flatMap((part, index) => index % 2
    ? [<pre key={index}>{part.replace(/^\n|\n$/g, '')}</pre>]
    : groupsOf(part).map((group, place) => <Block key={`${index}-${place}`} {...group} />))}</div>
}

/** Shows the first lines, and the rest after a click. */
export function LongText({ text, lines = 9 }: { text: string; lines?: number }) {
  const [isOpen, setOpen] = useState(false)
  const [isLong, setLong] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (isOpen) return
    const measure = () => setLong(box.current !== null && box.current.scrollHeight > box.current.clientHeight + 4)
    const watcher = new ResizeObserver(measure)
    watcher.observe(box.current!)
    measure()
    return () => watcher.disconnect()
  }, [text, isOpen])
  return (
    <div className="long">
      <div ref={box} className={isOpen ? '' : isLong ? 'cut faded-end' : 'cut'} style={isOpen ? undefined : { maxHeight: `${lines * 1.5}em` }}><Markdown text={text} /></div>
      {isLong && <button className="link" onClick={() => setOpen(!isOpen)}>{isOpen ? 'Show less' : 'Show all'}</button>}
    </div>
  )
}
