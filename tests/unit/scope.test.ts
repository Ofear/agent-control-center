import { describe, expect, test } from 'vitest'
import { componentOf, coverageOf, findViolations, isReadOnlyCommand, judgePath, type ScopePolicy } from '@acc/policy'
import { impactsOf, mentionedComponents } from '@acc/project-graph'
import { newSession, type ProjectComponent } from '@acc/core'

const part = (id: string, kind: ProjectComponent['kind'], folder: string): ProjectComponent => ({ id, projectId: '/repo', label: id, kind, patterns: [`${folder}/**`], sensitive: false, origin: 'found' })
const components = [part('Web', 'frontend', 'web'), part('Server', 'backend', 'server'), part('Server models', 'database', 'server/models'), part('Docs', 'docs', 'docs')]
const policy = (change: Partial<ScopePolicy> = {}): ScopePolicy => ({ mode: 'enforce', revision: 1, root: '/repo', included: ['web/**'], excluded: ['server/**'], exemptions: [], ...change })

describe('scope rule', () => {
  test.each([
    ['/repo/web/a.tsx', 'inside'], ['web/deep/er/a.tsx', 'inside'], ['/repo/server/a.ts', 'excluded'], ['/repo/web/../server/a.ts', 'excluded'],
    ['/repo/docs/a.md', 'not_included'], ['/repo/webserver/a.ts', 'not_included'], ['/other/a.ts', 'outside_project'], ['/repo/../other/a.ts', 'outside_project'],
  ])('%s is %s', (path, verdict) => expect(judgePath(policy(), path)).toBe(verdict))
  test('an exception allows one file only', () => {
    const rule = policy({ exemptions: ['server/dto.ts'] })
    expect(findViolations(rule, ['server/dto.ts', 'server/dto.tsx', 'server/other.ts'])).toEqual(['server/dto.tsx', 'server/other.ts'])
  })
  test('Windows paths follow the same rule', () => {
    const rule = policy({ root: 'C:\\Work\\Repo' })
    expect(judgePath(rule, 'c:\\work\\repo\\SERVER\\a.ts')).toBe('excluded')
    expect(judgePath(rule, 'C:\\Work\\Repo\\web\\a.ts')).toBe('inside')
  })
  test('mode "off" reports nothing', () => expect(findViolations(policy({ mode: 'off' }), ['server/a.ts'])).toEqual([]))
})

describe('commands', () => {
  test.each(['git status', 'git diff --stat', 'ls -la web', 'cat web/a.ts'])('"%s" only reads', command => expect(isReadOnlyCommand(command)).toBe(true))
  test.each(['git checkout .', 'cat a > b', 'ls; rm -rf x', 'echo $(rm x)', 'npm test', 'node gen.js', 'git diff --output=x', 'cat a\nrm b', 'ls & del x', 'echo (Remove-Item x)'])('"%s" can change files', command => expect(isReadOnlyCommand(command)).toBe(false))
})

describe('map', () => {
  const session = newSession({ id: 's', provider: 'claude', hostId: 'pc', nativeId: 'n', root: '/repo', changedPaths: { 'server/a.ts': 'verified' }, plannedPaths: ['server/models/b.ts'] })
  test('the most exact folder owns a file', () => expect(componentOf('server/models/b.ts', components, '/repo')?.id).toBe('Server models'))
  test('a user of a changed part is downstream, never "changed"', () => {
    const impacts = impactsOf(session, { components, edges: [{ from: 'Web', to: 'Server', kind: 'import', confidence: 'verified', count: 1 }] }, policy())
    expect(impacts.map(impact => [impact.componentId, impact.layer, impact.outOfScope])).toEqual([['Server', 'actual', true], ['Server models', 'planned', true], ['Web', 'downstream', false]])
    expect(impacts[2]!.paths).toEqual([])
  })
  test('a named part counts, a refused part does not', () => {
    expect(mentionedComponents('I also need to change the backend DTO.', components).map(component => component.id)).toEqual(['Server'])
    expect(mentionedComponents('I will not touch the backend.', components)).toEqual([])
  })
  test('the coverage text never promises too much', () => {
    const scope = { sessionId: 's', revision: 1, originalText: '', included: [], excluded: [], includedPaths: [], excludedPaths: [], patterns: {}, exemptions: [], mode: 'enforce' as const, approvedAt: 0, note: '' }
    expect(coverageOf(scope, true).mode).toBe('Enforced')
    expect(coverageOf(scope, false).mode).toBe('Unsupported / unknown')
    expect(coverageOf({ ...scope, mode: 'warn' }, true).mode).toBe('Warn only')
  })
})
