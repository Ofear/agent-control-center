// Makes the Claude plugin that people install from GitHub: the mod and the built program together.
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const root = join(import.meta.dirname, '..')

export function makePlugin(folder) {
  rmSync(folder, { recursive: true, force: true })
  cpSync(join(root, 'dist/claude-plugin/control-center'), folder, { recursive: true })
  for (const name of ['service.mjs', 'web']) cpSync(join(root, 'dist', name), join(folder, 'app', name), { recursive: true })
  cpSync(join(root, 'LICENSE'), join(folder, 'LICENSE'))
  writeFileSync(join(folder, 'THIRD-PARTY.txt'), readLicenses())
}

/** The built program holds code of these packages, and their licenses ask for a copy of the text. */
function readLicenses() {
  const modules = join(root, 'node_modules')
  const folders = execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ls', '--omit=dev', '--all', '--parseable'], { cwd: root, shell: process.platform === 'win32' }).toString().split(/\r?\n/)
  const packages = [...new Set(folders)].filter(path => path.startsWith(modules) && !relative(modules, path).startsWith('@acc') && existsSync(join(path, 'package.json')))
  return packages.map(path => {
    const { name, version, license } = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'))
    const file = readdirSync(path).find(item => /^licen[cs]e/i.test(item))
    return `${name} ${version} (${license})\n\n${file ? readFileSync(join(path, file), 'utf8').trim() : 'No license file in the package.'}\n`
  }).join(`\n${'-'.repeat(70)}\n\n`)
}
