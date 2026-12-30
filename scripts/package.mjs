// Makes the plugin folder for GitHub, and one zip that runs on another computer with only Node installed. The zip also holds the source code.
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { makePlugin } from './plugin.mjs'

const root = join(import.meta.dirname, '..')
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const name = `agent-control-center-${version}`
const folder = join(root, 'release', 'agent-control-center')
if (!existsSync(join(root, 'dist/service.mjs'))) throw new Error('Run "npm run build" first.')

makePlugin(join(root, 'plugin'))
rmSync(join(root, 'release'), { recursive: true, force: true })
mkdirSync(join(folder, 'source'), { recursive: true })
cpSync(join(root, 'dist'), join(folder, 'app'), { recursive: true })
cpSync(join(root, 'launch'), folder, { recursive: true })
for (const file of ['README.md', 'docs']) cpSync(join(root, file), join(folder, file), { recursive: true })
for (const file of execFileSync('git', ['ls-files', '-z'], { cwd: root }).toString().split('\0').filter(file => file && !file.startsWith('plugin/'))) cpSync(join(root, file), join(folder, 'source', file), { recursive: true })
if (process.platform === 'win32') execFileSync('tar', ['-a', '-c', '-f', `${name}.zip`, 'agent-control-center'], { cwd: join(root, 'release') })
else execFileSync('zip', ['-qr', '-X', `${name}.zip`, 'agent-control-center'], { cwd: join(root, 'release') })
console.log(join(root, 'release', `${name}.zip`))
