import { readdir, readFile, stat } from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'
import type { ComponentKind, ProjectComponent, ProjectEdge } from '@acc/core'
import { toPosix } from '@acc/core'

const skipFolders = new Set(['node_modules', 'dist', 'build', 'out', 'target', 'coverage', 'vendor', 'venv', '__pycache__', 'bin', 'obj', 'tmp', 'logs', 'data', 'uploads'])
const secretFile = /(^|\/)(\.env|.*\.(pem|key|p12|pfx)$|.*(secret|credential)s?\b)/i
const codeFile = /\.(tsx?|jsx?|mjs|cjs|py)$/
const groupFolders = ['apps', 'packages', 'services', 'libs', 'modules', 'src']
const maxFiles = 4000
const maxFileBytes = 300_000
const maxTimeMs = 20_000

const kindWords: [ComponentKind, RegExp][] = [
  ['tests', /^(tests?|e2e|__tests__|spec|cypress|playwright)$/],
  ['docs', /^(docs?|documentation)$/],
  ['voice', /(voice|speech|stt|tts|audio|realtime)/],
  ['rag', /(rag|embedding|retriev|vector|knowledge|ingest)/],
  ['integration', /(fhir|integration|connector|webhook|hl7|third-?party)/],
  ['auth', /(auth|security|permission|identity|iam)/],
  ['database', /(^db$|database|migration|prisma|schema|postgres|sql|models?$)/],
  ['agents', /(agent|orchestrat|llm|prompt|tools$|(^|-)ai$)/],
  ['infra', /(infra|deploy|terraform|docker|k8s|helm|ci$|\.github|ops|observab|monitor)/],
  ['frontend', /(front|web|ui|client|dashboard|pages|components|mobile|site)/],
  ['backend', /(back|api|server|service|worker|gateway|routes|controllers)/],
  ['shared', /(shared|common|core|lib|util|types|contract|proto|sdk)/],
]
export const kindOf = (name: string): ComponentKind => kindWords.find(([, words]) => words.test(name.toLowerCase()))?.[0] ?? 'other'

const slug = (text: string) => /[^\x00-\x7F]/.test(text) ? encodeURIComponent(text) : text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
const titleOf = (name: string) => name.replace(/[-_]+/g, ' ').replace(/^\.?(.)/, (_, first: string) => first.toUpperCase())

async function foldersIn(path: string): Promise<string[]> {
  const entries = await readdir(path, { withFileTypes: true }).catch(() => [])
  return entries.filter(entry => entry.isDirectory() && !skipFolders.has(entry.name) && (!entry.name.startsWith('.') || entry.name === '.github')).map(entry => entry.name).sort()
}

/** Finds the parts of a repository from its folders. */
export async function discoverComponents(projectId: string, root: string): Promise<ProjectComponent[]> {
  const found: string[] = []
  for (const folder of await foldersIn(root)) {
    const inner = groupFolders.includes(folder) ? await foldersIn(join(root, folder)) : []
    if (inner.length > 0 && inner.length <= 40) found.push(...inner.map(name => `${folder}/${name}`))
    else if (['backend', 'frontend', 'server', 'api', 'app'].includes(folder)) found.push(folder, ...(await splitBigFolder(root, folder)))
    else found.push(folder)
  }
  return found.map(path => {
    const name = path.split('/').at(-1)!
    return { id: `${projectId}#${slug(path)}`, projectId, label: path.includes('/') ? path.replace(/^(apps|packages|services|libs|modules|src)\//, '') : titleOf(name), kind: kindOf(name), patterns: [`${path}/**`], sensitive: ['auth', 'database', 'integration'].includes(kindOf(name)), origin: 'found' as const }
  })
}

/** Inside a big backend or frontend folder, keep only the parts with a clear meaning. */
async function splitBigFolder(root: string, folder: string): Promise<string[]> {
  const parts: string[] = []
  for (const middle of ['', 'src', 'app']) {
    const base = middle ? `${folder}/${middle}` : folder
    for (const name of await foldersIn(join(root, base))) {
      if (!['other', 'frontend', 'backend', 'shared'].includes(kindOf(name))) parts.push(`${base}/${name}`)
    }
  }
  return parts
}

async function* codeFilesIn(root: string, folder = ''): AsyncGenerator<string> {
  const entries = await readdir(join(root, folder), { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const path = folder ? `${folder}/${entry.name}` : entry.name
    if (entry.isDirectory()) { if (!skipFolders.has(entry.name) && !entry.name.startsWith('.')) yield* codeFilesIn(root, path) }
    else if (codeFile.test(entry.name) && !secretFile.test(path)) yield path
  }
}

const importPattern = /(?:from\s+|import\s+|import\(|require\()\s*['"]([^'"]+)['"]/g
const pythonImport = /^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w.]+))/gm

export function importsIn(file: string, text: string): string[] {
  if (file.endsWith('.py')) return [...text.matchAll(pythonImport)].map(match => (match[1] ?? match[2])!.replace(/\./g, '/'))
  return [...text.matchAll(importPattern)].map(match => (match[1]!.startsWith('.') ? posix.normalize(posix.join(posix.dirname(file), match[1]!)) : match[1]!))
}

/** Null for a file that is too big, or that cannot be read (for example a broken link). */
async function readSmallFile(path: string): Promise<string | null> {
  try { return (await stat(path)).size > maxFileBytes ? null : await readFile(path, 'utf8') } catch { return null }
}

type Owner = (path: string) => ProjectComponent | null

/** Reads package names, so an import of "@app/api" points to the right folder. */
async function readPackages(root: string, components: ProjectComponent[]) {
  const names = new Map<string, string>()
  const needs: { from: string; name: string }[] = []
  for (const component of components) {
    const folder = component.patterns[0]!.replace(/\/\*\*$/, '')
    const manifest = await readFile(join(root, folder, 'package.json'), 'utf8').then(JSON.parse).catch(() => null)
    if (!manifest?.name) continue
    names.set(manifest.name, component.id)
    for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) needs.push({ from: component.id, name })
  }
  return { names, needs }
}

/** Finds who uses whom. Every edge comes from a real import or a package file. */
export async function discoverEdges(root: string, components: ProjectComponent[], ownerOf: Owner): Promise<{ edges: ProjectEdge[]; filesRead: number; wasCut: boolean }> {
  const counts = new Map<string, ProjectEdge>()
  const add = (from: string, to: string, kind: ProjectEdge['kind']) => {
    if (from === to) return
    const key = `${from}>${to}`
    const edge = counts.get(key)
    if (edge) edge.count += 1
    else counts.set(key, { from, to, kind, confidence: 'verified', count: 1 })
  }
  const { names, needs } = await readPackages(root, components)
  for (const need of needs) if (names.has(need.name)) add(need.from, names.get(need.name)!, 'dependency')

  const end = Date.now() + maxTimeMs
  let filesRead = 0
  let wasCut = false
  for await (const file of codeFilesIn(root)) {
    if (filesRead >= maxFiles || Date.now() > end) { wasCut = true; break }
    const owner = ownerOf(file)
    if (!owner) continue
    const path = join(root, file)
    const text = await readSmallFile(path)
    if (text === null) continue
    filesRead += 1
    for (const target of importsIn(file, text)) {
      const byName = [...names].find(([name]) => target === name || target.startsWith(name + '/'))?.[1]
      const to = byName ?? (ownerOf(target) ?? ownerOf(posix.join(dirname(toPosix(file)), target)))?.id
      if (to) add(owner.id, to, 'import')
    }
  }
  return { edges: [...counts.values()], filesRead, wasCut }
}
