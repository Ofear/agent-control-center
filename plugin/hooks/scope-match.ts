/** The scope rule. The Claude mod and the service share this file, so both decide the same way. */

export type ScopePolicy = {
  mode: 'off' | 'warn' | 'enforce'
  revision: number
  root: string
  included: string[]
  excluded: string[]
  exemptions: string[]
}

export type ScopeVerdict = 'inside' | 'excluded' | 'not_included' | 'outside_project'

const slashes = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '')

const compiled = new Map<string, RegExp>()

export function globToRegExp(glob: string, ignoreCase: boolean): RegExp {
  const key = `${ignoreCase}${glob}`
  const known = compiled.get(key)
  if (known) return known
  const body = slashes(glob).replace(/^\.?\//, '').split(/(\*\*\/|\*\*|\*)/).map(part => {
    if (part === '**/') return '(?:.*/)?'
    if (part === '**') return '.*'
    if (part === '*') return '[^/]*'
    return part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
  }).join('')
  const pattern = new RegExp(`^${body}(?:/.*)?$`, ignoreCase ? 'i' : '')
  compiled.set(key, pattern)
  return pattern
}

export function pathInRoot(root: string, path: string): string | null {
  const base = slashes(root)
  const full = slashes(/^([A-Za-z]:|\/|\\)/.test(path) ? path : `${base}/${path}`)
  const parts: string[] = []
  for (const part of full.split('/')) {
    if (part === '..') { if (parts.length > 1) parts.pop() }
    else if (part !== '.') parts.push(part)
  }
  const clean = parts.join('/')
  const isWindows = /^[A-Za-z]:/.test(base) || base.startsWith('//')
  const [a, b] = isWindows ? [clean.toLowerCase(), base.toLowerCase()] : [clean, base]
  if (a === b) return ''
  return a.startsWith(b + '/') ? clean.slice(base.length + 1) : null
}

/** Windows folders ignore upper and lower case. */
export const isWindowsRoot = (root: string) => /^([A-Za-z]:|\/\/|\\\\)/.test(root)

export function judgePath(policy: ScopePolicy, path: string): ScopeVerdict {
  const relative = pathInRoot(policy.root, path)
  if (relative === null) return 'outside_project'
  const ignoreCase = isWindowsRoot(policy.root)
  const matches = (globs: string[]) => globs.some(glob => globToRegExp(glob, ignoreCase).test(relative))
  if (matches(policy.exemptions)) return 'inside'
  if (matches(policy.excluded)) return 'excluded'
  if (policy.included.length > 0 && !matches(policy.included)) return 'not_included'
  return 'inside'
}

const readOnlyCommands = new Set(['ls', 'pwd', 'cat', 'head', 'tail', 'wc', 'rg', 'grep', 'which', 'echo', 'date', 'dir', 'type', 'Get-Content', 'Get-ChildItem'])
const readOnlyGit = /^git\s+(?:--no-pager\s+)?(?:status|diff|log|show|rev-parse|ls-files|blame)(?=\s|$)(?!.*--output)/

/** True only for one plain command that reads. Everything else counts as "can change files". */
export function isReadOnlyCommand(command: string): boolean {
  const text = command.trim()
  if (/[;&|<>`\n({]/.test(text)) return false
  return readOnlyGit.test(text) || readOnlyCommands.has(text.split(/\s+/)[0] ?? '')
}
