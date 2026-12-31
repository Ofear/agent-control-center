import { describe, expect, test } from 'vitest'
import { tabView } from '../../packages/service/src/tab'
import { event, makeWorld, question } from '../helpers'

const ask = (name: string, requestId: string, questions = [question()]) => event(name, 'question.asked', { requestId, questions })

describe('the tab inside Claude', () => {
  test('shows the waiting chats with their choices, and marks the chat it is in', async () => {
    const { sync, engine, cards } = await makeWorld()
    sync('a', { events: [ask('a', 'qa')], open: ['qa'] })
    sync('b', { events: [ask('b', 'qb')], open: ['qb'] })
    const view = tabView(engine, 'a')
    expect(view.asks).toHaveLength(2)
    expect(view.asks.map(card => card.isOwn).sort()).toEqual([false, true])
    const own = view.asks.find(card => card.isOwn)!
    expect(own).toMatchObject({ id: cards('a')[0]!.id, title: 'Which date?', canReply: true })
    expect(own.choices.map(choice => choice.isBest)).toEqual([true, false])
    expect(own.choices[0]!.text).toBe('Matches the calendar')
    expect(own).toMatchObject({ foot: 'repo', isDanger: false })
    expect(view.recent.every(chat => chat.tone === 'ask' && chat.note === 'waits for you')).toBe(true)
  })

  test('a chat without a connection can be read, but not answered here', async () => {
    const { sync, engine } = await makeWorld()
    sync('a', { events: [ask('a', 'qa')], open: ['qa'] })
    const view = tabView(engine, 'b', Date.now() + 60_000)
    expect(view.asks[0]).toMatchObject({ canReply: false, choices: [], note: 'Answer this in the chat.' })
  })

  test('several questions at once are answered in the chat or on the page', async () => {
    const { sync, engine } = await makeWorld()
    sync('a', { events: [ask('a', 'qa', [question(), question('Which colour?')])], open: ['qa'] })
    expect(tabView(engine, 'b').asks[0]).toMatchObject({ canReply: false, note: 'Answer this in the chat, or on the big page.' })
  })

  test('an answer that is on its way, and a card for later, are not shown', async () => {
    const { sync, engine, router, cards } = await makeWorld()
    sync('a', { events: [ask('a', 'qa')], open: ['qa'] })
    sync('b', { events: [ask('b', 'qb')], open: ['qb'] })
    const card = cards('a')[0]!
    router.submit({ sessionId: card.sessionId, cardId: card.id, revision: card.revision, optionId: 'q0', key: 'tab-answer-1' })
    engine.updateCard(cards('b')[0]!.id, { state: 'deferred', snoozedUntil: Date.now() + 60_000 })
    expect(tabView(engine, 'a').asks).toEqual([])
  })

  test('a card that Claude already answered takes no second answer', async () => {
    const { sync, engine, router, cards } = await makeWorld()
    sync('a', { events: [ask('a', 'qa')], open: ['qa'] })
    const card = cards('a')[0]!
    engine.updateCard(card.id, { state: 'acknowledged' })
    expect(router.submit({ sessionId: card.sessionId, cardId: card.id, revision: card.revision, optionId: 'q1', key: 'tab-answer-2' })).toMatchObject({ ok: false, code: 'stale' })
  })

  test('the last active chats are listed with the newest first', async () => {
    const { engine, session } = await makeWorld(['a', 'b', 'c'])
    engine.saveSession({ ...session('b'), isListed: true, lastEventAt: Date.now() + 5000 })
    const view = tabView(engine, 'a')
    expect(view.recent[0]!.id).toBe(session('b').id)
    expect(view.chats).toBe(view.recent.length)
  })
})
