import { test } from 'node:test'
import assert from 'node:assert/strict'
import { vaultStore as vault } from '../src/main/vault/vault-store'
import type { QueuedSave } from '../src/main/vault/save-queue'
// @ts-expect-error plain JS extension module
import { saveOrQueue, noteQueueKey, syncQueue, queueStatus, discardQueue } from '../extension/queue.js'

type Reply = Record<string, unknown>

// A fake Chrome whose native host is the real vault code, minus HTTP and Touch ID.
const storage: Record<string, unknown> = {}
const app = { mode: 'open' as 'open' | 'locked' | 'closed', approve: true, prompts: 0, onPrompt: async (): Promise<void> => {} }
let alarm = false

async function host(msg: { type: string; items?: Array<{ id: string }> }): Promise<Reply> {
  if (app.mode === 'closed') return { ok: false, error: 'bridge_unreachable' }
  if (msg.type === 'status') return { ok: true, unlocked: app.mode === 'open' }
  if (app.mode === 'locked') return { ok: false, status: 423, error: 'locked' }
  if (msg.type === 'queueKey') return { ok: true, ...(await vault.getQueuePublicKey()) }
  if (msg.type === 'applyQueue') {
    const { saves, results } = vault.decryptQueuedItems(msg.items!)
    if (saves.length > 0) {
      app.prompts++
      await app.onPrompt()
      if (!app.approve) return { ok: false, error: 'auth_declined' }
      await vault.applyQueuedSaves(saves)
    }
    return { ok: true, results }
  }
  return { ok: false, error: 'auth_declined' }
}

;(globalThis as Record<string, unknown>).chrome = {
  runtime: {
    sendNativeMessage: (_name: string, msg: never, cb: (r: Reply) => void) => void host(msg).then(cb)
  },
  storage: {
    local: {
      get: async (keys: string | string[]) =>
        structuredClone(Object.fromEntries([keys].flat().filter((k) => k in storage).map((k) => [k, storage[k]]))),
      set: async (values: object) => void Object.assign(storage, structuredClone(values)),
      remove: async (keys: string | string[]) => [keys].flat().forEach((k) => delete storage[k])
    }
  },
  alarms: {
    get: async () => (alarm ? {} : undefined),
    create: async () => void (alarm = true),
    clear: async () => void (alarm = false)
  }
}

const HOUR = 3600_000
const save = (host: string, username: string, password: string, queuedAt: number): QueuedSave => ({
  kind: 'login',
  queuedAt,
  service: host,
  username,
  password,
  url: `https://${host}`
})
const on = (host: string) => vault.listLogins().filter((l) => l.url === `https://${host}`)
const passwords = (host: string): Array<string | null> => on(host).map((l) => vault.getLoginPassword(l.id))
const history = (host: string): string[] => (vault.getPasswordHistory(on(host)[0].id) ?? []).map((h) => h.password)

test('applying queued saves', async () => {
  await vault.createVault('password-A')
  const now = Date.now()

  // Two queued changes to one new login: the later one wins, whatever order they arrive in.
  const pair = [save('new.com', 'u', 'second', now - 1000), save('new.com', 'u', 'first', now - 2000)]
  await vault.applyQueuedSaves(pair)
  assert.deepEqual([passwords('new.com'), history('new.com')], [['second'], ['first']])

  // Replaying the batch after a lost reply changes nothing.
  await vault.applyQueuedSaves(pair)
  assert.deepEqual([passwords('new.com'), history('new.com')], [['second'], ['first']])

  // Existing login, older than both queued changes: both apply in order.
  await vault.addLogin({ service: 'old', username: 'U', password: 'p0', url: 'https://old.com' })
  await vault.applyQueuedSaves([save('old.com', 'u', 'p1', Date.now() + 5), save('old.com', 'u', 'p2', Date.now() + 10)])
  assert.deepEqual([passwords('old.com'), history('old.com')], [['p2'], ['p1', 'p0']])

  // The vault password changed after the save was queued: it stays, the queued one goes to history.
  await vault.addLogin({ service: 'c', username: 'u', password: 'newer', url: 'https://conflict.com' })
  const stale = [save('conflict.com', 'u', 'stale', now - HOUR)]
  assert.match(vault.describeQueuedSaves(stale), /keep 1 older password in history saved in Chrome \(conflict\.com\)/)
  await vault.applyQueuedSaves(stale)
  await vault.applyQueuedSaves(stale)
  assert.deepEqual([passwords('conflict.com'), history('conflict.com')], [['newer'], ['stale']])

  // No username: never treated as a password change, and never duplicated by a retry.
  const anonymous = [save('anon.com', '', 'a', now), save('anon.com', '', 'b', now)]
  await vault.applyQueuedSaves(anonymous)
  await vault.applyQueuedSaves(anonymous)
  assert.deepEqual(passwords('anon.com').sort(), ['a', 'b'])

  // Several matches: adds a login rather than guessing which one changed.
  for (const password of ['x', 'y']) await vault.addLogin({ service: 'm', username: 'u', password, url: 'https://many.com' })
  await vault.applyQueuedSaves([save('many.com', 'u', 'z', Date.now() + 5)])
  assert.deepEqual(passwords('many.com').sort(), ['x', 'y', 'z'])

  // Bookmarks are added once.
  const bookmark: QueuedSave = { kind: 'bookmark', queuedAt: now, title: 'T', url: 'https://b.com/x' }
  assert.equal((await vault.applyQueuedSaves([bookmark])).length, 1)
  assert.equal((await vault.applyQueuedSaves([bookmark])).length, 0)
  assert.equal(vault.listBookmarks().length, 1)

  // The prompt names what is approved, and stops at three sites.
  assert.equal(
    vault.describeQueuedSaves([...['w.com', 'x.com', 'y.com', 'z.com'].map((h) => save(h, 'u', 'p', now)), bookmark]),
    'add 4 logins, save 1 bookmark saved in Chrome (w.com, x.com, y.com and 2 more)'
  )

  // Everything above reached the disk.
  vault.lock()
  await vault.unlock('password-A')
  assert.deepEqual(passwords('old.com'), ['p2'])
})

