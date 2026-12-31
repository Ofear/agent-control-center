import { expect, test } from 'vitest'
import type { Impact } from '@acc/core'
import type { ProjectMap, SessionView } from '@acc/service'
import { changedParts, filesOf } from '../../packages/dashboard/src/changed-parts'

const part = (id: string) => ({ id, projectId: 'p', label: `Part ${id}`, kind: 'other' as const, patterns: [], sensitive: false, origin: 'found' as const })
const edge = (from: string, to: string) => ({ from, to, kind: 'import' as const, confidence: 'verified' as const, count: 1 })
const impact = (componentId: string, layer: Impact['layer'], paths: string[], outOfScope = false): Impact => ({ componentId, layer, paths, confidence: 'verified', outOfScope, reason: '' })
const chat = (id: string, ...impacts: Impact[]) => ({ id, title: id, impacts }) as unknown as SessionView
const map: ProjectMap = { project: { id: 'p', root: '/p', label: 'P', aiSummaries: false, mappedAt: 1 }, components: ['a', 'b', 'c', 'd', 'e'].map(part), edges: [edge('d', 'a'), edge('b', 'a')], note: '' }

test('only parts with a change are shown, and what needs care comes first', () => {
  const parts = changedParts(map, [
    chat('one', impact('a', 'actual', ['a/1', 'a/2']), impact('b', 'actual', ['b/1']), impact('d', 'downstream', []), impact('unclassified', 'actual', ['x.md'])),
    chat('two', impact('b', 'planned', ['b/1', 'b/2']), impact('c', 'actual', ['c/1'], true)),
  ])
  expect(parts.map(item => item.id)).toEqual(['c', 'b', 'a', 'unclassified'])
  expect(parts[0]).toMatchObject({ isOut: true, sameFiles: [] })
  expect(parts[1]!.sameFiles).toEqual(['b/1'])
  expect(filesOf(parts[1]!)).toEqual(['b/1', 'b/2'])
  expect(parts[2]!.usedBy).toEqual(['Part d'])
  expect(parts[3]).toMatchObject({ component: null, sameFiles: [] })
})

test('other files come first when they need care', () => {
  const both = [chat('one', impact('unclassified', 'actual', ['README.md'], true), impact('a', 'actual', ['a/1'])), chat('two', impact('unclassified', 'actual', ['README.md']))]
  expect(changedParts(map, both).map(item => [item.id, item.sameFiles])).toEqual([['unclassified', ['README.md']], ['a', []]])
})

test('one chat with the same file as changed and planned does not collide with itself', () => {
  expect(changedParts(map, [chat('one', impact('a', 'actual', ['a/1']), impact('a', 'planned', ['a/1']))])[0]!.sameFiles).toEqual([])
  expect(changedParts(map, [])).toEqual([])
})
