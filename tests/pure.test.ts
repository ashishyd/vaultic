import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { loginsToCsv, parseLoginsCsvFile } from '../src/main/vault/csv'
import { hostnameOf, hostsMatch } from '../src/main/vault/url-match'
import { generateTotpCode, normalizeTotpSecret } from '../src/main/vault/totp'
import { scorePassword } from '../src/main/vault/password-strength'
import { parseEnvContent } from '../src/main/vault/scanner'
import { userData } from './electron-stub'

test('CSV keeps spaces, quotes and multi-line notes, and never drops rows silently', async () => {
  const file = join(userData, 'x.csv')
  writeFileSync(file, loginsToCsv([{ service: 'A', username: 'a', password: ' p"q, ', notes: 'one\ntwo' }]))
  const [row] = await parseLoginsCsvFile(file)
  assert.equal(row.password, ' p"q, ')
  assert.equal(row.notes, 'one\ntwo')
  writeFileSync(file, 'name,url,username,password\nA,,a,ab"cd\nB,,b,pw\n')
  assert.equal((await parseLoginsCsvFile(file)).length, 2)
  writeFileSync(file, 'name,url,username,password\nA,,a,"open\nB,,b,pw\n')
  await assert.rejects(parseLoginsCsvFile(file))
})

test('URL matching', () => {
  assert.equal(hostnameOf('github.com/login'), 'github.com')
  assert.equal(hostnameOf('localhost:3000'), 'localhost')
  assert.equal(hostnameOf('com'), null)
  assert.equal(hostnameOf('My bank'), null)
  assert(hostsMatch('gist.github.com', 'github.com'))
  assert(!hostsMatch('github.evil.com', 'github.com'))
})

test('TOTP matches the RFC 6238 vectors, including non-default settings', () => {
  // RFC 6238 appendix B, T = 59 s.
  const sha1 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
  const sha256 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA'
  const uri = (secret: string, algorithm: string): string =>
    normalizeTotpSecret(`otpauth://totp/x?secret=${secret}&digits=8&algorithm=${algorithm}`)!
  assert.equal(generateTotpCode(uri(sha1, 'SHA1'), 59_000).code, '94287082')
  assert.equal(generateTotpCode(uri(sha256, 'SHA256'), 59_000).code, '46119246')
  assert.equal(generateTotpCode(sha1, 59_000).code, '287082')
  assert.equal(normalizeTotpSecret(`otpauth://totp/x?secret=${sha1}`), sha1)
})

test('strength and .env parsing', () => {
  assert.equal(scorePassword('Password2024!!'), 'weak')
  assert.equal(scorePassword('Aaaaaaaaaaaa1!'), 'weak')
  assert.equal(scorePassword('qzjxkvbwpfmhgydnculrtoeaisqzjxkvbwpfmhgy'), 'strong')
  assert.equal(scorePassword('k7#Qm2!vXp9@Lr4z'), 'strong')
  assert.deepEqual(parseEnvContent('A=abc # note\nB="x # y" # note\nC=a#b'), [
    { name: 'A', value: 'abc' },
    { name: 'B', value: 'x # y' },
    { name: 'C', value: 'a#b' }
  ])
})
