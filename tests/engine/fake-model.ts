import { createServer } from 'node:http'

/** Plays the model with fixed answers. The Claude Code program in these tests is the real one. */
type Block = { type: 'text'; text: string } | { type: 'tool_use'; name: string; input: unknown }
type Message = { role: string; content: string | { type: string; text?: string; content?: unknown }[] }

const textOf = (message: Message) => (typeof message.content === 'string' ? message.content : message.content.map(block => (block.type === 'text' ? block.text : block.type === 'tool_result' ? `TOOL_RESULT ${JSON.stringify(block.content)}` : '')).join('\n'))
const newText = (messages: Message[]) => messages.slice(messages.findLastIndex(message => message.role === 'assistant') + 1).map(textOf).join('\n').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
const question = (text: string, labels: string[]) => ({ question: text, header: 'Test', multiSelect: false, options: labels.map(label => ({ label, description: `${label} it is` })) })

function answer(messages: Message[], tools: unknown[] | undefined, raw: string): Block[] {
  const text = newText(messages)
  if (tools?.some(tool => (tool as { name: string }).name === 'StructuredOutput')) {
    if (text.includes('TOOL_RESULT')) return [{ type: 'text', text: 'done' }]
    const input = JSON.stringify(tools).includes('"wants"') ? { goal: 'Paint the door', about: 'A test chat', done: ['It started'], wants: 'Pick a colour', answers: [] } : { now: 'The work is ready', next: 'Write tests', question: '' }
    return [{ type: 'tool_use', name: 'StructuredOutput', input }]
  }
  if (!tools?.length) return [{ type: 'text', text: 'ok' }]
  const all = messages.map(textOf).join('\n')
  if (text.includes('TOOL_RESULT') && all.includes('PLAN ') && !text.includes('wants changes')) return [{ type: 'tool_use', name: 'ExitPlanMode', input: {} }]
  if (text.includes('TOOL_RESULT')) return [{ type: 'text', text: `Result: ${text.slice(0, 400)}` }]
  if (text.includes('ASK_ME')) return [{ type: 'tool_use', name: 'AskUserQuestion', input: { questions: [question('Which color?', ['Red', 'Blue'])] } }]
  const write = /WRITE (\S+)/.exec(text)
  if (write) return [{ type: 'tool_use', name: 'Write', input: { file_path: write[1], content: 'made by the test' } }]
  const command = /RUN (.+)/.exec(text)
  if (command) return [{ type: 'tool_use', name: 'Bash', input: { command: command[1], description: 'Test command' } }]
  const plan = /PLAN (.+)/.exec(text)
  if (plan) return [{ type: 'tool_use', name: 'Write', input: { file_path: /\/[^\s"\\]+\/plans\/[^\s"\\]+?\.md/.exec(raw)?.[0], content: plan[1] } }]
  return [{ type: 'text', text: `Heard: ${text.trim().split('\n')[0]}` }]
}

export async function startFakeModel() {
  let count = 0
  const server = createServer(async (request, response) => {
    let raw = ''
    for await (const chunk of request) raw += chunk
    if (!request.url?.startsWith('/v1/messages')) return void response.writeHead(404).end('{}')
    if (request.url.includes('count_tokens')) return void response.end('{"input_tokens":10}')
    const body = JSON.parse(raw)
    const blocks = answer(body.messages, body.tools, raw)
    const id = `msg_${process.pid}_${++count}`
    const stop_reason = blocks.some(block => block.type === 'tool_use') ? 'tool_use' : 'end_turn'
    const base = { id, type: 'message', role: 'assistant', model: body.model, usage: { input_tokens: 10, output_tokens: 5 } }
    if (!body.stream) return void response.end(JSON.stringify({ ...base, content: blocks.map((block, index) => (block.type === 'tool_use' ? { id: `toolu_${id}_${index}`, ...block } : block)), stop_reason }))
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (type: string, data: object = {}) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    send('message_start', { message: { ...base, content: [], stop_reason: null } })
    blocks.forEach((block, index) => {
      send('content_block_start', { index, content_block: block.type === 'text' ? { type: 'text', text: '' } : { type: 'tool_use', id: `toolu_${id}_${index}`, name: block.name, input: {} } })
      send('content_block_delta', { index, delta: block.type === 'text' ? { type: 'text_delta', text: block.text } : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } })
      send('content_block_stop', { index })
    })
    send('message_delta', { delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 5 } })
    send('message_stop')
    response.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, stop: () => server.close() }
}
