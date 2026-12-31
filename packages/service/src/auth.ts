import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { makePushKeys, type PushKeys, type PushTarget } from './push'

const hash = (text: string) => createHash('sha256').update(text).digest()
const isSame = (a: string, b: string) => timingSafeEqual(hash(a), hash(b))
const codeLifetime = 5 * 60_000
/** No letters that look like another one, because the user may type the code. */
const codeLetters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export type Phone = { id: string; name: string; key: string; addedAt: number; push: PushTarget | null }
type Secrets = { bridge: string; browser: string; local: string; phones?: Phone[]; push?: PushKeys }

/** One key for the Claude mod, one for the browser, one for a second start of this program, and one for each phone. */
export class Auth {
  private readonly secrets: Secrets
  private readonly codes = new Map<string, { end: number; isPhone: boolean }>()

  constructor(private readonly path: string) {
    if (!existsSync(path)) writeFileSync(path, JSON.stringify({ bridge: newKey(), browser: newKey(), local: newKey() }), { mode: 0o600 })
    this.secrets = JSON.parse(readFileSync(path, 'utf8'))
  }

  get bridgeToken() { return this.secrets.bridge }
  get localToken() { return this.secrets.local }
  get phones(): readonly Phone[] { return this.secrets.phones ?? [] }
  get pushKeys(): PushKeys {
    if (!this.secrets.push) { this.secrets.push = makePushKeys(); this.save() }
    return this.secrets.push
  }

  /** A login link works one time, for five minutes. */
  newCode(): string { return this.keepCode(newKey(), false) }
  newPhoneCode(): string { return this.keepCode(Array.from({ length: 8 }, () => codeLetters[randomInt(codeLetters.length)]).join(''), true) }

  useCode(text: string, phoneName = 'Phone'): string | null {
    const code = this.codes.has(text) ? text : text.toUpperCase().replace(/[^A-Z0-9]/g, '')
    const known = this.codes.get(code)
    this.codes.delete(code)
    if (!known || known.end <= Date.now()) return null
    return known.isPhone ? this.addPhone(phoneName) : this.secrets.browser
  }

  setPush(id: string, push: PushTarget | null) { this.savePhones(this.phones.map(phone => (phone.id === id ? { ...phone, push } : phone))) }
  removePhone(id: string) { this.savePhones(this.phones.filter(phone => phone.id !== id)) }

  isBridge(request: IncomingMessage) { return isSame(bearerOf(request), this.secrets.bridge) }
  isLocal(request: IncomingMessage) { return isSame(bearerOf(request), this.secrets.local) }
  isBrowser(request: IncomingMessage) { return isSame(pageKeyOf(request), this.secrets.browser) || this.phoneOf(request) !== null }
  phoneOf(request: IncomingMessage): Phone | null { return this.phones.find(phone => isSame(pageKeyOf(request), phone.key)) ?? null }

  private keepCode(code: string, isPhone: boolean) {
    this.codes.set(code, { end: Date.now() + codeLifetime, isPhone })
    return code
  }
  private addPhone(name: string) {
    const phone: Phone = { id: randomBytes(8).toString('hex'), name, key: newKey(), addedAt: Date.now(), push: null }
    this.savePhones([...this.phones, phone])
    return phone.key
  }
  private savePhones(phones: Phone[]) { this.secrets.phones = phones; this.save() }
  private save() {
    writeFileSync(`${this.path}.new`, JSON.stringify(this.secrets), { mode: 0o600 })
    renameSync(`${this.path}.new`, this.path)
  }
}

const newKey = () => randomBytes(32).toString('hex')
const bearerOf = (request: IncomingMessage) => /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1] ?? ''
const pageKeyOf = (request: IncomingMessage) => String(request.headers['x-control-center'] ?? '')
