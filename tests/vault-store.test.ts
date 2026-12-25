import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'fs'
import { join } from 'path'
import { vaultStore as vault } from '../src/main/vault/vault-store'
import { userData } from './electron-stub'

const login = (service: string): { service: string; username: string; password: string } => ({
  service,
  username: 'u',
  password: 'first-password'
})
const names = (): string[] => vault.listLogins().map((l) => l.service).sort()

test('vault persistence, history, restore and password change', async () => {
  await vault.createVault('password-A')
  await vault.addLogin(login('one'))

  // A lock while a write is queued must not lose it.
  const write = vault.addLogin(login('two'))
  vault.lock()
  await write
  await vault.unlock('password-A')
  assert.deepEqual(names(), ['one', 'two'])

  // Old passwords are kept; editing anything else does not reset the age.
  const id = vault.listLogins().find((l) => l.service === 'one')!.id
  await vault.updateLogin(id, { service: 'one', username: 'u', password: 'first-password', notes: 'n' })
  const before = vault.getLoginsForLocalAnalysis().find((l) => l.id === id)!.updatedAt
  for (let i = 0; i < 7; i++) await vault.updateLoginPassword(id, `next-${i}`)
  assert.deepEqual(vault.getPasswordHistory(id)!.map((h) => h.password), ['next-5', 'next-4', 'next-3', 'next-2', 'next-1'])
  assert(vault.getLoginsForLocalAnalysis().find((l) => l.id === id)!.updatedAt >= before)

  // Today's pre-change copy exists.
  assert(readdirSync(join(userData, 'backups')).some((f) => /^vault-.*\.enc$/.test(f)))

  // Recovery survives a password change.
  await vault.setupRecovery('recovery-pass-1')
  const old = (await vault.getBackupBlobs())!.vaultJson
  await vault.changeMasterPassword('password-A', 'password-B', 'recovery-pass-1')
  await vault.unlockWithRecovery('recovery-pass-1')

  // Restoring an old vault without its keyslot removes the stale one and keeps a way back.
  await vault.addLogin(login('three'))
  await vault.restoreVaultFromBlobs(old, null, 'password-A')
  assert.equal(vault.hasRecovery(), false)
  assert(existsSync(join(userData, 'pre-restore.enc')))
  await vault.restoreVaultFromBackup(join(userData, 'pre-restore.enc'), 'password-B')
  await vault.unlockWithRecovery('recovery-pass-1')
  assert.deepEqual(names(), ['one', 'three', 'two'])

  // Re-importing a key replaces it instead of duplicating it.
  const key = { project: 'p', name: 'K', value: 'v1', envFile: '.env' }
  await vault.addApiKeys([key])
  assert(vault.wouldReplaceApiKey([key]))
  await vault.addApiKeys([{ ...key, value: 'v2' }])
  assert.equal(vault.listApiKeys().length, 1)
  assert.equal(vault.getApiKeyValue(vault.listApiKeys()[0].id), 'v2')

  // Used recovery codes follow the code, not its position.
  const codes = await vault.addRecoveryCode({ service: 's', codes: ['a1b2', 'c3d4'] })
  await vault.setRecoveryCodeUsed(codes.id, 1, true)
  await vault.updateRecoveryCode(codes.id, { service: 's', codes: ['c3d4', 'e5f6'] })
  assert.deepEqual(vault.listRecoveryCodes()[0].usedIndexes, [0])

  // A failed preview fetch keeps the saved thumbnail but still records the link status.
  const bookmark = await vault.addBookmark({ title: 'b', url: 'https://a.test/v' })
  await vault.saveBookmarkPreview(bookmark.id, { title: 'Real', image: 'data:image/png;base64,AA' }, 'ok')
  const kept = await vault.saveBookmarkPreview(bookmark.id, { title: 'Just a moment' }, 'blocked')
  assert.equal(kept?.previewImage, 'data:image/png;base64,AA')
  assert.equal(kept?.previewTitle, 'Real')
  assert.equal(kept?.linkStatus, 'blocked')
  const logo = { image: 'data:image/png;base64,BB' }
  assert.equal((await vault.saveBookmarkPreview(bookmark.id, logo, 'ok', true))?.previewImage, 'data:image/png;base64,AA')
  assert.equal((await vault.saveBookmarkPreview(bookmark.id, logo, 'ok'))?.previewImage, logo.image)

  // X hides most media when logged out, so a refresh that finds none keeps the stored thumbnail.
  const post = await vault.addBookmark({ title: 'x', url: 'https://x.com/u/status/1' })
  await vault.saveBookmarkPreview(post.id, { title: 'Clip', image: 'data:image/png;base64,CC' }, 'ok')
  assert.equal((await vault.saveBookmarkPreview(post.id, { title: 'Clip' }, 'ok', true))?.previewImage, 'data:image/png;base64,CC')
  assert.equal((await vault.saveBookmarkPreview(post.id, { title: 'Clip' }, 'ok'))?.previewImage, 'data:image/png;base64,CC')
})
