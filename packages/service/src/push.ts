import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from 'node:crypto'

/** Where the browser of a phone wants its messages. The browser makes these values. */
export type PushTarget = { endpoint: string; keys: { p256dh: string; auth: string } }
export type PushKeys = { publicKey: string; privateKey: string }
export type PushMessage = { title: string; body: string; cardId: string }
export type PushResult = 'sent' | 'gone' | 'failed'

const curve = 'prime256v1'
const contact = 'https://github.com/Ofear/agent-control-center'
const decode = (text: string) => Buffer.from(text, 'base64url')
const derive = (key: Buffer, salt: Buffer, info: Buffer | string, length: number) => Buffer.from(hkdfSync('sha256', key, salt, info, length))

export function makePushKeys(): PushKeys {
  const pair = createECDH(curve)
  pair.generateKeys()
  return { publicKey: pair.getPublicKey('base64url'), privateKey: pair.getPrivateKey('base64url') }
}

/** Only the phone can read the result, not the push service between them. The steps are from RFC 8291. */
export function encrypt(text: string, target: PushTarget, salt = randomBytes(16), sender = makePushKeys()): Buffer {
  const phoneKey = decode(target.keys.p256dh)
  const senderKey = decode(sender.publicKey)
  const pair = createECDH(curve)
  pair.setPrivateKey(decode(sender.privateKey))
  const shared = derive(pair.computeSecret(phoneKey), decode(target.keys.auth), Buffer.concat([Buffer.from('WebPush: info\0'), phoneKey, senderKey]), 32)
  const cipher = createCipheriv('aes-128-gcm', derive(shared, salt, 'Content-Encoding: aes128gcm\0', 16), derive(shared, salt, 'Content-Encoding: nonce\0', 12))
  const recordSize = Buffer.alloc(4)
  recordSize.writeUInt32BE(4096)
  const endMark = Buffer.from([2])
  return Buffer.concat([salt, recordSize, Buffer.from([senderKey.length]), senderKey, cipher.update(Buffer.concat([Buffer.from(text), endMark])), cipher.final(), cipher.getAuthTag()])
}

/** Tells the push service who sends. The steps are from RFC 8292. */
export function signFor(endpoint: string, keys: PushKeys, now = Date.now()): string {
  const point = decode(keys.publicKey)
  const key = createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url'), d: keys.privateKey } })
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const text = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: contact })}`
  return `vapid t=${text}.${sign('sha256', Buffer.from(text), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}, k=${keys.publicKey}`
}

export async function sendPush(target: PushTarget, keys: PushKeys, message: PushMessage): Promise<PushResult> {
  const headers = { authorization: signFor(target.endpoint, keys), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '3600', urgency: 'high' }
  const body = new Uint8Array(encrypt(JSON.stringify(message), target))
  const status = await fetch(target.endpoint, { method: 'POST', headers, body, signal: AbortSignal.timeout(15_000) }).then(response => response.status, () => 0)
  if (status === 404 || status === 410) return 'gone'
  return status >= 200 && status < 300 ? 'sent' : 'failed'
}