test('extension queue end to end', async () => {
  const login = (password: string, host = 'shop.com'): object => ({
    service: host,
    username: 'me',
    password,
    url: `https://${host}`
  })

  // Never connected: refuses, and stores nothing.
  app.mode = 'closed'
  assert.equal((await saveOrQueue('saveLogin', login('s3cret-one'))).error, 'no_queue_key')
  assert.equal(storage.saveQueue, undefined)

  // The key is created on first use, and a vault that has one keeps it.
  app.mode = 'open'
  assert.equal(vault.queueKeyId, null)
  await noteQueueKey({ ok: true, queueKeyId: null })
  const keyId = vault.queueKeyId
  assert(keyId)
  vault.lock()
  await vault.unlock('password-A')
  assert.equal(vault.queueKeyId, keyId)

  // Closed and locked both queue, with nothing readable in Chrome storage.
  app.mode = 'closed'
  assert.equal((await saveOrQueue('saveLogin', login('s3cret-one'))).queued, true)
  app.mode = 'locked'
  assert.equal((await saveOrQueue('saveBookmark', { title: 'Ünï', url: 'https://read.me/later' })).queued, true)
  assert.doesNotMatch(JSON.stringify(storage), /s3cret|shop\.com|read\.me|"me"/)
  assert.equal(alarm, true)
  await syncQueue()
  assert.equal(app.prompts, 0)

  // Declining keeps the items and stops the automatic retries.
  app.mode = 'open'
  app.approve = false
  assert.equal((await syncQueue()).error, 'auth_declined')
  await syncQueue()
  assert.equal(app.prompts, 1)
  assert.equal(alarm, false)
  assert.deepEqual(await queueStatus(), { ok: true, waiting: 2, unreadable: 0, paused: true })

  // A declined live save is not queued.
  assert.equal((await saveOrQueue('saveLogin', login('nope'))).error, 'auth_declined')
  assert.equal((await queueStatus()).waiting, 2)

  // Sync asks once for the batch. A save that arrives meanwhile is kept.
  app.approve = true
  app.onPrompt = async () => {
    app.mode = 'closed'
    await saveOrQueue('saveLogin', login('s3cret-two', 'late.com'))
    app.mode = 'open'
  }
  assert.equal((await syncQueue(true)).ok, true)
  app.onPrompt = async () => {}
  assert.equal(app.prompts, 2)
  assert.deepEqual(passwords('shop.com'), ['s3cret-one'])
  assert(vault.hasBookmarkUrl('https://read.me/later'))
  assert.deepEqual(await queueStatus(), { ok: true, waiting: 1, unreadable: 0, paused: false })
  await syncQueue()
  assert.deepEqual(passwords('late.com'), ['s3cret-two'])
  assert.equal(alarm, false)

  // A damaged item is reported and kept, without blocking the others or prompting on its own.
  app.mode = 'closed'
  await saveOrQueue('saveLogin', login('a', 'damaged.com'))
  await saveOrQueue('saveLogin', login('b', 'fine.com'))
  ;(storage.saveQueue as Array<{ data: string }>)[0].data = 'AAAA'
  app.mode = 'open'
  await syncQueue()
  assert.deepEqual(passwords('fine.com'), ['b'])
  assert.deepEqual(await queueStatus(), { ok: true, waiting: 0, unreadable: 1, paused: false })
  const prompts = app.prompts
  await syncQueue(true)
  assert.equal(app.prompts, prompts)
  await discardQueue()
  assert.equal((await queueStatus()).unreadable, 0)

  // Limits refuse out loud.
  app.mode = 'closed'
  assert.equal((await saveOrQueue('saveLogin', login('x'.repeat(7000)))).error, 'too_large')
  storage.saveQueue = Array.from({ length: 100 }, (_, i) => ({ id: String(i) }))
  assert.equal((await saveOrQueue('saveLogin', login('x'))).error, 'queue_full')
})
