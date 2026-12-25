import { session, WebContentsView, type Session } from 'electron'

// No "persist:" prefix => in memory only, same as ephemeral-fetch.ts.
const PARTITION = 'preview-render'
const LOAD_TIMEOUT_MS = 20000
const POLL_MS = 500
const MAX_HTML_CHARS = 2_000_000
// Loopback, private and link-local hosts. A page rendered here runs its own scripts, so
// it must not be able to reach the Vaultic bridge or anything else on the local network.
// shortcut: matches host names only, so a public name that resolves to a private address
// gets through; resolve before allowing if that ever matters.
const LOCAL_HOST =
  /^(localhost|.*\.localhost|.*\.local|0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[)/i

const READ_PAGE = `({
  ready: !!document.querySelector('meta[property="og:image"], meta[name="twitter:image"], video[poster]'),
  html: document.documentElement.outerHTML.slice(0, ${MAX_HTML_CHARS})
})`

let renderSession: Session | null = null
let queue: Promise<unknown> = Promise.resolve()

function getRenderSession(): Session {
  if (!renderSession) {
    renderSession = session.fromPartition(PARTITION, { cache: false })
    renderSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    renderSession.on('will-download', (e) => e.preventDefault())
    renderSession.webRequest.onBeforeRequest((details, callback) => {
      let cancel = true
      try {
        cancel = LOCAL_HOST.test(new URL(details.url).hostname)
      } catch {
        // unparseable URL — leave it cancelled
      }
      callback({ cancel })
    })
  }
  return renderSession
}

async function render(url: string): Promise<string | null> {
  const ses = getRenderSession()
  // A view that is never attached to a window: nothing can be shown on screen, and it is
  // invisible to the tray and activate handlers that walk BrowserWindow.getAllWindows().
  const view = new WebContentsView({
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, backgroundThrottling: false }
  })
  const contents = view.webContents
  try {
    contents.setAudioMuted(true)
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    try {
      if (/(^|\.)(twitter\.com|x\.com)$/i.test(new URL(url).hostname)) {
        contents.setUserAgent('Twitterbot/1.0')
      }
    } catch {
      /* ignore */
    }
    const deadline = Date.now() + LOAD_TIMEOUT_MS
    // Not awaited: many pages never finish loading, long after the tags we want are there.
    void contents.loadURL(url).catch(() => {})
    let html: string | null = null
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS))
      try {
        const page = (await Promise.race([
          contents.executeJavaScript(READ_PAGE),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), POLL_MS * 4))
        ])) as { ready: boolean; html: string } | null
        if (!page) continue
        html = page.html
        if (page.ready) break
      } catch {
        // mid-navigation — try again
      }
    }
    return html
  } finally {
    contents.close()
    await ses.clearStorageData()
  }
}

/** The page's HTML after its scripts have run, one page at a time. Null when it can't be rendered. */
export function renderPageHtml(url: string): Promise<string | null> {
  const result = queue.then(() => render(url)).catch(() => null)
  queue = result
  return result
}

/** The numeric post ID in an X/Twitter link, or null for profiles, searches and other sites. */
export function xPostId(url: string): string | null {
  try {
    const { hostname, pathname } = new URL(url)
    if (!/(^|\.)(twitter\.com|x\.com)$/i.test(hostname)) return null
    return /\/status(?:es)?\/(\d+)/.exec(pathname)?.[1] ?? null
  } catch {
    return null
  }
}

// X's wording for a post that is really gone. Deliberately not "unavailable", "limits who can
// view", age-restricted or the signed-out "may be private, deleted": those can still be opened.
export const X_POST_GONE =
  /this page doesn[’']t exist|this (?:post|tweet) (?:was deleted|is no longer available|is from a suspended account|is from an account that no longer exists)/i

/**
 * Finds one post's own still, or draws a frame when its video has no poster. Scoped to the
 * article that links to `postId`: the page also lists replies and other people's posts.
 */
export function twitterThumbScript(postId: string): string {
  return `(async () => {
  const junk = /profile_images|default_profile|jf\\.x\\.com|abs\\.twimg\\.com/i
  const posterOf = (value) => (value && !junk.test(value) ? value : null)
  const post = [...document.querySelectorAll('article')].find((article) =>
    [...article.querySelectorAll('a[href*="/status/"]')].some((a) => a.pathname.split('/').includes('${postId}'))
  )
  if (!post) {
    // Only trusted signed in; signed out X shows the same vague page for private and deleted posts.
    const signedIn = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]')
    const column = document.querySelector('[data-testid="primaryColumn"]')
    return { gone: !!signedIn && !!column && ${X_POST_GONE}.test(column.innerText) }
  }
  const img = post.querySelector(
    'img[src*="video_thumb"], img[src*="amplify_video_thumb"], img[src*="tweet_video_thumb"], img[src*="/media/"]'
  )
  const video = post.querySelector('video')
  const poster = posterOf(video && video.getAttribute('poster')) || posterOf(img && (img.currentSrc || img.src))
  if (poster) return { poster: poster }
  if (!video) return {}
  if (video.readyState < 2) {
    await new Promise((resolve) => {
      const done = () => resolve(null)
      video.addEventListener('loadeddata', done, { once: true })
      setTimeout(done, 4000)
    })
  }
  if (!video.videoWidth || !video.videoHeight) return {}
  const canvas = document.createElement('canvas')
  canvas.width = video.videoWidth
  canvas.height = video.videoHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) return {}
  try {
    ctx.drawImage(video, 0, 0)
    return { image: canvas.toDataURL('image/jpeg', 0.82) }
  } catch (e) {
    return {}
  }
})()`
}

async function captureTwitterThumb(url: string): Promise<{ poster?: string; image?: string } | null> {
  const postId = xPostId(url)
  if (!postId) return null
  const ses = getRenderSession()
  const view = new WebContentsView({
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, backgroundThrottling: false }
  })
  const contents = view.webContents
  try {
    contents.setAudioMuted(true)
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    const deadline = Date.now() + LOAD_TIMEOUT_MS
    void contents.loadURL(url).catch(() => {})
    let last: { poster?: string; image?: string } | null = null
    let emptyPolls = 0
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS))
      try {
        const page = (await Promise.race([
          contents.executeJavaScript(twitterThumbScript(postId)),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), POLL_MS * 8))
        ])) as { poster?: string; image?: string } | null
        if (!page) continue
        last = page
        if (page.poster || page.image) break
        // Player never appeared — a text-only post, not a slow video.
        if (++emptyPolls >= 16) break
      } catch {
        // mid-navigation — try again
      }
    }
    return last
  } finally {
    contents.close()
    await ses.clearStorageData()
  }
}

/** Poster URL or a JPEG frame from an X video post. Uses a normal browser UA so the player loads. */
export function renderTwitterVideoThumb(url: string): Promise<{ poster?: string; image?: string } | null> {
  const result = queue.then(() => captureTwitterThumb(url)).catch(() => null)
  queue = result
  return result
}
