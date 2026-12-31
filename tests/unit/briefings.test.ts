import { describe, expect, test } from 'vitest'
import type { Briefing } from '@acc/core'
import { Briefings } from '../../packages/service/src/briefings'
import { tabView } from '../../packages/service/src/tab'
import { event, makeWorld, question, snapshot } from '../helpers'

const text: Briefing = { goal: 'Build the report page', about: 'The page needs a colour.', done: ['The page is ready.'], wants: 'Say go or stop.', answers: [{ label: 'Go', reply: 'Go. Run the tests and push it.', effect: 'The agent pushes the work.' }, { label: 'Stop', reply: 'Stop here.', effect: 'Nothing changes.' }] }
/** Only the alphabet, in two parts, so no scanner takes it for a real key. */
const madeUpKey = ['ghp', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('_')
const ends = (name: string, answer: string, at = Date.now()) => event(name, 'turn.completed', { turnId: `t-${name}`, answer, reason: 'answer' }, at)
async function makeBriefings(names = ['a'], reply: (data: any) => unknown = () => text) {
  const world = await makeWorld(names)
  const asked: any[] = []
  const briefings = new Briefings(world.engine, async (_task, _schema, data) => { asked.push(data); return reply(data) })
  const settle = () => new Promise(resolve => setTimeout(resolve, 10))
  return { ...world, asked, briefings, settle }
}

describe('the briefing of a waiting card', () => {
  test('it is made before the user looks, from the end of the chat', async () => {
    const { engine, adapter, sync, cards, briefings, asked, settle } = await makeBriefings()
    adapter.transcript = async () => [{ role: 'user', text: 'Make the page', tools: [], at: 1 }, { role: 'assistant', text: `It is ready. The key is ${madeUpKey}`, tools: [], at: 2 }] as never
    sync('a', { events: [ends('a', 'Nothing changed. Do you want it?')] })
    briefings.prepare()
    expect(cards('a')[0]!.briefingState).toBe('making')
    await settle()
    expect(cards('a')[0]).toMatchObject({ briefing: text, briefingState: 'ready', revision: 1 })
    expect(asked[0]).toMatchObject({ openPoint: 'Nothing changed. Do you want it?', endOfTheChat: ['PERSON: Make the page', expect.stringContaining('AGENT: It is ready.')] })
    expect(JSON.stringify(asked)).not.toContain('ghp_abc')
    briefings.prepare()
    await settle()
    expect(asked).toHaveLength(1)
    expect(tabView(engine, 'x').asks[0]).toMatchObject({ briefing: { wants: 'Say go or stop.' }, isBriefing: false })
  })

  test('a card without buttons gets the answers of the AI, with the text that they send, and a big change asks again', async () => {
    const { engine, sync, cards, briefings, settle } = await makeBriefings()
    sync('a', { events: [ends('a', 'It waits. What now?')] })
    briefings.prepare()
    await settle()
    expect(cards('a')[0]!.options.map(option => [option.label, option.source, option.risk])).toEqual([['Go', 'ai', 'high'], ['Stop', 'ai', 'low']])
    expect(tabView(engine, 'x').asks[0]!.choices[0]!.text).toBe('The agent pushes the work. It sends: "Go. Run the tests and push it."')
  })

  test('the buttons of the agent stay, and only get the missing text', async () => {
    const { sync, cards, briefings, asked, settle } = await makeBriefings(['a'], () => ({ ...text, answers: [{ label: 'green', reply: 'Something else', effect: 'The page is green.' }] }))
    sync('a', { events: [ends('a', 'Which colour: green or blue?')] })
    const before = cards('a')[0]!.options
    briefings.prepare()
    await settle()
    expect(asked[0].knownAnswers).toEqual(['Green', 'Blue'])
    expect(cards('a')[0]!.options).toEqual(before.map(option => ({ ...option, rationale: option.label === 'Green' ? 'The page is green.' : '' })))
  })

  test('a question with several parts keeps its form', async () => {
    const { sync, cards, briefings, settle } = await makeBriefings()
    sync('a', { events: [event('a', 'question.asked', { requestId: 'q', questions: [question(), question('Which colour?')] })], open: ['q'] })
    briefings.prepare()
    await settle()
    expect(cards('a')[0]).toMatchObject({ briefingState: 'ready', options: [] })
  })

  test('a failed or broken answer can be tried again, and old text is not saved', async () => {
    let reply: unknown = { about: 1 }
    const { sync, engine, cards, briefings, settle } = await makeBriefings(['a'], () => reply)
    sync('a', { events: [ends('a', 'What now?')] })
    const id = cards('a')[0]!.id
    briefings.prepare()
    await settle()
    expect(cards('a')[0]!.briefingState).toBe('failed')
    expect(briefings.health()[0]!.ok).toBe(false)
    reply = text
    const making = briefings.make(id)
    engine.openCard({ ...cards('a')[0]!, title: 'Another question' })
    await making
    expect(cards('a')[0]).toMatchObject({ title: 'Another question', briefing: null, briefingState: 'none' })
    briefings.prepare()
    await settle()
    expect(cards('a')[0]).toMatchObject({ briefingState: 'ready', revision: 2 })
    engine.updateCard(id, { revision: 3, title: 'A third question' })
    expect(cards('a')[0]).toMatchObject({ briefing: null, briefingState: 'none', options: [] })
  })

  test('a briefing is no news: the time of the card stays, and a closed card stays closed', async () => {
    const { engine, sync, cards, briefings, settle } = await makeBriefings()
    sync('a', { events: [ends('a', 'What now?', Date.now() - 5000)] })
    const { id, updatedAt } = cards('a')[0]!
    briefings.prepare()
    await settle()
    expect(cards('a')[0]).toMatchObject({ briefingState: 'ready', updatedAt })
    engine.updateCard(id, { revision: 2 })
    const making = briefings.make(id)
    engine.updateCard(id, { state: 'resolved' })
    await making
    expect(cards('a')[0]).toMatchObject({ state: 'resolved', briefing: null })
  })

  test('the words for a big change count in all forms, also in what happens after the answer', async () => {
    const answers = [['Go', 'Yes, go on.', 'The agent deletes the old database.'], ['Clean', 'Run rm -rf ~/data', 'It wipes the folder.'], ['Show', 'Yes', 'It deploys and publishes the site.'], ['Look', 'Read the log first.', 'The agent reads the log.']].map(([label, reply, effect]) => ({ label: label!, reply: reply!, effect: effect! }))
    const { sync, cards, briefings, settle } = await makeBriefings(['a'], () => ({ ...text, answers }))
    sync('a', { events: [ends('a', 'It waits. What now?')] })
    briefings.prepare()
    await settle()
    expect(cards('a')[0]!.options.map(option => option.risk)).toEqual(['high', 'high', 'high', 'low'])
  })

  test('a key that is cut in the middle does not go to the model', async () => {
    const { adapter, sync, briefings, asked, settle } = await makeBriefings()
    adapter.transcript = async () => [{ role: 'assistant', text: `${'x'.repeat(2485)} ${madeUpKey}`, tools: [], at: 1 }] as never
    sync('a', { events: [ends('a', 'What now?')] })
    briefings.prepare()
    await settle()
    expect(JSON.stringify(asked)).not.toContain('ghp_a')
  })

  test('a plan gets a text but no button, because a plan is approved in the chat', async () => {
    const { sync, cards, briefings, settle } = await makeBriefings(['a'], () => ({ ...text, answers: [{ label: 'Approve', reply: 'Approve the plan.', effect: 'It starts.' }] }))
    sync('a', { events: [event('a', 'plan.proposed', { requestId: 'p', plan: 'Do it' })], open: ['p'] })
    briefings.prepare()
    await settle()
    expect(cards('a')[0]).toMatchObject({ briefingState: 'ready', options: [] })
  })

  test('the same question again keeps the briefing', async () => {
    const { sync, cards, briefings, settle } = await makeBriefings(['a'], () => ({ ...text, answers: [{ label: 'Red', reply: 'Red', effect: 'It is red.' }] }))
    const first = event('a', 'question.asked', { requestId: 'q', questions: [{ question: 'Which?', header: '', multiSelect: false, options: ['Red', 'Blue'].map(label => ({ label, description: '' })) }] })
    sync('a', { events: [first], open: ['q'] })
    briefings.prepare()
    await settle()
    sync('a', { events: [{ ...first, eventId: 'again', occurredAt: Date.now() + 10 } as typeof first], open: ['q'] })
    expect(cards('a')[0]).toMatchObject({ revision: 1, briefingState: 'ready' })
  })

  test('when briefings are off, the tab shows none, also an old one', async () => {
    const { engine, sync, briefings, settle } = await makeBriefings()
    sync('a', { events: [ends('a', 'What now?')] })
    briefings.prepare()
    await settle()
    engine.saveSettings({ briefings: false })
    expect(tabView(engine, 'x').asks[0]).toMatchObject({ briefing: null, isBriefing: false })
  })

  test('only the first cards are prepared, not more than the hourly limit, and nothing when it is off', async () => {
    const names = Array.from({ length: 12 }, (_, place) => `n${place}`)
    const { engine, sync, briefings, asked, settle } = await makeBriefings(names)
    names.forEach((name, place) => sync(name, { events: [ends(name, 'What now?', Date.now() - place * 1000)] }))
    engine.saveSettings({ briefings: false })
    briefings.prepare()
    await settle()
    expect(asked).toHaveLength(0)
    engine.saveSettings({ briefings: true, aiSummariesPerHour: 3 })
    for (let round = 0; round < 6; round += 1) { briefings.prepare(); await settle() }
    expect(asked).toHaveLength(3)
    engine.saveSettings({ aiSummariesPerHour: 100 })
    for (let round = 0; round < 9; round += 1) { briefings.prepare(); await settle() }
    expect(asked).toHaveLength(8)
  })

  test('a chat that waits in a closed state gets one too', async () => {
    const { engine, adapter, cards, briefings, settle } = await makeBriefings([])
    const item = snapshot('c', { updatedAt: Date.now() - 1000, live: null, needs: { action: 'reply go or stop', detail: '' } })
    adapter.events = [ends('c', 'The other chat waits.', item.updatedAt)]
    await engine.look([item])
    briefings.prepare()
    await settle()
    expect(cards('c')[0]).toMatchObject({ title: 'Reply go or stop', briefingState: 'ready' })
  })
})
