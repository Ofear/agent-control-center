import { open, readdir, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { findUrls, inGroups, linkKey, readLink, readPullRequestUrl, shorten, type ChatFacts, type ChatLink, type ChatPullRequest } from '@acc/core'
import { costOf, plainModel, type Usage } from './prices'
import { blockTexts, pathsOf, typedText, type Line } from './transcripts'

type Answer = { at: number; model: string; written: number; fresh: number; reread: number; cost: number | null }
type Mention = { at: number; isFromUser: boolean; isOwn: boolean }
type FileFacts = { start: string; readUntil: number; answers: Map<string, Answer>; turns: Map<string, number>; lastMessage: { at: number; text: string }; urls: Map<string, Mention> }
export type ReadFacts = Omit<ChatFacts, 'prs'> & { prs: Pick<ChatPullRequest, 'url' | 'repo' | 'number' | 'isOwn'>[] }

const pieceSize = 4 * 1024 * 1024
const maxMessage = 6000
/** Some at the same time, so the program still answers the chats while it reads. */
const chatsAtOnce = 4
/** The first line has the id of the first message, so another file starts in another way. */
const startSize = 512
const newFile = (start: string): FileFacts => ({ start, readUntil: 0, answers: new Map(), turns: new Map(), lastMessage: { at: 0, text: '' }, urls: new Map() })
const timeOf = (line: Line) => (line.timestamp ? Date.parse(line.timestamp) : 0)

/** Counts what a chat used, and finds its links. A chat file only grows, so the next time only its new part is read. */
export class FactsReader {
  private readonly files = new Map<string, FileFacts>()
  private readonly running = new Map<string, Promise<void>>()

  /** `ids`: all files of the chat, the oldest first. `since`: a copy of another chat holds its old messages again. They are not counted. */
  async read(ids: string[], since = 0): Promise<ReadFacts> {
    return sumUp((await Promise.all(ids.map(id => this.filesOf(id)))).flat(), since)
  }

  /** The answers of many chats. A copy of a chat holds the old answers again, so each answer counts only for the first chat in the list. */
  async answersOf(ids: string[], since: number): Promise<{ id: string; at: number; cost: number | null }[]> {
    const files = new Map<string, FileFacts[]>()
    await inGroups(ids, chatsAtOnce, async id => { files.set(id, await this.filesOf(id)) })
    const seen = new Set<string>()
    return ids.flatMap(id => files.get(id)!.flatMap(file => [...file.answers].flatMap(([answerId, { at, cost }]) => {
      if (at < since || seen.has(answerId)) return []
      seen.add(answerId)
      return [{ id, at, cost }]
    })))
  }

  /** The file of a chat and the files of its helper agents, up to date. */
  private async filesOf(id: string): Promise<FileFacts[]> {
    const main = await pathsOf(id)
    const helpers = (await Promise.all(main.map(helperFiles))).flat()
    await Promise.all([...main.map(path => this.update(path, false)), ...helpers.map(path => this.update(path, true))])
    return [...main, ...helpers].map(path => this.files.get(path)!)
  }

  private update(path: string, isHelper: boolean): Promise<void> {
    const before = this.running.get(path)
    if (before) return before
    const job = this.readNewLines(path, isHelper).finally(() => this.running.delete(path))
    this.running.set(path, job)
    return job
  }

  private async readNewLines(path: string, isHelper: boolean) {
    const size = (await stat(path).catch(() => null))?.size ?? 0
    if (!size) return void this.files.set(path, newFile(''))
    const file = await open(path)
    try {
      const { buffer, bytesRead } = await file.read(Buffer.alloc(startSize), 0, startSize, 0)
      const start = buffer.toString('latin1', 0, bytesRead)
      const known = this.files.get(path)
      const facts = known && known.start && start.startsWith(known.start) && known.readUntil <= size ? known : newFile(start)
      this.files.set(path, facts)
      let open: Buffer[] = []
      for (let start = facts.readUntil; start < size;) {
        const { buffer, bytesRead } = await file.read(Buffer.alloc(Math.min(pieceSize, size - start)), 0, undefined, start)
        if (!bytesRead) break
        start += bytesRead
        let from = 0
        for (let end = buffer.indexOf(10); end >= 0 && end < bytesRead; end = buffer.indexOf(10, from)) {
          const line = Buffer.concat([...open, buffer.subarray(from, end)])
          open = []
          from = end + 1
          facts.readUntil += line.length + 1
          takeLine(facts, line, isHelper)
        }
        open.push(buffer.subarray(from, bytesRead))
      }
    } finally {
      await file.close()
    }
  }
}

/** Helper agents of a chat write their own files next to it. */
async function helperFiles(path: string): Promise<string[]> {
  const folder = join(dirname(path), path.split(/[\\/]/).at(-1)!.replace(/\.jsonl$/, ''), 'subagents')
  const names = await readdir(folder, { recursive: true }).catch(() => [])
  return names.filter(name => name.endsWith('.jsonl')).map(name => join(folder, name))
}

/** Most of a file is the output of tools, with pictures. Reading it as JSON is slow and not needed. */
const isWanted = (line: Buffer) => (line.includes('"type":"assistant"') || line.includes('"type":"user"') || line.includes('"type":"pr-link"') || line.includes('"queued_command"')) && !line.includes('"type":"tool_result"')

function takeLine(facts: FileFacts, raw: Buffer, isHelper: boolean) {
  if (!isWanted(raw)) return
  let line: Line & { prUrl?: string }
  try { line = JSON.parse(raw.toString()) } catch { return }
  const at = timeOf(line)
  if (line.type === 'pr-link' && line.prUrl) return addUrls(facts, [line.prUrl], { at, isFromUser: false, isOwn: true })
  if (line.type === 'assistant') {
    takeAnswer(facts, line, at)
    if (!isHelper && !line.isSidechain) addUrls(facts, findUrls(blockTexts(line.message)), { at, isFromUser: false, isOwn: false })
    return
  }
  const text = isHelper || line.isSidechain ? '' : typedText(line)
  if (!text) return
  facts.turns.set(line.attachment?.source_uuid ?? line.uuid ?? String(at), at)
  if (at >= facts.lastMessage.at) facts.lastMessage = { at, text: shorten(text, maxMessage) }
  addUrls(facts, findUrls(text), { at, isFromUser: true, isOwn: false })
}

/** One answer has a line for each of its parts, and each line repeats the same numbers. */
function takeAnswer(facts: FileFacts, line: Line, at: number) {
  const { id, model, usage } = (line.message ?? {}) as { id?: string; model?: string; usage?: Usage }
  if (!id || !model || !usage || model === '<synthetic>') return
  const reread = usage.cache_read_input_tokens ?? 0
  const fresh = (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0)
  facts.answers.set(id, { at, model: plainModel(model), written: usage.output_tokens ?? 0, fresh, reread, cost: costOf(model, usage) })
}

function addUrls(facts: FileFacts, urls: string[], mention: Mention) {
  for (const url of urls) {
    const old = facts.urls.get(url)
    facts.urls.set(url, { at: Math.max(old?.at ?? 0, mention.at), isFromUser: mention.isFromUser || (old?.isFromUser ?? false), isOwn: mention.isOwn || (old?.isOwn ?? false) })
  }
}

function sumUp(files: FileFacts[], since: number): ReadFacts {
  const answers = [...new Map(files.flatMap(file => [...file.answers])).values()].filter(answer => answer.at >= since)
  const turns = [...new Map(files.flatMap(file => [...file.turns])).values()].filter(at => at >= since)
  const urls = files.flatMap(file => [...file.urls]).filter(([, mention]) => mention.at >= since)
  const sum = (pick: (answer: Answer) => number) => answers.reduce((total, answer) => total + pick(answer), 0)
  const tokens = { written: sum(answer => answer.written), fresh: sum(answer => answer.fresh), reread: sum(answer => answer.reread) }
  const lastMessage = files.map(file => file.lastMessage).filter(({ at }) => at >= since).reduce((last, next) => (next.at > last.at ? next : last), { at: 0, text: '' }).text
  const byTokens = new Map<string, number>()
  for (const { model, written } of answers) byTokens.set(model, (byTokens.get(model) ?? 0) + written)
  return {
    startedAt: [...turns, ...answers.map(answer => answer.at)].reduce((first, at) => (first && first < at ? first : at), 0), turns: turns.length, lastMessage, tokens: { ...tokens, total: tokens.written + tokens.fresh + tokens.reread },
    models: [...byTokens].sort((a, b) => b[1] - a[1]).map(([model]) => model), cost: sum(answer => answer.cost ?? 0), isCostPartial: answers.some(answer => answer.cost === null),
    prs: pullRequestsOf(urls), links: linksOf(urls),
  }
}

const newestFirst = (a: [string, Mention], b: [string, Mention]) => b[1].at - a[1].at

/** Pull requests that the chat made come first, then the ones that it only talks about. */
function pullRequestsOf(urls: [string, Mention][]): ReadFacts['prs'] {
  const found = new Map<string, ReadFacts['prs'][number]>()
  for (const [address, { isOwn }] of [...urls].sort(newestFirst)) {
    const pr = readPullRequestUrl(address)
    if (pr) found.set(pr.url, { ...pr, isOwn: isOwn || (found.get(pr.url)?.isOwn ?? false) })
  }
  return [...found.values()].sort((a, b) => Number(b.isOwn) - Number(a.isOwn))
}

/** Links that the user gave come first. They tell what the work is about. */
function linksOf(urls: [string, Mention][]): ChatLink[] {
  const found = new Map<string, ChatLink>()
  for (const [address] of [...urls].sort((a, b) => Number(b[1].isFromUser) - Number(a[1].isFromUser) || newestFirst(a, b))) {
    const link = readLink(address)
    if (link && !found.has(linkKey(link))) found.set(linkKey(link), link)
  }
  return [...found.values()]
}
