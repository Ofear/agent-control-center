import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { promisify } from 'node:util'
import { baseName, isInside, toPosix, type PullRequest } from '@acc/core'

const run = promisify(execFile)
async function git(cwd: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await run('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-C', cwd, ...args], { timeout: 15_000, maxBuffer: 30_000_000, windowsHide: true })
    return stdout
  } catch {
    return null
  }
}

export type Place = { root: string; project: string; isGit: boolean }
const places = new Map<string, Place>()

/** Finds the working copy of a folder, and the main repository it belongs to. Some people keep their whole home folder in Git; that is not one project. */
export async function findPlace(cwd: string): Promise<Place> {
  const known = places.get(cwd)
  if (known) return known
  // Old chats often ran in a folder that is deleted now. Starting Git for each one takes minutes.
  const out = !existsSync(cwd) ? null : await git(cwd, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'])
  const [root, common] = out?.trim().split('\n').map(toPosix) ?? []
  const place = root && common && !isHomeOrAbove(root) ? { root, project: common.endsWith('/.git') ? toPosix(dirname(resolve(common))) : root, isGit: true } : { root: toPosix(cwd), project: projectOf(cwd), isGit: root !== undefined }
  if (isHomeOrAbove(place.project)) place.project = projectOf(place.root)
  places.set(cwd, place)
  return place
}

export const isHomeOrAbove = (path: string) => isInside(path, toPosix(homedir()))

/** Claude Desktop makes its own folders for worktrees and for chats without a project. They stay useful as names after they are deleted. */
export function projectOf(path: string): string {
  const clean = toPosix(path)
  return /^(.+)\/\.claude\/worktrees\/[^/]+/.exec(clean)?.[1] ?? /^(.+\/scratch-workspaces)\//.exec(clean)?.[1] ?? clean
}

/** Chats without a project. Each has its own folder, so equal file names mean nothing. */
export const isScratch = (project: string) => project.endsWith('/scratch-workspaces')

export function projectLabel(path: string): string {
  if (isHomeOrAbove(path)) return 'No project'
  return isScratch(path) ? 'Scratch' : baseName(path)
}

export type WorkState = { branch: string; head: string; files: Set<string> }

/** Changed files below `root`: not yet committed, plus commits that the main branch does not have. */
export async function readWorkState(root: string): Promise<WorkState | null> {
  const status = await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.'])
  if (status === null) return null
  const below = (await git(root, ['rev-parse', '--show-prefix']))?.trim() ?? ''
  const branch = (await git(root, ['branch', '--show-current']))?.trim() ?? ''
  const head = (await git(root, ['rev-parse', 'HEAD']))?.trim() ?? ''
  const files = new Set(parseStatus(status).filter(path => path.startsWith(below)).map(path => path.slice(below.length)))
  for (const path of await committedFiles(root)) files.add(path)
  return { branch, head, files }
}

export function parseStatus(status: string): string[] {
  const parts = status.split('\0')
  const files: string[] = []
  for (let index = 0; index < parts.length; index += 1) {
    const entry = parts[index]!
    if (entry.length < 4) continue
    files.push(entry.slice(3))
    if (entry[0] === 'R' || entry[0] === 'C') { index += 1; if (parts[index]) files.push(parts[index]!) }
  }
  return files
}

async function committedFiles(root: string): Promise<string[]> {
  for (const main of ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master']) {
    const base = (await git(root, ['merge-base', 'HEAD', main]))?.trim()
    if (base) return ((await git(root, ['diff', '--name-only', '--relative', '-z', base, 'HEAD'])) ?? '').split('\0').filter(Boolean)
  }
  return []
}

export async function readDiff(root: string, path: string): Promise<string> {
  const tracked = (await git(root, ['diff', '--no-ext-diff', '--no-textconv', 'HEAD', '--', path])) ?? ''
  return tracked.slice(0, 60_000) || 'No open change in this file. It is new, committed, or was put back.'
}

/** Null means: not known now. The page then keeps the last known state. */
export async function readPullRequest(root: string): Promise<PullRequest | null> {
  try {
    const { stdout } = await run('gh', ['pr', 'view', '--json', 'number,url,state,isDraft,mergeable,reviewDecision,statusCheckRollup'], { cwd: root, timeout: 20_000, windowsHide: true })
    const pr = JSON.parse(stdout)
    if (pr.mergeable === 'UNKNOWN' && pr.state === 'OPEN') return null
    const checks = (pr.statusCheckRollup ?? []).map((check: { conclusion?: string; state?: string }) => check.conclusion || check.state || '')
    const good = checks.filter((result: string) => ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(result)).length
    const waiting = checks.filter((result: string) => ['', 'PENDING', 'EXPECTED'].includes(result)).length
    const failed = checks.length - good - waiting
    const count = (number: number, text: string) => `${number} ${number === 1 ? 'check' : 'checks'} ${text}`
    const note = pr.state !== 'OPEN' ? pr.state.toLowerCase() : pr.isDraft ? 'draft' : failed ? count(failed, 'failed') : waiting ? count(waiting, 'not ready yet') : pr.mergeable !== 'MERGEABLE' ? 'has a conflict' : pr.reviewDecision === 'CHANGES_REQUESTED' ? 'changes requested' : pr.reviewDecision === 'REVIEW_REQUIRED' ? 'needs a review' : 'ready'
    return { number: pr.number, url: pr.url, state: pr.state, ready: pr.state === 'OPEN' && note === 'ready', note }
  } catch {
    return null
  }
}
