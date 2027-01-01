import { execFile } from 'node:child_process'
import { readdir, readFile, readlink, stat } from 'node:fs/promises'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { readPullRequestUrl, type ChatPullRequest } from '@acc/core'

/** One session in the sidebar of Claude Desktop. */
export type DesktopSession = { desktopId: string; title: string; cwd: string; startedAt: number; isListed: boolean; isPinned: boolean; at: number; needs: { action: string; detail: string } | null; taskRun?: 'newest' | 'older'; oldIds: string[]; /** The id that Claude Code uses for it now. */ nativeId: string; parentId: string | null; isCurrent: boolean; isCopy: boolean; prs: ChatPullRequest[] }
type Row = DesktopSession & { parentDesktopId: string; ids: string[]; taskId: string; isTaskRun: boolean }

const fileName = /^local_[0-9a-f-]{36}\.json$/

/** Claude Desktop keeps its copy of the `claude` program in its data folder, so the path of a running program tells the folder. */
export const desktopFolderOf = (programPath: string): string => /^(.+)[\\/]claude-code[\\/]\d[^\\/]*[\\/]/.exec(programPath)?.[1] ?? ''

/** While Claude Desktop has no chat open, it keeps an empty one ready in this folder. It is not a chat of the user. */
export const isSpareFolder = (cwd: string) => /[\\/]claude-code-spare([\\/]|$)/.test(cwd)

