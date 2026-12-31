// Makes dist/: one service file, the web page and the Claude mod. It needs no node_modules to run.
import { cpSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild'
import { build as buildWeb } from 'vite'

const root = join(import.meta.dirname, '..')
const dist = join(root, 'dist')
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

rmSync(dist, { recursive: true, force: true })
await buildWeb({ root: join(root, 'packages/dashboard'), configFile: join(root, 'packages/dashboard/vite.config.ts'), logLevel: 'warn' })
await build({
  entryPoints: [join(root, 'packages/service/src/main.ts')], outfile: join(dist, 'service.mjs'), bundle: true, minify: true, keepNames: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'warning',
  define: { ACC_VERSION: JSON.stringify(version) },
  banner: { js: "import { createRequire as accRequire } from 'node:module'; const require = accRequire(import.meta.url);" },
})
cpSync(join(root, 'packages/desktop-plugin'), join(dist, 'claude-plugin'), { recursive: true, filter: path => !path.includes(`${join('.claude-plugin', 'types')}`) && !path.endsWith('tsconfig.json') && !path.endsWith('.test.tsx') })
console.log(`Built version ${version} in dist/`)
