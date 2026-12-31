import { readdir, readFile, stat } from 'node:fs/promises'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { join } from 'node:path'

/** One session in the sidebar of Claude Desktop. */
export type DesktopSession = { desktopId: string; title: string; cwd: string; startedAt: number; isListed: boolean; isPinned: boolean; at: number; needs: { action: string; detail: string } | null }
type Row = DesktopSession & { ids: string[]; oldIds: string[] }

const fileName = /^local_[0-9a-f-]{36}\.json$/

/** Claude Desktop keeps its copy of the `claude` program in its data folder, so the path of that program tells the folder. */
export const desktopFolderOf = (programPath: string): string => /^(.+)[\\/]claude-code[\\/]\d[^\\/]*[\\/]/.exec(programPath)?.[1] ?? ''

/** The data folders where Claude Desktop can be. They are not in the public docs. */
function dataFolders(): string[] {
  const known = process.env.ACC_DESKTOP_DATA
  return known && existsSync(known) ? [known] : usualFolders()
}

function usualFolders(): string[] {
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

/** The Store version of the Windows app keeps its files in its own package folder. The name can also have an ending. The folder in use has the newest list. */
export function windowsFolders(roaming = process.env.APPDATA ?? '', local = process.env.LOCALAPPDATA ?? ''): string[] {
  const isClaude = (name: string) => /^claude([-_ ]|$)/i.test(name)
  const store = namesIn(join(local, 'Packages')).filter(isClaude).map(name => join(local, 'Packages', name, 'LocalCache')).flatMap(cache => [join(cache, 'Roaming'), join(cache, 'Local')])
  const folders = [...store, roaming, local].flatMap(base => namesIn(base).filter(isClaude).map(name => join(base, name)))
  return folders.map(folder => ({ folder, time: listTime(folder) })).sort((a, b) => b.time - a.time).map(item => item.folder)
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
  private base: string | null = null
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

    const rows = [...this.rows.values()].flatMap(({ row }) => row ?? []).sort((a, b) => a.at - b.at)
    const found = new Map<string, DesktopSession>()
    for (const row of rows) for (const id of row.oldIds) found.set(id, { ...row, isListed: false, isPinned: false, needs: null })
    for (const row of rows) for (const id of row.ids) found.set(id, row)
    return found
  }

  /** The search looks into many folders, so its result is kept for one minute. */
  private findBase(): string | null {
    if (!this.base || Date.now() - this.foundAt > 60_000) Object.assign(this, { base: this.find(), foundAt: Date.now() })
    return this.base
  }

  /** The sessions of the account that Claude Desktop uses now. Each account has its own folder. */
  private async currentFolder(folder: string): Promise<string> {
    try {
      const { lastKnownAccountUuid, lastActiveOrgUuid } = JSON.parse(await readFile(join(folder, '..', 'config.json'), 'utf8'))
      const own = join(folder, String(lastKnownAccountUuid), String(lastActiveOrgUuid))
      return existsSync(own) ? own : folder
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

/** Claude Desktop writes a short note after each turn. A note of an older turn does not count. */
function needsOf(data: any): DesktopSession['needs'] {
  const note = data.postTurnSummary
  const isNew = note?.summarizes_uuid && note.summarizes_uuid === data.lastAssistantUuid
  if (!isNew || note.status_category !== 'blocked' || typeof note.needs_action !== 'string' || !note.needs_action.trim()) return null
  return { action: note.needs_action.trim(), detail: typeof note.status_detail === 'string' ? note.status_detail : '' }
}

function rowOf(data: any): Row | null {
  if (typeof data?.sessionId !== 'string' || typeof data.cliSessionId !== 'string') return null
  return {
    desktopId: data.sessionId, title: typeof data.title === 'string' ? data.title : '', cwd: typeof data.cwd === 'string' ? data.cwd : '', startedAt: Number(data.createdAt) || 0, isListed: data.isArchived !== true, isPinned: data.isStarred === true,
    at: Number(data.lastActivityAt) || 0, needs: needsOf(data), ids: [data.cliSessionId], oldIds: Array.isArray(data.priorCliSessionIds) ? data.priorCliSessionIds.filter((id: unknown) => typeof id === 'string' && id !== data.cliSessionId) : [],
  }
}
