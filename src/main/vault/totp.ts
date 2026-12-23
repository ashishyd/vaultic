import { createHmac } from 'crypto'

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

/** Decode a base32 secret (RFC 4648), ignoring spaces and padding. */
export function decodeBase32(secret: string): Buffer {
  const cleaned = secret.toUpperCase().replace(/[^A-Z2-7]/g, '')
  let bits = ''
  for (const ch of cleaned) {
    const val = BASE32_ALPHABET.indexOf(ch)
    if (val === -1) continue
    bits += val.toString(2).padStart(5, '0')
  }
  const bytes: number[] = []
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8), 2))
  }
  return Buffer.from(bytes)
}

interface TotpParams {
  secret: string
  algorithm: 'sha1' | 'sha256' | 'sha512'
  digits: number
  period: number
}

function parseOtpauth(input: string): TotpParams | null {
  try {
    const q = new URL(input).searchParams
    const secret = q.get('secret')?.replace(/\s+/g, '').toUpperCase()
    if (!secret) return null
    const algorithm = (q.get('algorithm') ?? 'sha1').toLowerCase()
    const digits = Number(q.get('digits') ?? 6)
    const period = Number(q.get('period') ?? 30)
    if (algorithm !== 'sha1' && algorithm !== 'sha256' && algorithm !== 'sha512') return null
    if (!Number.isInteger(digits) || digits < 6 || digits > 8) return null
    if (!Number.isInteger(period) || period < 1) return null
    return { secret, algorithm, digits, period }
  } catch {
    return null
  }
}

/**
 * Returns what to store: the bare base32 secret, or a canonical otpauth:// URI when the site uses
 * a non-default algorithm, digit count or period.
 */
export function normalizeTotpSecret(input: string): string | null {
  const trimmed = input.trim()
  if (!trimmed) return null
  if (trimmed.toLowerCase().startsWith('otpauth://')) {
    const p = parseOtpauth(trimmed)
    if (!p) return null
    if (p.algorithm === 'sha1' && p.digits === 6 && p.period === 30) return p.secret
    return `otpauth://totp/?secret=${p.secret}&algorithm=${p.algorithm.toUpperCase()}&digits=${p.digits}&period=${p.period}`
  }
  const cleaned = trimmed.replace(/\s+/g, '').toUpperCase()
  if (!/^[A-Z2-7]+=*$/.test(cleaned)) return null
  return cleaned.replace(/=+$/, '')
}

export function generateTotpCode(stored: string, nowMs = Date.now()): { code: string; remainingSeconds: number } {
  const params = stored.startsWith('otpauth://')
    ? parseOtpauth(stored)
    : ({ secret: stored, algorithm: 'sha1', digits: 6, period: 30 } as const)
  const key = params ? decodeBase32(params.secret) : Buffer.alloc(0)
  if (!params || key.length === 0) throw new Error('Invalid TOTP secret')
  const { algorithm, digits, period } = params
  const counter = Math.floor(nowMs / 1000 / period)
  const remainingSeconds = period - (Math.floor(nowMs / 1000) % period)

  const buf = Buffer.alloc(8)
  buf.writeUInt32BE(Math.floor(counter / 0x100000000), 0)
  buf.writeUInt32BE(counter & 0xffffffff, 4)

  const hmac = createHmac(algorithm, key).update(buf).digest()
  const offset = hmac[hmac.length - 1] & 0x0f
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff)
  const code = (binary % 10 ** digits).toString().padStart(digits, '0')
  return { code, remainingSeconds }
}
