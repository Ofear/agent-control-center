import { createDecipheriv, createECDH, createPublicKey, hkdfSync, verify } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, test, vi } from 'vitest'
import { Auth } from '../../packages/service/src/auth'
import { newsDelay, PhoneNews, retryDelay } from '../../packages/service/src/phone-news'
import { encrypt, makePushKeys, sendPush, signFor, type PushMessage, type PushResult, type PushTarget } from '../../packages/service/src/push'
import { PhoneAccess } from '../../packages/service/src/tailscale'
import { event, makeWorld, question } from '../helpers'

const folder = mkdtempSync(join(tmpdir(), 'acc-phone-'))
afterAll(() => rmSync(folder, { recursive: true, force: true }))
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })
const withKey = (key: string) => ({ headers: { 'x-control-center': key } }) as unknown as IncomingMessage
let files = 0
const newAuth = () => new Auth(join(folder, `keys${(files += 1)}.json`))

/** The example of RFC 8291, section 5. */
const example = {
  text: 'When I grow up, I want to be a watermelon',
  sender: { publicKey: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8', privateKey: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw' },
  phone: { endpoint: 'https://push.example.net/abc', keys: { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' } },
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
}

/** What the phone does with a message. */
function decrypt(body: Buffer, privateKey: string, target: PushTarget): string {
  const pair = createECDH('prime256v1')
  pair.setPrivateKey(Buffer.from(privateKey, 'base64url'))
  const salt = body.subarray(0, 16)
  const sender = body.subarray(21, 21 + body[20]!)
  const derive = (key: Buffer, by: Buffer, info: Buffer, length: number) => Buffer.from(hkdfSync('sha256', key, by, info, length))
  const shared = derive(pair.computeSecret(sender), Buffer.from(target.keys.auth, 'base64url'), Buffer.concat([Buffer.from('WebPush: info\0'), pair.getPublicKey(), sender]), 32)
  const open = createDecipheriv('aes-128-gcm', derive(shared, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16), derive(shared, salt, Buffer.from('Content-Encoding: nonce\0'), 12))
  open.setAuthTag(body.subarray(-16))
  const text = Buffer.concat([open.update(body.subarray(21 + sender.length, -16)), open.final()])
  return text.subarray(0, text.lastIndexOf(2)).toString()
}

describe('messages to the phone', () => {
  test('the encrypted text is the same as in the standard', () => {
    expect(encrypt(example.text, example.phone, Buffer.from(example.salt, 'base64url'), example.sender).toString('base64url')).toBe(example.body)
  })
  test('the signature names the push service and is valid', () => {
    const keys = makePushKeys()
    const [, token, key] = /^vapid t=(.+), k=(.+)$/.exec(signFor('https://push.example.net/abc?x=1', keys))!
    const [head, claims, mark] = token!.split('.')
    expect(key).toBe(keys.publicKey)
    expect(JSON.parse(Buffer.from(claims!, 'base64url').toString()).aud).toBe('https://push.example.net')
    const point = Buffer.from(keys.publicKey, 'base64url')
    const publicKey = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') } })
    expect(verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(mark!, 'base64url'))).toBe(true)
  })
  test('the phone can read what is sent, and a removed app is noticed', async () => {
    const pair = makePushKeys()
    const target = { endpoint: 'https://push.example.net/abc', keys: { p256dh: pair.publicKey, auth: example.phone.keys.auth } }
    const call = vi.fn(async (_url: string, _options: { body: Uint8Array }) => new Response(null, { status: 201 }))
    vi.stubGlobal('fetch', call)
    const message = { title: 'Import', body: 'Delete the old rows? שלום', cardId: 'c1' }
    expect(await sendPush(target, makePushKeys(), message)).toBe('sent')
    expect(JSON.parse(decrypt(Buffer.from(call.mock.calls[0]![1].body), pair.privateKey, target))).toEqual(message)
    for (const [status, result] of [[410, 'gone'], [404, 'gone'], [500, 'failed']] as const) {
      vi.stubGlobal('fetch', async () => new Response(null, { status }))
      expect(await sendPush(target, makePushKeys(), message)).toBe(result)
    }
    vi.stubGlobal('fetch', async () => { throw new Error('no network') })
    expect(await sendPush(target, makePushKeys(), message)).toBe('failed')
  })
})

async function makeNews(answer: PushResult = 'sent') {
  const world = await makeWorld()
  const auth = newAuth()
  const key = auth.useCode(auth.newPhoneCode(), 'Android phone')!
  const phone = auth.phoneOf(withKey(key))!
  auth.setPush(phone.id, example.phone)
  const sent: PushMessage[] = []
  const news = new PhoneNews(world.engine, auth, async (_target, _keys, message) => { sent.push(message); return answer })
  const ask = (name: string, id: string, text?: string) => world.sync(name, { events: [event(name, 'question.asked', { requestId: id, questions: [question(text)] })], open: [id] })
  const later = () => news.check(Date.now() + newsDelay + 1)
  return { ...world, auth, news, sent, ask, later }
}

describe('when the phone gets a message', () => {
  test('one message for a question, after a short wait, one time', async () => {
    const { ask, news, sent, later, cards } = await makeNews()
    ask('a', 'q1', 'Which date?')
    await news.check()
    expect(sent).toEqual([])
    await later()
    await later()
    expect(sent).toEqual([{ title: 'a', body: 'Which date?', cardId: cards('a')[0]!.id }])
  })
  test('nothing when the user already saw or answered it on the computer', async () => {
    const { ask, engine, sent, later, cards } = await makeNews()
    ask('a', 'q1')
    engine.updateCard(cards('a')[0]!.id, { state: 'presented' })
    await later()
    expect(sent).toEqual([])
  })
  test('several chats together are one message', async () => {
    const { ask, sent, later } = await makeNews()
    ask('a', 'q1', 'First?')
    ask('b', 'q2', 'Second?')
    await later()
    expect(sent).toEqual([{ title: '2 chats wait for you', body: 'First?\nSecond?', cardId: '' }])
  })
  test('a card that changes while it waits is still one chat', async () => {
    const { ask, engine, sent, later, cards } = await makeNews()
    ask('a', 'q1')
    const card = cards('a')[0]!
    engine.updateCard(card.id, { revision: card.revision + 1 })
    await later()
    expect(sent.map(message => message.title)).toEqual(['a'])
  })
  test('without a network it tries again, until the user answers', async () => {
    const { ask, engine, news, sent, later, cards } = await makeNews('failed')
    ask('a', 'q1')
    await later()
    await news.check(Date.now() + newsDelay + retryDelay + 2)
    expect(sent).toHaveLength(2)
    engine.updateCard(cards('a')[0]!.id, { state: 'resolved' })
    await news.check(Date.now() + newsDelay + 5 * retryDelay)
    expect(sent).toHaveLength(2)
  })
  test('nothing in the quiet time', async () => {
    const { ask, engine, sent, later } = await makeNews()
    engine.saveSettings({ quietFrom: '00:00', quietTo: '23:59' })
    vi.useFakeTimers({ now: new Date(2026, 11, 30, 12, 0), toFake: ['Date'] })
    ask('a', 'q1')
    await later()
    expect(sent).toEqual([])
  })
  test('a phone that removed the app gets no more messages', async () => {
    const { ask, auth, later } = await makeNews('gone')
    ask('a', 'q1')
    await later()
    expect(auth.phones[0]!.push).toBeNull()
  })
})

describe('the keys of phones', () => {
  test('a typed code works one time, also in small letters, and gives an own key', () => {
    const auth = newAuth()
    const code = auth.newPhoneCode()
    const typed = `${code.slice(0, 4)}-${code.slice(4)} `.toLowerCase()
    const key = auth.useCode(typed, 'iPhone')!
    expect(auth.useCode(typed)).toBeNull()
    expect(auth.isBrowser(withKey(key))).toBe(true)
    expect(auth.isLocal({ headers: { authorization: `Bearer ${key}` } } as IncomingMessage)).toBe(false)
    expect(auth.phones.map(phone => phone.name)).toEqual(['iPhone'])
    expect(auth.useCode(auth.newCode())).not.toBe(key)
  })
  test('an old code does not work', () => {
    const auth = newAuth()
    const code = auth.newPhoneCode()
    vi.useFakeTimers({ now: Date.now() + 5 * 60_000 + 1, toFake: ['Date'] })
    expect(auth.useCode(code)).toBeNull()
  })
  test('phones stay after a restart, and a removed phone has no access', () => {
    const path = join(folder, 'restart.json')
    const first = new Auth(path)
    const [one, two] = ['One', 'Two'].map(name => first.useCode(first.newPhoneCode(), name)!)
    const auth = new Auth(path)
    expect(auth.bridgeToken).toBe(first.bridgeToken)
    auth.removePhone(auth.phoneOf(withKey(one!))!.id)
    expect(auth.isBrowser(withKey(one!))).toBe(false)
    expect(new Auth(path).isBrowser(withKey(two!))).toBe(true)
  })
  test('the key file of version 0.3 still works', () => {
    const path = join(folder, 'old.json')
    writeFileSync(path, JSON.stringify({ bridge: 'b', browser: 'c', local: 'd' }))
    const auth = new Auth(path)
    expect(auth.phones).toEqual([])
    expect(auth.isBrowser(withKey('c'))).toBe(true)
    auth.newPhoneCode()
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ bridge: 'b', browser: 'c', local: 'd' })
  })
})

