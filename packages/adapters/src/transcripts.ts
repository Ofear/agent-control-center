import { existsSync } from 'node:fs'
import { open, readdir, stat, type FileHandle } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { inGroups, isSettingCommand, ownWords } from '@acc/core'

/** Reads the chat files that Claude Code keeps in ~/.claude/projects. It never writes there. */

export type Line = {
  type: string; uuid?: string; parentUuid?: string | null; logicalParentUuid?: string; isSidechain?: boolean; isMeta?: boolean; timestamp?: string; message?: unknown
  cwd?: string; gitBranch?: string; customTitle?: string; aiTitle?: string; lastPrompt?: string; relocatedCwd?: string; isCompactSummary?: boolean; sourceToolAssistantUUID?: string
  entrypoint?: string
  origin?: { kind?: string }
  attachment?: { type?: string; prompt?: unknown; source_uuid?: string; origin?: { kind?: string } }
}
export type Message = { type: string; uuid: string; timestamp?: string; message: unknown }
/** `before`: the older file of the same chat, when this one starts with a summary of it. */
export type SavedChat = { id: string; before: string; title: string; firstPrompt: string; cwd: string; branch: string; startedAt: number; updatedAt: number; changedAt: number; isScript: boolean }

const chatFile = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/
const edgeSize = 128 * 1024
const pieceSize = 4 * 1024 * 1024
const filesAtOnce = 16
/** A first message with pictures can be big. */
const maxStartSize = 24 * 1024 * 1024

const projectsFolder = () => join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects')

function parseLines(text: string): Line[] {
  return text.split('\n').flatMap(line => {
    try { return line ? [JSON.parse(line) as Line] : [] } catch { return [] }
  })
}

async function readPart(file: FileHandle, start: number, size: number): Promise<Buffer> {
  const buffer = Buffer.alloc(size)
  const { bytesRead } = await file.read(buffer, 0, size, start)
  return buffer.subarray(0, bytesRead)
}

type ChatFile = { id: string; path: string }
/** The files of the last list. With thousands of chats, looking into all folders again for each chat is slow. */
let lastFiles: ChatFile[] = []

async function chatFiles(): Promise<ChatFile[]> {
  const base = projectsFolder()
  const folders = await readdir(base, { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error })
  const lists = await Promise.all(folders.filter(folder => folder.isDirectory()).map(async folder => {
    const names = await readdir(join(base, folder.name)).catch(() => [])
    return names.flatMap(name => { const id = chatFile.exec(name)?.[1]; return id ? [{ id, path: join(base, folder.name, name) }] : [] })
  }))
  lastFiles = lists.flat()
  return lastFiles
}

/** The files of one chat. It can have two, for example after it moved to another folder. */
export async function pathsOf(id: string): Promise<string[]> {
  const isListed = lastFiles.some(file => file.id === id && existsSync(file.path))
  return (isListed ? lastFiles : await chatFiles()).filter(file => file.id === id && existsSync(file.path)).map(file => file.path)
}

