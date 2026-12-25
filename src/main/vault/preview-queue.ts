import { BrowserWindow } from 'electron'
import { fetchLinkPreview } from './link-preview'
import { vaultStore } from './vault-store'

const CONCURRENCY = 3
const BROADCAST_DEBOUNCE_MS = 400

interface QueueItem {
  id: string
  url: string
  /** The bookmark's current title — used only as a last-resort same-site search query. */
  title?: string
  /** When true, a newly found thumbnail replaces one already stored. */
  replaceImage?: boolean
}

let active = 0
const queue: QueueItem[] = []
let broadcastTimer: ReturnType<typeof setTimeout> | null = null

function sendToWindows(channel: string): void {
  for (const w of BrowserWindow.getAllWindows()) {
    w.webContents.send(channel)
  }
}

/** Tells open windows to re-list bookmarks; coalesced so a big backfill doesn't spam IPC. */
export function scheduleBroadcast(): void {
  if (broadcastTimer) return
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null
    sendToWindows('vault:bookmarksUpdated')
    // Only after the queue is idle — the renderer uses this to offer Keep/Remove
    // for X posts that 404'd during this fetch wave.
    if (active === 0 && queue.length === 0) sendToWindows('vault:previewsSettled')
  }, BROADCAST_DEBOUNCE_MS)
}

async function runOne(item: QueueItem): Promise<void> {
  active++
  try {
    const { preview, status } = await fetchLinkPreview(item.url, item.title)
    // Always record the attempt (even an empty one) so a page with no metadata
    // (no og:image/description/title) isn't re-fetched forever on every session.
    await vaultStore.saveBookmarkPreview(item.id, preview ?? {}, status, !item.replaceImage)
    scheduleBroadcast()
  } catch {
    // best-effort background enrichment — never surfaces an error to the user
  } finally {
    active--
    pump()
    if (active === 0 && queue.length === 0) scheduleBroadcast()
  }
}

function pump(): void {
  while (active < CONCURRENCY && queue.length > 0) {
    const item = queue.shift()
    if (item) void runOne(item)
  }
}

export function queuePreviewFetch(id: string, url: string, title?: string, replaceImage = false): void {
  if (!/^https?:\/\//i.test(url)) return
  queue.push({ id, url, title, replaceImage })
  pump()
}

export function queuePreviewFetches(
  items: Array<{ id: string; url: string; title?: string }>,
  replaceImage = false
): void {
  for (const item of items) queuePreviewFetch(item.id, item.url, item.title, replaceImage)
}