describe.skipIf(process.platform === 'win32')('Tailscale', () => {
  const program = join(import.meta.dirname, '../fake-tailscale.mjs')
  const access = (state: object) => {
    process.env.FAKE_TAILSCALE = join(folder, `tailscale${(files += 1)}.json`)
    writeFileSync(process.env.FAKE_TAILSCALE, JSON.stringify(state))
    return new PhoneAccess(4870, program)
  }
  const address = 'https://pc.example.ts.net:4870'
  test('tells what is missing', async () => {
    expect(await new PhoneAccess(4870, '/no/such/program').read()).toEqual({ step: 'missing', address: '' })
    expect((await access({ isBroken: true }).read()).step).toBe('no-answer')
    expect((await access({ backend: 'NeedsLogin' }).read()).step).toBe('signed-out')
    expect(await access({ backend: 'Stopped' }).read()).toEqual({ step: 'off', address })
    expect(await access({}).read()).toEqual({ step: 'ready', address })
  })
  test('one press turns it on, one press turns it off, and other shared pages stay', async () => {
    const other = { 'pc.example.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } }
    const phone = access({ backend: 'Stopped', web: other })
    expect(await phone.connect()).toEqual({ step: 'on', address })
    expect(await phone.disconnect()).toEqual({ step: 'ready', address })
    expect(JSON.parse(readFileSync(process.env.FAKE_TAILSCALE!, 'utf8')).web).toEqual(other)
  })
  test('shows the link when Tailscale needs a step in the account', async () => {
    await expect(access({ needsSetup: true }).connect()).rejects.toThrow('https://login.tailscale.com/f/serve?node=abc')
  })
})
