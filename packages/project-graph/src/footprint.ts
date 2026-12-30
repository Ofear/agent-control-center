import type { ComponentKind, Impact, ProjectComponent, ProjectEdge, Session } from '@acc/core'
import { componentOf, isViolation, judgePath, type ScopePolicy } from '@acc/policy'

const kindNames: Partial<Record<ComponentKind, RegExp>> = {
  frontend: /\b(front-?end|user interface|ui)\b/i,
  backend: /\b(back-?end|server|api|dtos?|endpoint)\b/i,
  database: /\b(database|db|schema|migration|table)\b/i,
  rag: /\b(rag|embeddings?|retrieval)\b/i,
  voice: /\b(voice|speech|stt|tts)\b/i,
  integration: /\b(fhir|integration)\b/i,
  auth: /\b(auth|authentication|permissions?)\b/i,
  infra: /\b(infra|infrastructure|deployment|ci\/cd)\b/i,
}
const isNegated = /\b(not|no|without|avoid|never|don't|doesn't|won't|unchanged|instead of)\b/i

/** Parts of the system that a text names in words. A sentence like "do not touch the API" does not count. */
export function mentionedComponents(text: string, components: ProjectComponent[]): ProjectComponent[] {
  const useful = text.split(/(?<=[.!?])\s+|\n/).filter(sentence => !isNegated.test(sentence)).join('\n')
  return components.filter(component => {
    const label = component.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`(^|[^\\w/])${label}([^\\w/]|$)`, 'i').test(useful) || kindNames[component.kind]?.test(useful)
  })
}

type MapData = { components: ProjectComponent[]; edges: ProjectEdge[] }

function group(paths: string[], layer: 'planned' | 'actual', session: Session, map: MapData, policy: ScopePolicy | null): Impact[] {
  const byComponent = new Map<string, Impact>()
  for (const path of paths) {
    const id = componentOf(path, map.components, session.root)?.id ?? 'unclassified'
    const inferred = layer === 'planned' || session.changedPaths[path] === 'inferred'
    const impact = byComponent.get(id) ?? { componentId: id, layer, paths: [], confidence: 'verified' as const, outOfScope: false, reason: layer === 'planned' ? 'Named in the plan or question' : 'Changed files' }
    impact.paths.push(path)
    if (inferred) impact.confidence = 'inferred'
    if (policy && policy.mode !== 'off' && isViolation(judgePath(policy, path))) impact.outOfScope = true
    byComponent.set(id, impact)
  }
  return [...byComponent.values()]
}

/** The three layers of one session on the map. "Downstream" is only the direct users of a changed part. */
export function impactsOf(session: Session, map: MapData, policy: ScopePolicy | null): Impact[] {
  const actual = group(Object.keys(session.changedPaths), 'actual', session, map, policy)
  const planned = group(session.plannedPaths.filter(path => !(path in session.changedPaths)), 'planned', session, map, policy)
  const touched = new Set([...actual, ...planned].map(impact => impact.componentId))
  const labels = new Map(map.components.map(component => [component.id, component.label]))
  const downstream = new Map<string, Impact>()
  for (const edge of map.edges) {
    if (!touched.has(edge.to) || touched.has(edge.from) || downstream.has(edge.from)) continue
    downstream.set(edge.from, { componentId: edge.from, layer: 'downstream', paths: [], confidence: edge.confidence, outOfScope: false, reason: `Uses ${labels.get(edge.to) ?? edge.to}` })
  }
  return [...actual, ...planned, ...downstream.values()]
}
