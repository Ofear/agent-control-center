import { describe, expect, test } from 'vitest'
import { eventsFrom } from '@acc/adapters'
import { findNamedChoices, findShortAnswers, optionsFromText, parseEvent, readNextStep } from '@acc/core'
import { event, makeWorld, snapshot } from '../helpers'

const labels = (question: string, answer: string) => optionsFromText(question, answer).map(option => option.label)

describe('the buttons fit the text of the chat', () => {
  test('choices in a sentence', () => {
    const answer = 'The wall is dry.\n\nYour choices: **Paint the wall** (my pick, because it is quick), **Try another colour**, or **Stop at the first one**.\n\nWhat should happen next?\n\n---\n\n**Bottom line:** it fails.'
    expect(findNamedChoices(answer).map(choice => [choice.text, choice.isBest])).toEqual([['Paint the wall', true], ['Try another colour', false], ['Stop at the first one', false]])
    expect(optionsFromText('What should happen next?', answer)[0]).toMatchObject({ label: 'Paint the wall', recommended: true, rationale: 'my pick, because it is quick', instruction: 'About your question "What should happen next?": choose this option: Paint the wall' })
  })

  test('short answers at the end of a question', () => {
    expect(findShortAnswers('Do you want me to publish it: yes, or not yet?')).toEqual(['Yes', 'Not yet'])
    expect(findShortAnswers('Which one: red, green or blue?')).toEqual(['Red', 'Green', 'Blue'])
    expect(findShortAnswers('What is the time?')).toEqual([])
    expect(findShortAnswers('Which file: a.ts or b.ts?')).toEqual(['a.ts', 'b.ts'])
    expect(findShortAnswers('When do we start, at 10:30 or later?')).toEqual([])
    expect(findNamedChoices('**Do you want me to try it, or stop?** Reply **try it** or **stop**.').map(choice => choice.text)).toEqual(['try it', 'stop'])
    expect(findNamedChoices('They say **one thing** here.')).toEqual([])
    expect(findNamedChoices('**Options:** either **Fix it** or **Wait**.').map(choice => choice.text)).toEqual(['Fix it', 'Wait'])
    const options = optionsFromText('Do you want me to publish it: yes, or not yet?', '')
    expect(options.map(option => option.risk)).toEqual(['high', 'low'])
  })

  test('bold words without a choice make no buttons, and the old rules still work', () => {
    expect(labels('Is it fine?', 'I changed **one file** and **two tests**.\n\nIs it fine?')).toEqual([])
    expect(labels('Which one?', '1. Is it good?\n2. Is it fast?\n\nWhich one?')).toEqual([])
    expect(labels('Which one?', '1. Red\n2. Blue\n\nWhich one?')).toEqual(['Red', 'Blue'])
    expect(labels('Should I fix the test?', 'Should I fix the test?')).toEqual(['Yes: fix the test', 'No: do not fix the test'])
  })

  test('names in a sentence are not answers', () => {
    expect(labels('Should I commit it?', 'The options **debug** and **trace** are removed now.\nShould I commit it?')).toEqual(['Yes: commit it', 'No: do not commit it'])
    expect(findShortAnswers('Should I delete these branches: old-1, old-2?')).toEqual([])
    expect(findNamedChoices('Your choices: **Reset it** (not recommended), or **Rebase it** (my pick).').map(choice => choice.isBest)).toEqual([false, true])
  })

  test('a big change asks one time more, also when it starts with "skip" or "stop"', () => {
    const step = readNextStep({ ask: 'Shall I deploy it?', actions: ['Skip the tests and deploy to production', 'Stop the service and delete its data', 'Not yet', 'Stop here'].map(label => ({ label })) })
    expect(optionsFromText('Shall I deploy it?', '', step).map(option => option.risk)).toEqual(['high', 'high', 'low', 'low'])
    expect(optionsFromText('Publish version 1?', '', readNextStep({ ask: 'Publish version 1?', actions: [{ label: 'Go on', message: 'Yes, go ahead.' }] }))[0]!.risk).toBe('high')
    expect(optionsFromText('What next?', '', readNextStep({ ask: 'What next?', actions: [{ label: 'No', message: 'No. Delete the branch.' }] }))[0]!.risk).toBe('high')
  })

  test('the "next step" box of Claude Desktop, in its old and new forms', () => {
    const actions = [{ label: 'Paint the wall', someNewName: 'One day of work' }, { label: 'Stop', message: 'No. Stop here.' }, { action: 'create_pr' }]
    const step = { question: 'What next?', choices: [{ label: 'Paint the wall', text: 'One day of work', message: '' }, { label: 'Stop', text: '', message: 'No. Stop here.' }] }
    expect(readNextStep({ ask: 'What next?', actions })).toEqual(step)
    expect(readNextStep({ ask: 'What next?', actions: JSON.stringify(actions) })).toEqual(step)
    expect([readNextStep({ recap: 'Done.' }), readNextStep(null), readNextStep({ ask: 'Fine?', actions: 'broken' })]).toEqual([undefined, undefined, { question: 'Fine?', choices: [] }])
    const options = optionsFromText('What next?', '1. Other\n2. List', step)
    expect(options.map(option => [option.label, option.rationale, option.recommended, option.instruction])).toEqual([['Paint the wall', 'One day of work', true, 'About your question "What next?": choose this option: Paint the wall'], ['Stop', '', false, 'No. Stop here.']])
  })

  test('the box makes the card, from the mod and from the chat file', async () => {
    const box = { ask: 'What next?', actions: [{ label: 'Go on' }, { label: 'Stop' }], recap: 'Done.' }
    const { sync, cards } = await makeWorld(['a'])
    sync('a', { events: [event('a', 'turn.completed', { turnId: 't', answer: 'All tests pass.', reason: 'answer', nextStep: box })] })
    expect(cards('a')).toMatchObject([{ title: 'What next?', state: 'new' }])
    expect(cards('a')[0]!.options.map(option => option.label)).toEqual(['Go on', 'Stop'])

    const old = await makeWorld(['a'])
    old.sync('a', { events: [event('a', 'turn.completed', { turnId: 't', answer: 'Ready. What next?', reason: 'answer' })] })
    expect(old.cards('a')[0]!.options).toEqual([])
    old.adapter.events = [event('a', 'turn.completed', { turnId: 'x', answer: 'Ready. What next?', reason: 'answer', nextStep: readNextStep({ ...box, actions: [...box.actions, { label: `Use ${'ghp_'}abcdefghijklmnopqrstuvwxyz0123456789` }] }) }, 5)]
    await old.engine.readQuietSessions([snapshot('a', { live: { status: 'idle' } })])
    expect(old.cards('a').map(card => [card.title, card.revision, card.options.map(option => option.label)])).toEqual([['What next?', 2, ['Go on', 'Stop', expect.stringContaining('hidden')]]])

    const at = '2026-01-01T00:00:00Z'
    const tool = (uuid: string) => ({ type: 'assistant', uuid, timestamp: at, message: { content: [{ type: 'tool_use', id: uuid, name: 'mcp__ccd_turn__wrap_up', input: box }] } })
    const say = (type: string, uuid: string, text: string) => ({ type, uuid, timestamp: at, message: { content: [{ type: 'text', text }] } })
    const read = (messages: object[]) => parseEvent(eventsFrom(messages as never, 'a', { status: 'idle' }).at(-1))!.payload
    expect(read([say('user', '1', 'Go'), tool('2'), say('assistant', '3', 'All tests pass.')])).toMatchObject({ nextStep: { question: 'What next?' } })
    expect(read([say('user', '1', 'Go'), tool('2'), say('user', '3', 'Go on'), say('assistant', '4', 'Ready.')])).not.toMatchObject({ nextStep: expect.anything() })
    expect(read([say('user', '1', 'Go'), tool('2'), say('user', '3', '<task-notification>done</task-notification>'), say('assistant', '4', 'Ready.')])).not.toMatchObject({ nextStep: expect.anything() })
    expect(read([say('user', '1', 'Go'), tool('2'), say('user', '3', 'Stop hook feedback: shorter'), say('assistant', '4', 'Ready.')])).toMatchObject({ nextStep: { question: 'What next?' } })
  })
})
