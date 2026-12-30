import type { ProjectComponent, Scope } from '@acc/core'
import { globToRegExp, isWindowsRoot, judgePath, pathInRoot, type ScopePolicy, type ScopeVerdict } from '../../desktop-plugin/control-center/hooks/scope-match'

export { judgePath, pathInRoot, isReadOnlyCommand } from '../../desktop-plugin/control-center/hooks/scope-match'
export type { ScopePolicy, ScopeVerdict } from '../../desktop-plugin/control-center/hooks/scope-match'

/** Turns the approved scope into path rules that the mod understands. */
export function toPolicy(scope: Scope, root: string): ScopePolicy {
  const patternsOf = (ids: string[]) => ids.flatMap(id => scope.patterns[id] ?? [])
  return {
    mode: scope.mode, revision: scope.revision, root,
    included: [...patternsOf(scope.included), ...scope.includedPaths],
    excluded: [...patternsOf(scope.excluded), ...scope.excludedPaths],
    exemptions: scope.exemptions,
  }
}

export const matchesGlob = (glob: string, path: string, root: string) => globToRegExp(glob, isWindowsRoot(root)).test(path)

export const isViolation = (verdict: ScopeVerdict) => verdict === 'excluded' || verdict === 'not_included'

export function findViolations(policy: ScopePolicy, paths: string[]): string[] {
  return policy.mode === 'off' ? [] : paths.filter(path => isViolation(judgePath(policy, path)))
}

/** The component that owns a path. The longest matching pattern wins. */
export function componentOf(path: string, components: ProjectComponent[], root: string): ProjectComponent | null {
  const relative = pathInRoot(root, path)
  if (relative === null) return null
  let best: { component: ProjectComponent; length: number } | null = null
  for (const component of components) {
    for (const pattern of component.patterns) {
      if (pattern.length > (best?.length ?? -1) && matchesGlob(pattern, relative, root)) best = { component, length: pattern.length }
    }
  }
  return best?.component ?? null
}

export type Coverage = { mode: 'Enforced' | 'Warn only' | 'Unsupported / unknown' | 'No scope'; detail: string }

export function coverageOf(scope: Scope | null, canGuard: boolean): Coverage {
  if (!scope || scope.mode === 'off') return { mode: 'No scope', detail: 'No approved scope is set for this session.' }
  if (scope.mode === 'enforce' && canGuard) {
    return { mode: 'Enforced', detail: 'Edit, Write and NotebookEdit are blocked outside the scope. A shell command that can change files needs your OK in Claude. Other tools and programs are only detected through Git. Files outside the project folder are not checked.' }
  }
  if (canGuard) return { mode: 'Warn only', detail: 'Nothing is blocked. Changes outside the scope make a card.' }
  return { mode: 'Unsupported / unknown', detail: 'This session does not run the Claude mod. Changes are only found later through Git.' }
}
