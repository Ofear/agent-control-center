import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { findClaude } from '@acc/adapters'
import { findPlace, projectLabel } from '../../packages/service/src/git'

const home = vi.hoisted(() => ({ path: '' }))
vi.mock('node:os', async original => ({ ...(await original<typeof import('node:os')>()), homedir: () => home.path }))

test('a home folder that is a Git repository is not one big project', async () => {
  home.path = realpathSync(mkdtempSync(join(tmpdir(), 'acc-home-')))
  const [work, app] = [join(home.path, 'work'), join(home.path, 'work/app')]
  mkdirSync(join(app, 'web'), { recursive: true })
  execFileSync('git', ['init', '-q', home.path])
  execFileSync('git', ['init', '-q', app])
  expect(await findPlace(work)).toEqual({ root: work, project: work, isGit: true })
  expect(await findPlace(join(app, 'web'))).toEqual({ root: app, project: app, isGit: true })
})

test('a chat of a deleted worktree stays with its project', async () => {
  home.path = '/home/me'
  expect(await findPlace('/home/me/work/app/.claude/worktrees/fix-1a2b3c')).toMatchObject({ root: '/home/me/work/app/.claude/worktrees/fix-1a2b3c', project: '/home/me/work/app' })
  const scratch = await findPlace('/home/me/.config/Claude/scratch-workspaces/a/b/scratch-2026-01-01-ff')
  expect(projectLabel(scratch.project)).toBe('Scratch')
  expect([projectLabel('/home'), projectLabel('/home/me'), projectLabel('/home/me/work/app')]).toEqual(['No project', 'No project', 'app'])
})

test.skipIf(process.platform !== 'linux')('without a "claude" command, the newest copy inside Claude Desktop is used', () => {
  home.path = realpathSync(mkdtempSync(join(tmpdir(), 'acc-home-')))
  const engines = join(home.path, '.config/Claude/claude-code')
  const old = { PATH: process.env.PATH, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, ACC_CLAUDE: process.env.ACC_CLAUDE }
  for (const name of Object.keys(old)) delete process.env[name]
  process.env.PATH = join(home.path, 'bin')
  try {
    expect(findClaude()).toBe('claude')
    for (const folder of ['2.1.99/aa', '2.1.354/bb', '2.1.400']) mkdirSync(join(engines, folder), { recursive: true })
    for (const folder of ['2.1.99/aa', '2.1.354/bb']) writeFileSync(join(engines, folder, 'claude'), '')
    expect(findClaude()).toBe(join(engines, '2.1.354/bb/claude'))
    mkdirSync(join(home.path, 'bin'))
    writeFileSync(join(home.path, 'bin/claude'), '')
    expect(findClaude()).toBe(join(home.path, 'bin/claude'))
  } finally { for (const [name, value] of Object.entries(old)) if (value === undefined) delete process.env[name]; else process.env[name] = value }
})
