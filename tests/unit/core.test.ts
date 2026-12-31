import { describe, expect, test } from 'vitest'
import { applyEvent, findClosingQuestion, findListedChoices, findPaths, isInside, newCard, newSession, optionsFromQuestion, optionsFromText, parseEvent, priorityOf, redact, relativeTo, sortCards } from '@acc/core'
import { event, question } from '../helpers'

const session = () => newSession({ id: 's', provider: 'claude', hostId: 'pc', nativeId: 'n' })

describe('events', () => {
  test('a wrong event is refused', () => {
    expect(parseEvent({ kind: 'turn.started' })).toBeNull()
    expect(parseEvent({ ...event('n', 'session.state', { status: 'dancing' }) })).toBeNull()
    expect(parseEvent(event('n', 'session.state', { status: 'busy' }))?.kind).toBe('session.state')
  })
  test('a late event does not change the state back', () => {
    const now = applyEvent(session(), event('n', 'session.state', { status: 'idle' }, 200))
    const late = applyEvent(now, event('n', 'session.state', { status: 'busy' }, 100))
    expect(late.execution).toBe('idle')
    expect(late.lastEventAt).toBe(200)
  })
  test('a finished turn is not a finished task', () => {
    const done = applyEvent(session(), event('n', 'turn.completed', { turnId: 't', answer: 'All good.', reason: 'answer' }))
    expect(done.execution).toBe('idle')
    expect(done.isDone).toBe(false)
  })
  test('hidden notes from Claude are not part of the goal', () => {
    const state = applyEvent(session(), event('n', 'turn.started', { turnId: '1', text: '<system-reminder>\nother sessions\n</system-reminder>\n\nBuild it' }))
    expect(state.goal).toBe('Build it')
  })
  test('the first prompt stays the goal', () => {
    let state = applyEvent(session(), event('n', 'turn.started', { turnId: '1', text: 'Build it' }, 1))
    state = applyEvent(state, event('n', 'turn.started', { turnId: '2', text: 'Now test it' }, 2))
    expect([state.goal, state.latestPrompt]).toEqual(['Build it', 'Now test it'])
  })
})

describe('questions', () => {
  test('finds a question at the end, not one in the middle', () => {
    expect(findClosingQuestion('Done.\n\nDo you want me to write tests?')).toBe('Do you want me to write tests?')
    expect(findClosingQuestion('All steps are done and the tests pass.')).toBeNull()
    expect(findClosingQuestion('```js\na ? b : c\nwhy?\n```\nFinished.')).toBeNull()
  })
  test('reads the choices of a list', () => {
    expect(findListedChoices('Pick one:\n1. Keep the API\n2. Change the API\nWhich one?')).toEqual(['Keep the API', 'Change the API'])
    expect(findListedChoices('1. only one')).toEqual([])
  })
  test('makes clear buttons for a yes or no proposal', () => {
    const options = optionsFromText('Should I delete the old table?', 'Should I delete the old table?')
    expect(options.map(option => option.label)).toEqual(['Yes: delete the old table', 'No: do not delete the old table'])
    expect(options[0]!.risk).toBe('high')
  })
  test('an open question gets no made-up buttons', () => expect(optionsFromText('What name do you like?', 'What name do you like?')).toEqual([]))
  test('puts the recommended option first and keeps the exact label', () => {
    const swapped = { ...question(), options: [...question().options].reverse() }
    const [first] = optionsFromQuestion(swapped)
    expect(first).toMatchObject({ label: 'New', instruction: 'New (Recommended)', recommended: true })
  })
})

describe('paths', () => {
  test('Windows paths ignore upper and lower case, Linux paths do not', () => {
    expect(isInside('C:\\Work\\App', 'c:/work/app/src/a.ts')).toBe(true)
    expect(isInside('/work/App', '/work/app/a.ts')).toBe(false)
  })
  test('a similar name and ".." are not inside', () => {
    expect(isInside('/work/app', '/work/app-old/a.ts')).toBe(false)
    expect(isInside('/work/app', '/work/app/../other/a.ts')).toBe(false)
    expect(relativeTo('/work/app', 'src/../lib/a.ts')).toBe('lib/a.ts')
    expect(isInside('/', '/any')).toBe(true)
  })
  test('WSL network paths work', () => expect(relativeTo('\\\\wsl.localhost\\Ubuntu\\home\\me\\app', '//wsl.localhost/Ubuntu/home/me/app/a.ts')).toBe('a.ts'))
  test('finds file names in text', () => expect(findPaths('Edit `backend/api/dto.py` and web/theme.css?')).toEqual(['backend/api/dto.py', 'web/theme.css']))
  test('normal words are not files', () => expect(findPaths('Pick yes/no, client/server or 1/2 in Card.tsx. See https://a.com/b/c.')).toEqual([]))
})

describe('secrets', () => {
  test('hides keys and passwords, also inside objects', () => {
    const text = JSON.stringify(redact({ a: ['key sk-abcdefghijklmnopqrstuv'], b: 'DB_PASSWORD=hunter2hunter2', c: 'postgres://me:pass1234@host/db', d: 'ghp_abcdefghijklmnopqrstuvwxyz123456' }))
    for (const secret of ['abcdefghijkl', 'hunter2', 'pass1234']) expect(text).not.toContain(secret)
  })
  test('normal text stays the same', () => expect(redact('Change the token count in the header')).toBe('Change the token count in the header'))
})

describe('priority', () => {
  const at = 1_000_000_000
  const card = (kind: any, change = {}) => newCard(session(), at, { key: kind, kind, title: kind, body: '', whyNow: '', ...change })
  test('the newest question comes first, but danger comes before it', () => {
    const asked = (id: string, createdAt: number, kind = 'decision') => ({ ...card(kind), id, createdAt })
    expect(sortCards([asked('old', 1000), asked('new', 3000), asked('danger', 500, 'scope_violation'), asked('middle', 2000, 'permission')], new Map(), at).map(item => item.card.id)).toEqual(['danger', 'new', 'middle', 'old'])
  })
  test('danger first, news last', () => {
    const cards = ['awareness', 'review', 'merge', 'stuck', 'decision', 'scope_violation', 'security'].map(kind => card(kind))
    expect(sortCards(cards, new Map(), at).map(item => item.card.kind)).toEqual(['security', 'scope_violation', 'decision', 'stuck', 'review', 'merge', 'awareness'])
  })
  test('the reasons say how long a card waits, and this does not change its score', () => {
    const old = priorityOf(card('awareness'), undefined, at + 100 * 3_600_000)
    expect(old.score).toBe(priorityOf(card('awareness'), undefined, at).score)
    expect(old.score).toBeLessThan(priorityOf(card('security'), undefined, at).score)
    expect(old.reasons.join()).toContain('waits')
  })
})
