/** Path helpers that treat Windows and Linux paths the same way. */

export function toPosix(path: string): string {
  const slashed = path.replace(/\\/g, '/').replace(/\/+$/, '')
  return slashed.replace(/^([a-z]):/, (_, drive: string) => drive.toUpperCase() + ':') || '/'
}

const isWindowsPath = (path: string) => /^[A-Z]:/.test(path) || path.startsWith('//')

/** Windows folders ignore upper and lower case. Linux folders do not. */
const comparable = (path: string) => (isWindowsPath(path) ? path.toLowerCase() : path)

export function resolveDots(path: string): string {
  const out: string[] = []
  for (const part of toPosix(path).split('/')) {
    if (part === '.') continue
    if (part === '..' && out.length > 1) out.pop()
    else if (part !== '..') out.push(part)
  }
  return out.join('/') || '/'
}

export function isInside(root: string, path: string): boolean {
  const base = comparable(resolveDots(root))
  const target = comparable(resolveDots(path))
  return target === base || target.startsWith(base === '/' ? '/' : base + '/')
}

/** The path below `root`, or null when the path is outside of it. */
export function relativeTo(root: string, path: string): string | null {
  const absolute = /^([A-Za-z]:|\/|\\)/.test(path)
  const full = resolveDots(absolute ? path : `${toPosix(root)}/${path}`)
  if (!isInside(root, full)) return null
  return full.slice(resolveDots(root).length).replace(/^\//, '')
}

export const baseName = (path: string) => toPosix(path).split('/').filter(Boolean).at(-1) ?? path
