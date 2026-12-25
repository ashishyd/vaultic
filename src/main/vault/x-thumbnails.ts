import { BrowserWindow, BrowserView, ipcMain, session } from 'electron'
import { randomUUID } from 'crypto'
import { TOOLBAR_HEIGHT, toolbarHtml } from './interactive-preview'
import { fetchImageAsDataUrl } from './link-preview'
import { twitterThumbScript, xPostId } from './rendered-page'
import { vaultStore } from './vault-store'

const LOGIN_URL = 'https://x.com/i/flow/login'
// Persisted so signing in to X survives between runs and app restarts — this is Vaultic's own
// browsing session, stored the way any browser stores one, never read from another app.
const SESSION_PARTITION = 'persist:vaultic-x'
const POST_TIMEOUT_MS = 12000
const POLL_MS = 500
// Unhurried on purpose: this browses with the user's own account.
const PAUSE_MS = 2500
// Deleted posts miss one at a time; a run of misses means signed out, rate limited or hidden media.
const MAX_MISSES_IN_A_ROW = 8

export interface XThumbnailResult {
  saved: number
  /** IDs of bookmarks whose post X says no longer exists. */
  removed: string[]
  total: number
  stopped?: 'closed' | 'misses' | 'failed'
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** X serves any size of a still by name; medium (up to 1200px) keeps the vault file reasonable. */
function mediumSize(poster: string): string {
  const url = new URL(poster)
  url.searchParams.set('name', 'medium')
  return url.toString()
}

let open = false
let running = false

/** True from Start until the run ends. Waiting at the sign-in page does not count. */
export function isXRunActive(): boolean {
  return running
}

/** Clears the saved X session, so the next run asks you to sign in again. */
export async function signOutOfX(): Promise<void> {
  await session.fromPartition(SESSION_PARTITION).clearStorageData()
}

/**
 * Opens a visible X window for the user to sign in to, then visits each post with that
 * session and hands its video still (or a frame of the video) to `onImage`, or the bookmark
 * to `onGone` when X says the post no longer exists. X shows many
 * posts to signed-in accounts only, so the logged-out fetch in link-preview.ts can't see
 * them. The login lives on an in-memory partition and is wiped when the window closes;
 * Vaultic never reads what is typed there. Null when such a window is already open.
 */
export async function collectXThumbnails(
  items: Array<{ id: string; url: string }>,
  onImage: (id: string, image: string) => Promise<void>,
  onGone: (id: string) => Promise<void>
): Promise<XThumbnailResult | null> {
  if (open) return null
  open = true
  const channel = `vaultic-x-${randomUUID()}`
  // One real session, reused run to run and restart to restart — not the fresh one-off
  // partition every other capture window here uses, which is why X asked for a sign-in each time.
  const ses = session.fromPartition(SESSION_PARTITION)
  const win = new BrowserWindow({
    width: 1100,
    height: 820,
    minWidth: 500,
    minHeight: 400,
    title: 'X video thumbnails',
    autoHideMenuBar: true,
    webPreferences: { nodeIntegration: true, contextIsolation: false }
  })
  const view = new BrowserView({
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, backgroundThrottling: false }
  })
  const contents = view.webContents
  let started = false
  let closed = false

  function layout(): void {
    const [w, h] = win.getContentSize()
    view.setBounds({ x: 0, y: TOOLBAR_HEIGHT, width: w, height: Math.max(0, h - TOOLBAR_HEIGHT) })
  }

  function setStatus(text: string): void {
    if (closed) return
    win.webContents
      .executeJavaScript(`document.getElementById('status').textContent = ${JSON.stringify(text)}`)
      .catch(() => {})
  }

  async function findThumbnail(postId: string): Promise<{ image?: string; gone?: boolean }> {
    void contents.loadURL(`https://x.com/i/status/${postId}`).catch(() => {})
    const deadline = Date.now() + POST_TIMEOUT_MS
    let goneSeen = 0
    while (!closed && Date.now() < deadline) {
      await sleep(POLL_MS)
      try {
        const found = (await Promise.race([
          contents.executeJavaScript(twitterThumbScript(postId)),
          sleep(POLL_MS * 10).then(() => null)
        ])) as { poster?: string; image?: string; gone?: boolean } | null
        if (found?.image) return { image: found.image }
        if (found?.poster) {
          const image =
            (await fetchImageAsDataUrl(mediumSize(found.poster))) ?? (await fetchImageAsDataUrl(found.poster))
          return { image }
        }
        // Twice in a row, so a half-loaded thread can't get a bookmark removed.
        goneSeen = found?.gone ? goneSeen + 1 : 0
        if (goneSeen >= 2) return { gone: true }
      } catch {
        // mid-navigation — try again
      }
    }
    return {}
  }

  try {
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    ses.on('will-download', (e) => e.preventDefault())
    contents.setAudioMuted(true)
    // Sign-in may open a popup (Google, Apple); nothing should once the run has started.
    contents.setWindowOpenHandler(() => ({ action: started ? 'deny' : 'allow' }))
    win.setBrowserView(view)
    layout()
    win.on('resize', layout)

    const start = new Promise<void>((resolve) => {
      win.on('closed', () => {
        closed = true
        resolve()
      })
      ipcMain.on(channel, (_e, action: string) => {
        if (action === 'capture') resolve()
        else if (!win.isDestroyed()) win.close()
      })
    })
    void win.loadURL(
      `data:text/html,${encodeURIComponent(toolbarHtml(channel, 'Sign in to X below, then:', 'Start', 'Close'))}`
    )
    void contents.loadURL(LOGIN_URL).catch(() => {})
    await start
    started = true
    running = true

    let saved = 0
    let misses = 0
    const removed: string[] = []
    for (const [i, item] of items.entries()) {
      if (closed) return { saved, removed, total: items.length, stopped: 'closed' }
      // Screen lock, sleep or "Lock vault" still lock; don't keep browsing afterwards.
      if (!vaultStore.isUnlocked) return { saved, removed, total: items.length, stopped: 'failed' }
      setStatus(`Post ${i + 1} of ${items.length}, ${saved} saved, ${removed.length} removed. Close to stop.`)
      const postId = xPostId(item.url)
      const { image, gone } = postId ? await findThumbnail(postId) : {}
      try {
        if (image) {
          await onImage(item.id, image)
          saved++
        } else if (gone) {
          await onGone(item.id)
          removed.push(item.id)
        }
      } catch {
        // The vault locked itself meanwhile, or the file could not be written.
        return { saved, removed, total: items.length, stopped: 'failed' }
      }
      if (image || gone) {
        misses = 0
      } else if (!closed && ++misses >= MAX_MISSES_IN_A_ROW) {
        return { saved, removed, total: items.length, stopped: 'misses' }
      }
      if (!closed) await sleep(PAUSE_MS)
    }
    return { saved, removed, total: items.length }
  } finally {
    open = false
    running = false
    ipcMain.removeAllListeners(channel)
    if (!win.isDestroyed()) win.close()
    if (!contents.isDestroyed()) contents.close()
  }
}
