import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { shorten } from '@acc/core'

export type AskModel = (task: string, schema: object, data: unknown) => Promise<unknown>

/** One limit for all AI texts that are made before the user asks. */
export class HourlyLimit {
  private times: number[] = []
  take(most: number, now = Date.now()): boolean {
    this.times = this.times.filter(time => now - time < 3_600_000)
    if (this.times.length >= most) return false
    this.times.push(now)
    return true
  }
}

/** Asks a small Claude model with the user's own account. The model has no tools, reads no settings, and the chat is not saved. */
export const askClaude = (command: () => string): AskModel => (task, schema, data) => {
  const args = ['-p', '--model', 'haiku', '--tools', '', '--restricted', '--strict-mcp-config', '--no-session-persistence', '--output-format', 'json', '--json-schema', JSON.stringify(schema), '--system-prompt', task]
  return new Promise((resolve, reject) => {
    const child = spawn(command(), args, { cwd: tmpdir(), windowsHide: true, timeout: 60_000, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let problem = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { problem += chunk })
    child.on('error', reject)
    child.on('close', () => {
      try {
        const reply = JSON.parse(out)
        if (reply.is_error || !reply.structured_output) throw new Error(reply.result || 'no answer')
        resolve(reply.structured_output)
      } catch (error) { reject(new Error(shorten(problem || String(error), 200))) }
    })
    child.stdin.on('error', () => {})
    child.stdin.end(JSON.stringify(data))
  })
}
