import { isAsk, isQuietTime, type AttentionItem } from '@acc/core'
import type { Auth } from './auth'
import type { Engine, Patch } from './engine'
import { sendPush, type PushMessage, type PushResult } from './push'

/** An answer at the computer in this time means: no message on the phone. */
export const newsDelay = 10_000
export const retryDelay = 30_000
const mostTries = 20
type Waiting = { phoneId: string; cardId: string; dueAt: number; triesLeft: number }

/** Sends a message to the phones when a chat starts to wait for the user. */
export class PhoneNews {
  private readonly startedAt = Date.now()
  private readonly waiting = new Map<string, Waiting>()
  private readonly seen = new Set<string>()

  constructor(private readonly engine: Engine, private readonly auth: Auth, private readonly send = sendPush) {
    engine.on('patch', (patch: Patch) => { if (patch.type === 'card') this.take(patch.value) })
  }

  private take(card: AttentionItem) {
    const mark = `${card.id}:${card.revision}`
    if (card.state !== 'new' || !isAsk(card) || card.updatedAt < this.startedAt || this.seen.has(mark)) return
    this.seen.add(mark)
    for (const phone of this.auth.phones) if (phone.push) this.wait({ phoneId: phone.id, cardId: card.id, dueAt: Date.now() + newsDelay, triesLeft: mostTries })
  }
  private wait(item: Waiting) {
    const key = `${item.phoneId}|${item.cardId}`
    if (!this.waiting.has(key)) this.waiting.set(key, item)
  }

  async check(now = Date.now()) {
    const ready = [...this.waiting].filter(([, item]) => item.dueAt <= now)
    for (const [key] of ready) this.waiting.delete(key)
    const { quietFrom, quietTo } = this.engine.settings
    const items = ready.map(([, item]) => item).filter(item => this.isStillNew(item.cardId))
    if (!items.length || isQuietTime(quietFrom, quietTo, new Date(now))) return
    await Promise.all(this.auth.phones.map(phone => this.tellAbout(phone.id, items.filter(item => item.phoneId === phone.id), now)))
  }

  private isStillNew(cardId: string) {
    const card = this.engine.cards.get(cardId)
    return card?.state === 'new' && this.engine.sessions.get(card.sessionId)?.isListed === true
  }

  /** Cards that are ready at the same time go out as one message. */
  private async tellAbout(phoneId: string, items: Waiting[], now: number) {
    if (!items.length) return
    const result = await this.tellOne(phoneId, this.messageOf(items.map(item => this.engine.cards.get(item.cardId)!)))
    if (result !== 'failed') return
    for (const item of items) if (item.triesLeft > 1) this.wait({ ...item, dueAt: now + retryDelay, triesLeft: item.triesLeft - 1 })
  }

  private messageOf(cards: AttentionItem[]): PushMessage {
    const card = cards[0]!
    if (cards.length > 1) return { title: `${cards.length} chats wait for you`, body: cards.map(item => item.title).join('\n').slice(0, 500), cardId: '' }
    const session = this.engine.sessions.get(card.sessionId)!
    return { title: session.titleOverride ?? session.title, body: card.title.slice(0, 500), cardId: card.id }
  }

  async tellOne(phoneId: string, message: PushMessage): Promise<PushResult> {
    const phone = this.auth.phones.find(item => item.id === phoneId)
    if (!phone?.push) return 'gone'
    const result = await this.send(phone.push, this.auth.pushKeys, message)
    if (result === 'gone') this.auth.setPush(phone.id, null)
    if (result === 'failed') console.error(`A message to ${phone.name} was not sent.`)
    return result
  }
}