/** The paths of running programs. Null when the system gave no answer. */
export async function programPathsOf(pids: number[]): Promise<string[] | null> {
  if (!pids.length) return []
  try {
    if (platform() === 'linux') return await Promise.all(pids.map(pid => readlink(`/proc/${pid}/exe`).catch(() => '')))
    const [command, args] = platform() === 'win32' ? ['powershell', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pids.join(',')} -ErrorAction SilentlyContinue).Path`]] : ['ps', ['-o', 'comm=', '-p', pids.join(',')]]
    const { stdout } = await promisify(execFile)(command as string, args as string[], { timeout: 15_000, windowsHide: true })
    return stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  } catch { return null }
}

/** The data folders where Claude Desktop can be. They are not in the public docs. */
function dataFolders(): string[] {
  if (platform() === 'win32') return windowsFolders()
  return platform() === 'darwin' ? [join(homedir(), 'Library/Application Support/Claude')] : [join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'Claude')]
}

/** Claude Desktop keeps one small file per session here. */
export function findDesktopFolder(): string | null {
  return process.env.ACC_DESKTOP ?? dataFolders().map(folder => join(folder, 'claude-code-sessions')).find(existsSync) ?? null
}

/** Claude Desktop has its own copy of the `claude` program, in a folder for each version. The newest one is used. */
export function findDesktopEngine(name: string): string | null {
  const newestFirst = (a: string, b: string) => b.localeCompare(a, 'en', { numeric: true })
  for (const folder of dataFolders().map(base => join(base, 'claude-code')).filter(existsSync)) {
    for (const version of readdirSync(folder).filter(entry => /^\d/.test(entry)).sort(newestFirst)) {
      const inside = readdirSync(join(folder, version), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name)
      const found = ['', ...inside].map(part => join(folder, version, part, name)).find(existsSync)
      if (found) return found
    }
  }
  return null
}

/** On Windows the folder has different names, and the Store version keeps it inside its own package. So this looks for the content, not for a name. The folder in use has the newest list. */
export function windowsFolders(roaming = process.env.APPDATA ?? join(homedir(), 'AppData/Roaming'), local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData/Local')): string[] {
  const store = namesIn(join(local, 'Packages')).map(name => join(local, 'Packages', name, 'LocalCache')).flatMap(cache => [join(cache, 'Roaming'), join(cache, 'Local')])
  const folders = [...store, roaming, local].flatMap(base => namesIn(base).map(name => join(base, name)))
  const isDesktop = (folder: string) => existsSync(join(folder, 'claude-code-sessions')) || existsSync(join(folder, 'claude-code'))
  return folders.filter(isDesktop).map(folder => ({ folder, time: listTime(folder) })).sort((a, b) => b.time - a.time).map(item => item.folder)
}

/** A folder that cannot be read counts as empty. It must not stop the search in the others. */
function namesIn(folder: string): string[] {
  try { return readdirSync(folder) } catch { return [] }
}
function changedAt(path: string): number {
  try { return statSync(path).mtimeMs } catch { return 0 }
}

/** The time of the last change in the chat list. It has a folder for each account, and in it one for each team. Folders without a list come last. */
function listTime(folder: string): number {
  const list = join(folder, 'claude-code-sessions')
  const accounts = namesIn(list).map(name => join(list, name))
  const teams = accounts.flatMap(account => namesIn(account).map(name => join(account, name)))
  return Math.max(...[list, ...accounts, ...teams].map(changedAt))
}

/** Reads the names and the archive state of Desktop sessions. It never writes there. */
export class DesktopList {
  /** The folder with the chat list. Null when it was not found. */
  base: string | null = null
  private readonly learned = new Set<string>()
  private foundAt = 0
  private readonly rows = new Map<string, { changedAt: number; row: Row | null }>()

  constructor(private readonly find = findDesktopFolder) {}

  /** The Desktop sessions by the id that Claude Code uses. Empty when Claude Desktop is not on this computer. */
  async read(): Promise<Map<string, DesktopSession>> {
    const base = this.findBase()
    const folder = base && (await this.currentFolder(base))
    const names = folder ? await readdir(folder, { recursive: true }).catch(() => []) : []
    const files = names.filter(name => fileName.test(name.split(/[\\/]/).at(-1)!)).map(name => join(folder!, name))
    await Promise.all(files.map(file => this.readRow(file)))
    for (const file of this.rows.keys()) if (!files.includes(file)) this.rows.delete(file)

    const rows = withoutOldRuns([...this.rows.values()].flatMap(({ row }) => row ?? []).sort((a, b) => a.at - b.at))
    const nativeIds = new Map(rows.map(row => [row.desktopId, row.nativeId]))
    for (const row of rows) row.parentId = nativeIds.get(row.parentDesktopId) ?? null
    const found = new Map<string, DesktopSession>()
    for (const row of rows) for (const id of row.oldIds) found.set(id, { ...row, isCurrent: false, isListed: false, isPinned: false, needs: null })
    for (const row of rows) for (const id of row.ids) found.set(id, row)
    return found
  }

  /** The folder of a running Claude Desktop is the right one, also when another folder has a list too. With two of them, the one with the newest list counts. */
  learn(dataFolder: string) {
    if (!dataFolder || process.env.ACC_DESKTOP || this.learned.has(dataFolder) || !existsSync(join(dataFolder, 'claude-code-sessions'))) return
    this.learned.add(dataFolder)
    this.foundAt = 0
  }

  /** The search looks into many folders, so its result is kept for one minute. */
  private findBase(): string | null {
    if (Date.now() - this.foundAt > 60_000) {
      const newest = [...this.learned].sort((a, b) => listTime(b) - listTime(a))[0]
      this.base = newest ? join(newest, 'claude-code-sessions') : this.find()
      this.foundAt = Date.now()
    }
    return this.base
  }

  /** The sessions of the account that Claude Desktop uses now. Each account has its own folder. */
  private async currentFolder(folder: string): Promise<string> {
    try {
      const { lastKnownAccountUuid, lastActiveOrgUuid } = JSON.parse(await readFile(join(folder, '..', 'config.json'), 'utf8'))
      const own = join(folder, String(lastKnownAccountUuid), String(lastActiveOrgUuid))
      const hasChats = (await readdir(own).catch(() => [])).some(name => fileName.test(name))
      return hasChats ? own : folder
    } catch { return folder }
  }

  /** Reads a file again only after a change. A file that is being written keeps its last good state. */
  private async readRow(file: string) {
    try {
      const changedAt = (await stat(file)).mtimeMs
      if (this.rows.get(file)?.changedAt === changedAt) return
      this.rows.set(file, { changedAt, row: rowOf(JSON.parse(await readFile(file, 'utf8'))) })
    } catch { /* The next round reads it again. */ }
  }
}

/** The sidebar of Claude Desktop does not list the runs of a scheduled task. Here the newest run of each task is listed while it waits for the user. */
function withoutOldRuns(rows: Row[]): Row[] {
  const newest = new Map<string, Row>()
  for (const row of [...rows].sort((a, b) => a.startedAt - b.startedAt || a.desktopId.localeCompare(b.desktopId))) if (row.taskId) newest.set(row.taskId, row)
  return rows.map(row => {
    if (!row.isTaskRun || !row.isListed) return row
    const isNewest = newest.get(row.taskId) === row
    return { ...row, isListed: isNewest && row.needs !== null, taskRun: isNewest ? 'newest' : 'older' }
  })
}

/** A task started this chat by its plan. When the user wrote in it too, or when the task is deleted, it is a normal chat. */
const isRunOfTask = (data: any): boolean => typeof data.scheduledTaskId === 'string' && data.personWroteAfterStart !== true && !(data.scheduledTaskDeleted === true && data.isArchived !== true)

/** Claude Desktop writes a short note after each turn. A note of an older turn does not count. */
function needsOf(data: any): DesktopSession['needs'] {
  const note = data.postTurnSummary
  const isNew = note?.summarizes_uuid && note.summarizes_uuid === data.lastAssistantUuid
  if (!isNew || note.status_category !== 'blocked' || typeof note.needs_action !== 'string' || !note.needs_action.trim()) return null
  return { action: note.needs_action.trim(), detail: typeof note.status_detail === 'string' ? note.status_detail : '' }
}

/** Claude Desktop knows the pull requests of a chat, and their last state. */
function pullRequestsOf(data: any): ChatPullRequest[] {
  const list: any[] = Array.isArray(data.prs) ? data.prs : []
  return list.flatMap(item => {
    const pr = typeof item?.url === 'string' ? readPullRequestUrl(item.url) : null
    const state = { OPEN: 'open', MERGED: 'merged', CLOSED: 'closed' }[String(item?.state)] as ChatPullRequest['state'] | undefined
    return pr ? [{ ...pr, title: '', state: state ?? 'unknown', note: '', isOwn: true }] : []
  })
}

/** The same rule as in the sidebar: a chat stands below the chat that started it, until the user moves it to the top level. */
const parentOf = (data: any): string => (data.spawnedFrom?.sideSession === true && data.lineageDetached !== true && typeof data.spawnedFrom.sessionId === 'string' ? data.spawnedFrom.sessionId : '')

function rowOf(data: any): Row | null {
  if (typeof data?.sessionId !== 'string' || typeof data.cliSessionId !== 'string') return null
  return {
    desktopId: data.sessionId, title: typeof data.title === 'string' ? data.title : '', cwd: typeof data.cwd === 'string' ? data.cwd : '', startedAt: Number(data.createdAt) || 0, isListed: data.isArchived !== true, isPinned: data.isStarred === true,
    at: Number(data.lastActivityAt) || 0, needs: needsOf(data), nativeId: data.cliSessionId, parentId: null, parentDesktopId: parentOf(data), isCurrent: true, isCopy: typeof data.forkedFromSessionId === 'string', prs: pullRequestsOf(data), ids: [data.cliSessionId], taskId: typeof data.scheduledTaskId === 'string' ? data.scheduledTaskId : '', isTaskRun: isRunOfTask(data), oldIds: Array.isArray(data.priorCliSessionIds) ? data.priorCliSessionIds.filter((id: unknown) => typeof id === 'string' && id !== data.cliSessionId) : [],
  }
}