export const blockTexts = (message: unknown): string => {
  const content = (message as { content?: unknown } | undefined)?.content
  if (typeof content === 'string') return content
  return Array.isArray(content) ? content.filter(block => block.type === 'text').map(block => block.text).join('\n') : ''
}
/** Notes that Claude Code writes as user messages start with a tag, for example <local-command-caveat>. */
const isNote = (text: string) => /^\s*(<[a-z][\w-]*>|<(cross-session|teammate)-message\s|\[Request interrupted)/.test(text)
const partOf = (text: string, name: string) => new RegExp(`<command-${name}>([\\s\\S]*?)</command-${name}>`).exec(text)?.[1]?.trim() ?? ''
/** A command such as "/review the login page" is saved in parts. */
const commandText = (text: string) => `${partOf(text, 'name')} ${partOf(text, 'args')}`.trim()
const fromOthers = ['task-notification', 'peer', 'coordinator', 'observer', 'observer-activity', 'channel']

/** The words that the user typed in this line. Empty for notes of Claude Code and for messages of other chats. */
export function typedText(line: Line): string {
  const isQueued = line.attachment?.type === 'queued_command'
  if ((line.type !== 'user' && !isQueued) || line.isMeta || line.isCompactSummary || line.isSidechain || fromOthers.includes((line.attachment ?? line).origin?.kind ?? '')) return ''
  const text = isQueued ? blockTexts({ content: line.attachment!.prompt }) : blockTexts(line.message)
  const own = commandText(text) || ownWords(text)
  return isNote(own) || isSettingCommand(own) ? '' : own
}

/** Claude also writes its own notes into old chats, for example when it opens them again. So the time of the file is not the time of the chat. */
function lastMessageAt(lines: Line[]): number | null {
  const last = lines.findLast(line => isMessage(line) && line.timestamp)
  return last ? Date.parse(last.timestamp!) : null
}

/** The start and the end of a file hold all that the list needs, so big files stay fast. */
async function readChat(id: string, path: string, size: number, changedAt: number): Promise<SavedChat | null> {
  const file = await open(path)
  try {
    const head = parseLines((await readPart(file, 0, Math.min(size, edgeSize))).toString())
    const tail = size > edgeSize ? parseLines((await readPart(file, Math.max(edgeSize, size - edgeSize), edgeSize)).toString()) : []
    const lines = [...head, ...tail]
    const first = lines.find(line => line.timestamp)
    if (!first || head.find(line => line.uuid)?.isSidechain || !lines.some(line => line.type === 'user')) return null
    const { firstPrompt, before } = await readStart(file, id, path, size)
    const title = lines.findLast(line => line.customTitle)?.customTitle ?? lines.findLast(line => line.aiTitle)?.aiTitle ?? lines.findLast(line => line.lastPrompt)?.lastPrompt ?? firstPrompt
    return {
      id, title, firstPrompt, before, updatedAt: lastMessageAt(size > edgeSize ? tail : head) ?? changedAt, changedAt, isScript: lines.findLast(line => line.entrypoint)?.entrypoint?.startsWith('sdk') ?? false,
      cwd: lines.findLast(line => line.relocatedCwd)?.relocatedCwd ?? lines.find(line => line.cwd)?.cwd ?? '', branch: lines.findLast(line => line.gitBranch)?.gitBranch ?? '', startedAt: Date.parse(first.timestamp!),
    }
  } finally {
    await file.close()
  }
}

const starts = new Map<string, { firstPrompt: string; before: string }>()

/** The first words of the user. The start of a file never changes, so it is read one time. */
async function readStart(file: FileHandle, id: string, path: string, size: number): Promise<{ firstPrompt: string; before: string }> {
  const saved = starts.get(path)
  if (saved) return saved
  for (let part = edgeSize; ; part = Math.min(part * 8, maxStartSize)) {
    const lines = parseLines((await readPart(file, 0, Math.min(size, part))).toString())
    const summary = lines.find(line => line.isCompactSummary)
    const typed = lines.find(line => typedText(line))
    const isAfterSummary = summary && (!typed || lines.indexOf(summary) < lines.indexOf(typed))
    if (!typed && !isAfterSummary && part < size && part < maxStartSize) continue
    // The summary ends with the path of the file that it is about.
    const older = isAfterSummary ? [...blockTexts(summary.message).matchAll(/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl/g)].at(-1)?.[1] : undefined
    const start = { firstPrompt: isAfterSummary || !typed ? '' : typedText(typed), before: older && older !== id ? older : '' }
    if (start.firstPrompt || start.before || part === maxStartSize) starts.set(path, start)
    return start
  }
}

const known = new Map<string, { key: string; chat: SavedChat | null }>()

/** All saved chats. A file that did not change is not read again. */
export async function listChats(): Promise<SavedChat[]> {
  const chats: SavedChat[] = []
  await inGroups(await chatFiles(), filesAtOnce, async ({ id, path }) => {
    const info = await stat(path).catch(() => null)
    if (!info) return
    const key = `${info.size}:${info.mtimeMs}`
    let entry = known.get(path)
    if (entry?.key !== key) {
      // A file that another program holds now is read again the next time.
      const chat = await readChat(id, path, info.size, Math.floor(info.mtimeMs)).catch(() => undefined)
      if (chat === undefined) return
      entry = { key, chat }
      known.set(path, entry)
    }
    if (entry.chat) chats.push(entry.chat)
  })
  return newestOfEach(chats)
}

function newestOfEach(chats: SavedChat[]): SavedChat[] {
  const newest = new Map<string, SavedChat>()
  // A chat can have two files, for example after it moved to another folder. With the same last message, the file that changed last counts.
  for (const chat of [...chats].sort((a, b) => a.updatedAt - b.updatedAt || a.changedAt - b.changedAt)) newest.set(chat.id, chat)
  return [...newest.values()].sort((a, b) => b.updatedAt - a.updatedAt)
}

/** The newest messages of a chat, oldest first. The file is read from its end, because it can be very big. */
export async function readMessages(id: string, limit: number): Promise<Message[]> {
  const paths = await pathsOf(id)
  const sizes = await Promise.all(paths.map(async path => ({ path, info: await stat(path) })))
  const newest = sizes.sort((a, b) => b.info.mtimeMs - a.info.mtimeMs)[0]
  if (!newest) return []
  const file = await open(newest.path)
  try {
    let lines: Line[] = []
    let rest = Buffer.alloc(0)
    for (let start = newest.info.size; start > 0;) {
      const size = Math.min(pieceSize, start)
      start -= size
      const piece = Buffer.concat([await readPart(file, start, size), rest])
      const cut = start === 0 ? 0 : piece.indexOf(10) + 1
      if (cut === 0 && start > 0) { rest = piece; continue }
      rest = piece.subarray(0, cut)
      lines = [...parseLines(piece.subarray(cut).toString()), ...lines]
      const found = currentMessages(lines)
      if (found.messages.length >= limit || found.isWhole) return found.messages.slice(-limit)
    }
    return currentMessages(lines).messages.slice(-limit)
  } finally {
    await file.close()
  }
}

/** A message that the user typed while Claude worked is saved as an attachment. */
function asMessage({ type, uuid, timestamp, message, attachment }: Line): Message {
  if (type !== 'attachment') return { type, uuid: uuid!, timestamp, message }
  return { type: 'user', uuid: attachment!.source_uuid ?? uuid!, timestamp, message: { role: 'user', content: attachment!.prompt } }
}

const isMessage = (line: Line) => line.type === 'user' || line.type === 'assistant'
const isShown = (line: Line) => (isMessage(line) && !line.isMeta && !line.isCompactSummary) || line.attachment?.type === 'queued_command'
const answerId = (line: Line) => (line.type === 'assistant' ? (line.message as { id?: string } | undefined)?.id : undefined)

/** A chat is a tree: after a rewind, the old branch stays in the file. This keeps only the branch that ends at the newest message. */
export function currentMessages(lines: Line[]): { messages: Message[]; isWhole: boolean } {
  const byId = new Map(lines.filter(line => line.uuid && !line.isSidechain).map(line => [line.uuid!, line]))
  const branch = new Set<string>()
  let isWhole = false
  let at = [...byId.values()].findLast(isMessage)
  while (at && !branch.has(at.uuid!)) {
    branch.add(at.uuid!)
    const parent = at.parentUuid ?? at.logicalParentUuid // The second one goes on before the place where Claude made the chat shorter.
    if (!parent) isWhole = true
    at = parent ? byId.get(parent) : undefined
  }
  // Tools that run at the same time make side branches. They belong to the same answer.
  const answers = new Set([...branch].map(uuid => answerId(byId.get(uuid)!)).filter(Boolean))
  for (const line of byId.values()) if (answers.has(answerId(line))) branch.add(line.uuid!)
  for (const line of byId.values()) if (line.sourceToolAssistantUUID && branch.has(line.sourceToolAssistantUUID)) branch.add(line.uuid!)
  return { messages: [...byId.values()].filter(line => branch.has(line.uuid!) && isShown(line)).map(asMessage), isWhole }
}
