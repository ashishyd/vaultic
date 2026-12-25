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
