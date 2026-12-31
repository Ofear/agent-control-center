import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** `missing`: Tailscale is not installed. `no-answer`: it is installed, but its answer could not be read. `ready`: it runs, but the page is not open to the phone yet. */
export type PhoneStep = 'missing' | 'no-answer' | 'signed-out' | 'off' | 'ready' | 'on'
export type PhoneAccessState = { step: PhoneStep; address: string }
type Answer = { ok: boolean; isMissing: boolean; text: string }

const programs: Partial<Record<NodeJS.Platform, string>> = { win32: join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe'), darwin: '/Applications/Tailscale.app/Contents/MacOS/Tailscale' }
function findTailscale(): string {
  const usual = programs[process.platform]
  return process.env.ACC_TAILSCALE ?? (usual && existsSync(usual) ? usual : 'tailscale')
}

/**
 * The phone reaches the page through Tailscale, a private network between the user's own devices.
 * This program still listens only on 127.0.0.1. Tailscale brings the calls of the phone to it, with https.
 */
export class PhoneAccess {
  constructor(private readonly port: number, private readonly program = findTailscale()) {}

  async read(): Promise<PhoneAccessState> {
    const answer = await this.run(['status', '--json', '--peers=false'])
    const status = readJson(answer.text)
    if (!status) return { step: answer.isMissing ? 'missing' : 'no-answer', address: '' }
    const name = String(status.Self?.DNSName ?? '').replace(/\.$/, '')
    const address = name ? `https://${name}:${this.port}` : ''
    if (['NeedsLogin', 'NoState', 'NeedsMachineAuth'].includes(status.BackendState)) return { step: 'signed-out', address: '' }
    if (status.BackendState !== 'Running') return { step: 'off', address }
    const config = readJson((await this.run(['serve', 'status', '--json'])).text)
    if (!config) return { step: 'no-answer', address }
    const target = config.Web?.[`${name}:${this.port}`]?.Handlers?.['/']?.Proxy
    return { step: target === `http://127.0.0.1:${this.port}` ? 'on' : 'ready', address }
  }

  /** Turns Tailscale on when it is off, and lets it bring calls to this page. */
  async connect(): Promise<PhoneAccessState> {
    const { step } = await this.read()
    if (step === 'off') this.need(await this.run(['up'], 30_000))
    if (step === 'off' || step === 'ready') this.need(await this.run(['serve', '--bg', '--yes', `--https=${this.port}`, `http://127.0.0.1:${this.port}`], 30_000))
    return this.read()
  }

  async disconnect(): Promise<PhoneAccessState> {
    this.need(await this.run(['serve', `--https=${this.port}`, 'off']))
    return this.read()
  }

  /** When something must be turned on in the Tailscale account, Tailscale prints a link and waits. */
  private need(answer: Answer) {
    if (!answer.ok) throw new Error(answer.text.trim().slice(0, 600) || 'Tailscale did not answer.')
  }

  private run(args: string[], timeout = 10_000): Promise<Answer> {
    return new Promise(resolve => {
      execFile(this.program, args, { timeout, windowsHide: true, env: { ...process.env, TAILSCALE_BE_CLI: '1' } }, (error, stdout, stderr) => {
        const text = stdout + (error ? stderr : '')
        resolve({ isMissing: error?.code === 'ENOENT', ok: !error && !text.includes('https://login.tailscale.com/'), text })
      })
    })
  }
}

function readJson(text: string): any {
  try { return JSON.parse(text) } catch { return null }
}
