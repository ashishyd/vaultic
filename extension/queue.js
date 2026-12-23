/**
 * Saves made while Vaultic is closed or locked wait here until it can take them.
 * Items are encrypted to a key whose private half lives in the vault: this extension can add but never read.
 */
import { vaultRequest } from './bridge.js'

const ALARM = 'vaultic-sync'
// Together these keep a full queue under the bridge's 1 MB body limit, so a sync is always one request and one prompt.
const MAX_ITEMS = 100
const MAX_ITEM_BYTES = 6000

let chain = Promise.resolve()
let syncing = null

/** Serializes read-change-write so a save that arrives during a sync isn't lost. */
function changeQueue(change) {
  const next = chain.then(async () => {
    const { saveQueue = [] } = await chrome.storage.local.get('saveQueue')
    const updated = change(saveQueue)
    if (updated) await chrome.storage.local.set({ saveQueue: updated })
  })
  chain = next.catch(() => {})
  return next
}

export async function queueStatus() {
  const { saveQueue = [], syncPaused = false } = await chrome.storage.local.get(['saveQueue', 'syncPaused'])
  const unreadable = saveQueue.filter((i) => i.unreadable).length
  return { ok: true, waiting: saveQueue.length - unreadable, unreadable, paused: syncPaused }
}

/** The alarm exists only while there is something to sync without being asked. */
export async function updateAlarm() {
  const { waiting, paused } = await queueStatus()
  if (waiting === 0 || paused) await chrome.alarms.clear(ALARM)
  else if (!(await chrome.alarms.get(ALARM))) await chrome.alarms.create(ALARM, { periodInMinutes: 1 })
}

/** Login lookups carry the vault's current key id; fetch the key when ours is missing or from another vault. */
export async function noteQueueKey(result) {
  if (!result?.ok || !('queueKeyId' in result)) return
  const { queueKey } = await chrome.storage.local.get('queueKey')
  if (queueKey && queueKey.id === result.queueKeyId) return
  const fetched = await vaultRequest('queueKey')
  if (fetched?.ok && fetched.publicKey) {
    await chrome.storage.local.set({ queueKey: { id: fetched.id, publicKey: fetched.publicKey } })
  }
}

function toBase64(buffer) {
  return btoa(Array.from(new Uint8Array(buffer), (b) => String.fromCharCode(b)).join(''))
}

async function encryptItem(plain, queueKey) {
  const spki = Uint8Array.from(atob(queueKey.publicKey), (c) => c.charCodeAt(0))
  const rsa = await crypto.subtle.importKey('spki', spki, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt'])
  const rawKey = crypto.getRandomValues(new Uint8Array(32))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const aes = await crypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['encrypt'])
  return {
    id: crypto.randomUUID(),
    keyId: queueKey.id,
    wrappedKey: toBase64(await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, rsa, rawKey)),
    iv: toBase64(iv),
    data: toBase64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, plain))
  }
}

function toQueuedSave(type, payload) {
  const queuedAt = Date.now()
  if (type === 'saveLogin') {
    const { service, username, password, url } = payload
    return { kind: 'login', queuedAt, service, username, password, url }
  }
  const { title, url, description, imageUrl } = payload
  return {
    kind: 'bookmark',
    queuedAt,
    title: title?.slice(0, 200),
    url,
    description: description?.slice(0, 300),
    // A page can inline its whole preview image as a data: URL; losing the preview beats refusing the save.
    imageUrl: imageUrl && imageUrl.length <= 2000 ? imageUrl : undefined
  }
}

async function enqueue(type, payload) {
  const { queueKey } = await chrome.storage.local.get('queueKey')
  if (!queueKey) {
    return { ok: false, error: 'no_queue_key', message: 'Not saved. Open and unlock Vaultic once to turn on offline saving' }
  }
  const plain = new TextEncoder().encode(JSON.stringify(toQueuedSave(type, payload)))
  if (plain.length > MAX_ITEM_BYTES) {
    return { ok: false, error: 'too_large', message: 'Not saved. Too large to keep in Chrome, so open Vaultic and try again' }
  }
  let full = false
  try {
    const item = await encryptItem(plain, queueKey)
    await changeQueue((queue) => {
      full = queue.length >= MAX_ITEMS
      return full ? null : [...queue, item]
    })
  } catch {
    return { ok: false, error: 'queue_failed', message: 'Not saved. Chrome could not store it, so open Vaultic and try again' }
  }
  if (full) {
    return { ok: false, error: 'queue_full', message: `Not saved. ${MAX_ITEMS} saves are already waiting, so open Vaultic to sync them` }
  }
  await updateAlarm()
  const { paused } = await queueStatus()
  return {
    ok: true,
    queued: true,
    message: paused
      ? 'Saved in Chrome. Click Sync in the Vaultic popup to add it'
      : 'Saved in Chrome. Vaultic will add it when unlocked'
  }
}

/** Saves now when Vaultic can take it, otherwise queues. A declined Touch ID is an answer, not an outage. */
export async function saveOrQueue(type, payload) {
  const result = await vaultRequest(type, payload)
  if (result?.ok || (result?.error !== 'bridge_unreachable' && result?.error !== 'locked')) return result
  return enqueue(type, payload)
}

export function syncQueue(manual = false) {
  syncing ??= runSync(manual).finally(() => {
    syncing = null
  })
  return syncing
}

async function runSync(manual) {
  const { saveQueue = [], syncPaused } = await chrome.storage.local.get(['saveQueue', 'syncPaused'])
  // Unreadable items are retried only by hand: the right vault may have been restored since.
  const items = manual ? saveQueue : saveQueue.filter((i) => !i.unreadable)
  if (items.length === 0 || (syncPaused && !manual)) return { ok: true }

  const status = await vaultRequest('status')
  if (!status?.ok || !status.unlocked) {
    return { ok: false, error: status?.ok ? 'locked' : status?.error || 'bridge_unreachable' }
  }

  // Paused first: if Chrome kills this worker while Touch ID is open, the next alarm must not prompt again.
  await chrome.storage.local.set({ syncPaused: true })
  const result = await vaultRequest('applyQueue', {
    items: items.map(({ id, keyId, wrappedKey, iv, data }) => ({ id, keyId, wrappedKey, iv, data }))
  })
  if (result?.ok && Array.isArray(result.results)) {
    const outcome = new Map(result.results.map((r) => [r.id, r.status]))
    await changeQueue((queue) =>
      queue
        .filter((i) => outcome.get(i.id) !== 'applied')
        .map((i) => (outcome.get(i.id) === 'unreadable' ? { ...i, unreadable: true } : i))
    )
    await chrome.storage.local.set({ syncPaused: false })
  } else if (result?.error === 'locked' || result?.error === 'bridge_unreachable') {
    // Vaultic went away rather than the user saying no, so try again once it is back.
    await chrome.storage.local.set({ syncPaused: false })
  }
  await updateAlarm()
  return result
}

export async function discardQueue() {
  await changeQueue(() => [])
  await chrome.storage.local.set({ syncPaused: false })
  await updateAlarm()
  return { ok: true }
}
