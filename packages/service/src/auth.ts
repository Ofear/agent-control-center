import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'

const hash = (text: string) => createHash('sha256').update(text).digest()
const isSame = (a: string, b: string) => timingSafeEqual(hash(a), hash(b))
const codeLifetime = 5 * 60_000

type Secrets = { bridge: string; browser: string; local: string }

/** Three keys: one for the Claude mod, one for the browser, one for a second start of this program. */
export class Auth {
  private readonly secrets: Secrets
  private readonly codes = new Map<string, number>()

  constructor(path: string) {
    if (!existsSync(path)) writeFileSync(path, JSON.stringify({ bridge: newKey(), browser: newKey(), local: newKey() }), { mode: 0o600 })
    this.secrets = JSON.parse(readFileSync(path, 'utf8'))
  }

  get bridgeToken() { return this.secrets.bridge }
  get localToken() { return this.secrets.local }

  /** A login link works one time, for five minutes. */
  newCode(): string {
    const code = newKey()
    this.codes.set(code, Date.now() + codeLifetime)
    return code
  }
  useCode(code: string): string | null {
    const end = this.codes.get(code)
    this.codes.delete(code)
    return end && end > Date.now() ? this.secrets.browser : null
  }

  isBridge(request: IncomingMessage) { return isSame(bearerOf(request), this.secrets.bridge) }
  isLocal(request: IncomingMessage) { return isSame(bearerOf(request), this.secrets.local) }
  isBrowser(request: IncomingMessage) { return isSame(String(request.headers['x-control-center'] ?? ''), this.secrets.browser) }
}

const newKey = () => randomBytes(32).toString('hex')
const bearerOf = (request: IncomingMessage) => /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1] ?? ''
