import { constants, createDecipheriv, createPrivateKey, generateKeyPair, privateDecrypt, randomUUID } from 'crypto'
import { promisify } from 'util'

/** Saves the Chrome extension made while Vaultic was closed or locked. Chrome only ever holds the public key. */

export interface QueueKey {
  id: string
  /** SPKI DER, base64. */
  publicKey: string
  /** PKCS8 DER, base64. Never leaves the main process. */
  privateKey: string
}

export interface QueuedLogin {
  kind: 'login'
  queuedAt: number
  service: string
  username: string
  password: string
  url?: string
}

export interface QueuedBookmark {
  kind: 'bookmark'
  queuedAt: number
  title: string
  url: string
  description?: string
  imageUrl?: string
}

export type QueuedSave = QueuedLogin | QueuedBookmark

const GCM_TAG_BYTES = 16

export async function generateQueueKey(): Promise<QueueKey> {
  const { publicKey, privateKey } = await promisify(generateKeyPair)('rsa', {
    modulusLength: 3072,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'der' }
  })
  return { id: randomUUID(), publicKey: publicKey.toString('base64'), privateKey: privateKey.toString('base64') }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** Decrypts and validates one item. Null when it is damaged, malformed or made for another vault's key. */
export function decryptQueuedItem(item: unknown, key: QueueKey): QueuedSave | null {
  try {
    const { keyId, wrappedKey, iv, data } = item as Record<string, string>
    if (keyId !== key.id) return null
    const aesKey = privateDecrypt(
      {
        key: createPrivateKey({ key: Buffer.from(key.privateKey, 'base64'), format: 'der', type: 'pkcs8' }),
        padding: constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256'
      },
      Buffer.from(wrappedKey, 'base64')
    )
    // WebCrypto appends the tag to the ciphertext.
    const sealed = Buffer.from(data, 'base64')
    const decipher = createDecipheriv('aes-256-gcm', aesKey, Buffer.from(iv, 'base64'), { authTagLength: GCM_TAG_BYTES })
    decipher.setAuthTag(sealed.subarray(-GCM_TAG_BYTES))
    const plain = Buffer.concat([decipher.update(sealed.subarray(0, -GCM_TAG_BYTES)), decipher.final()])
    return parseSave(JSON.parse(plain.toString('utf8')))
  } catch {
    return null
  }
}

function parseSave(raw: Record<string, unknown>): QueuedSave | null {
  if (typeof raw.queuedAt !== 'number' || !Number.isFinite(raw.queuedAt)) return null
  const queuedAt = raw.queuedAt
  const url = text(raw.url)
  if (raw.kind === 'login') {
    if (typeof raw.password !== 'string' || !raw.password || (!text(raw.service) && !url)) return null
    return {
      kind: 'login',
      queuedAt,
      service: text(raw.service),
      username: text(raw.username),
      password: raw.password,
      url: url || undefined
    }
  }
  if (raw.kind === 'bookmark') {
    if (!/^https?:\/\//i.test(url)) return null
    return {
      kind: 'bookmark',
      queuedAt,
      title: text(raw.title).slice(0, 200),
      url,
      description: text(raw.description).slice(0, 300) || undefined,
      imageUrl: text(raw.imageUrl) || undefined
    }
  }
  return null
}
