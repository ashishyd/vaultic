import { ephemeralFetch } from './ephemeral-fetch'
import { renderPageHtml, renderTwitterVideoThumb } from './rendered-page'

const MAX_BYTES = 300_000
// og:image assets are routinely 500KB-1MB (e.g. GitHub's homepage og:image is ~605KB) —
// a tighter cap here just silently drops most real-world thumbnails.
const MAX_IMAGE_BYTES = 2_000_000
const TIMEOUT_MS = 6000
const IMAGE_TIMEOUT_MS = 10000
// A real browser UA — many sites (hotlink/scrape protection) 403 a bare "bot-ish"
// User-Agent even for a public image, so we present as an ordinary browser request.
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'

export interface LinkPreview {
  title?: string
  description?: string
  /** data: URL, small enough to store inline in the encrypted vault. */
  image?: string
}

/**
 * 'dead' = high-confidence the link is gone (DNS/connection failure, or an HTTP
 * status that specifically means "not here anymore": 404/410/400/451) — safe to
 * suggest deleting. 'blocked' = inconclusive (403/401/429/5xx, timeout) — could
 * easily be bot-protection on an otherwise-live site, so never framed as dead.
 */
export type LinkCheckStatus = 'ok' | 'dead' | 'blocked'

export interface LinkCheckResult {
  preview: LinkPreview | null
  status: LinkCheckStatus
}

function classifyHttpStatus(code: number): LinkCheckStatus {
  if (code >= 200 && code < 400) return 'ok'
  if (code === 404 || code === 410 || code === 400 || code === 451) return 'dead'
  return 'blocked'
}

function classifyNetworkError(err: unknown): LinkCheckStatus {
  const message = err instanceof Error ? err.message : String(err)
  if (
    /ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_ADDRESS_UNREACHABLE|ERR_EMPTY_RESPONSE|ENOTFOUND|ECONNREFUSED|ECONNRESET/i.test(
      message
    )
  ) {
    return 'dead'
  }
  // Timeouts and other transient network errors are inconclusive, not "dead".
  return 'blocked'
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  copy: '©',
  reg: '®',
  trade: '™'
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&([a-z]+);/gi, (m, name) => NAMED_ENTITIES[name.toLowerCase()] ?? m)
    .trim()
}

function extractMeta(html: string, name: string): string | undefined {
  const patterns = [
    new RegExp(`<meta[^>]+(?:name|property|itemprop)=["']${name}["'][^>]+content=["']([^"']*)["']`, 'i'),
    new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:name|property|itemprop)=["']${name}["']`, 'i')
  ]
  for (const re of patterns) {
    const m = re.exec(html)
    if (m?.[1]) return m[1]
  }
  return undefined
}

/** Resolves a possibly-relative image URL (og:image often is) against the page URL. */
function resolveImageUrl(raw: string, pageUrl: string): string | null {
  try {
    return new URL(raw, pageUrl).toString()
  } catch {
    return null
  }
}

const IMG_SRC_ATTR = /(?:data-src|data-original|data-lazy-src|data-lazy|src)=["']([^"']+)["']/i
// "logo" is intentionally broad: tube/blog headers name the mark logofinal, logo.png, is-logo-image.
const JUNK_IMAGE_PATTERN =
  /sprite|spacer|pixel|blank|loading|placeholder|1x1|avatar|favicon|apple-touch|icon[-_.]|[/_.-]icon|logo|profile_images|default_profile/i
// X's own card art and site chrome — never the post's photo or video still.
const TWITTER_DEFAULT_IMAGE = /(?:^|\.)(?:jf\.x\.com|abs\.twimg\.com|ton\.twimg\.com)(?:\/|$)|profile_images|default_profile/i
const TWITTER_HOST = /(^|\.)(twitter\.com|x\.com)$/i
const JUNK_IMG_CLASS = /\b(?:logo|is-logo|header-image|site-brand|custom-logo|wp-image-logo)\b/i

function isJunkImageUrl(src: string): boolean {
  return src.startsWith('data:') || JUNK_IMAGE_PATTERN.test(src) || isTwitterDefaultImage(src)
}

function isTwitterHost(url: string): boolean {
  try {
    return TWITTER_HOST.test(new URL(url).hostname)
  } catch {
    return false
  }
}

function isTwitterDefaultImage(src: string): boolean {
  try {
    const parsed = new URL(src, 'https://x.com')
    return TWITTER_DEFAULT_IMAGE.test(parsed.hostname) || TWITTER_DEFAULT_IMAGE.test(parsed.pathname)
  } catch {
    return TWITTER_DEFAULT_IMAGE.test(src)
  }
}

/** Site chrome (header mark, favicon, banner) — never a video still. */
function isJunkImgTag(tag: string, src: string): boolean {
  if (isJunkImageUrl(src)) return true
  if (JUNK_IMG_CLASS.test(tag)) return true
  const width = Number(/width=["'](\d+)/i.exec(tag)?.[1] ?? 0)
  const height = Number(/height=["'](\d+)/i.exec(tag)?.[1] ?? 0)
  if (width > 0 && height > 0 && width <= 128 && height <= 128) return true
  // Wide, short strips are almost always a header banner, not a poster.
  if (width > 0 && height > 0 && height <= 160 && width / height >= 4) return true
  return false
}

/**
 * The video player's own still, from the page's player setup (not Open Graph).
 * Tube sites often put a logo or a tiny first-frame in og:image while the real
 * poster lives on html5player.setThumbUrl / setThumbUrl169.
 */
/**
 * Tweet photo / video stills on pbs.twimg.com. X's og:image is often the author's
 * profile photo; the actual post media is still sitting in the crawler HTML.
 */
function extractTwitterMedia(html: string): string[] {
  const found: string[] = []
  const re =
    /(?:https?:)?\/\/pbs\.twimg\.com\/(?:media|ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb|card_img)\/[^"'\\\s<>]+/gi
  const unescaped = html.replace(/\\\//g, '/')
  for (const match of unescaped.matchAll(re)) {
    let raw = decodeHtmlEntities(match[0])
    if (raw.startsWith('//')) raw = `https:${raw}`
    if (raw && !isJunkImageUrl(raw)) found.push(raw)
  }
  // Prefer the large still when the page listed several sizes of the same asset.
  found.sort((a, b) => Number(/name=large/i.test(b)) - Number(/name=large/i.test(a)))
  return found
}

function extractPlayerThumbnails(html: string): string[] {
  const found: string[] = []
  const patterns = [
    /setThumbUrl169\s*\(\s*["']([^"']+)["']/gi,
    /setThumbUrl\s*\(\s*["']([^"']+)["']/gi,
    /(?:video_poster|poster_url|preview_url)\s*[:=]\s*["']([^"']+)["']/gi
  ]
  for (const re of patterns) {
    for (const match of html.matchAll(re)) {
      const raw = decodeHtmlEntities(match[1].replace(/\\u002f/gi, '/').replace(/\\\//g, '/'))
      if (raw && !isJunkImageUrl(raw)) found.push(raw)
    }
  }
  return found
}

function resolveIfImage(raw: string | undefined, pageUrl: string): string | undefined {
  if (!raw || isJunkImageUrl(raw)) return undefined
  return resolveImageUrl(decodeHtmlEntities(raw), pageUrl) ?? undefined
}

/**
 * When a page has no og:image/twitter:image, dig further into the already-fetched
 * HTML rather than making another request: JSON-LD's "image" field, the first
 * plausible content <img> (including lazy-loaded data-src variants), then finally
 * a touch-icon/favicon as a last resort.
 */
function extractFallbackImage(html: string, pageUrl: string): string | undefined {
  const ldImage = /"image"\s*:\s*"([^"]+)"/i.exec(html)?.[1]
  const fromLd = resolveIfImage(ldImage, pageUrl)
  if (fromLd) return fromLd

  const imgTagPattern = /<img\b[^>]*>/gi
  const chrome: string[] = []
  let tagMatch: RegExpExecArray | null
  while ((tagMatch = imgTagPattern.exec(html))) {
    const src = IMG_SRC_ATTR.exec(tagMatch[0])?.[1]
    if (!src || src.startsWith('data:')) continue
    const resolved = resolveImageUrl(decodeHtmlEntities(src), pageUrl)
    if (!resolved) continue
    if (isJunkImgTag(tagMatch[0], src)) {
      chrome.push(resolved)
      continue
    }
    return resolved
  }
  if (chrome[0]) return chrome[0]

  const iconHref = /<link[^>]+rel=["'](?:apple-touch-icon|icon)["'][^>]+href=["']([^"']+)["']/i.exec(html)?.[1]
  if (iconHref) {
    const resolved = resolveImageUrl(decodeHtmlEntities(iconHref), pageUrl)
    if (resolved) return resolved
  }

  return undefined
}

async function attemptImageFetch(imageUrl: string, referer?: string): Promise<string | undefined> {
  const res = await ephemeralFetch(imageUrl, {
    timeoutMs: IMAGE_TIMEOUT_MS,
    maxBytes: MAX_IMAGE_BYTES,
    headers: {
      'User-Agent': BROWSER_USER_AGENT,
      Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*,*/*;q=0.8',
      ...(referer ? { Referer: referer } : {})
    }
  })
  const contentType = res.headers.get('content-type') ?? ''
  // A truncated image is corrupt bytes, not a usable (if lower-res) image — skip it.
  if (!res.ok || res.truncated || !contentType.startsWith('image/')) return undefined
  return `data:${contentType.split(';')[0]};base64,${res.body.toString('base64')}`
}

/**
 * Downloads a thumbnail image and inlines it as a data: URL, capped to stay
 * vault-friendly. `refererUrl` (the page the image was found on) matters: many
 * sites 403 hotlinked image requests that don't carry a matching Referer — but
 * Electron's network stack (unlike a bare fetch()) actively cancels a manually
 * set cross-origin Referer that doesn't look like what a real page would send,
 * logging "Cancelling request ... with invalid referrer". So this tries, in
 * order: the full page URL as Referer (works when the image is same-site, or
 * the target doesn't scrutinize it), the page's origin alone (what a browser's
 * default strict-origin-when-cross-origin policy actually sends cross-site),
 * then no Referer at all. Runs through the ephemeral (non-persistent) session.
 */
export async function fetchImageAsDataUrl(imageUrl: string, refererUrl?: string): Promise<string | undefined> {
  const referers: Array<string | undefined> = refererUrl ? [refererUrl] : []
  if (refererUrl) {
    try {
      referers.push(`${new URL(refererUrl).origin}/`)
    } catch {
      /* ignore */
    }
  }
  referers.push(undefined)

  for (const referer of referers) {
    try {
      const result = await attemptImageFetch(imageUrl, referer)
      if (result) return result
    } catch {
      // try the next referer strategy
    }
  }
  return undefined
}

/**
 * The page's own VideoObject thumbnail (schema.org JSON-LD). Only trusted when the page
 * describes exactly one video — on a listing page the first one is just some other video.
 */
function extractVideoObjectThumbnail(html: string): string | undefined {
  const found: unknown[] = []
  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    const record = node as Record<string, unknown>
    if ([record['@type']].flat().includes('VideoObject')) found.push([record.thumbnailUrl].flat()[0])
    Object.values(record).forEach(visit)
  }
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      visit(JSON.parse(m[1]))
    } catch {
      // malformed JSON-LD is common — the other image sources still apply
    }
  }
  return found.length === 1 && typeof found[0] === 'string' ? found[0] : undefined
}

// Video sites whose page HTML is no use here: YouTube's og:image sits ~800KB in, far past
// MAX_BYTES, and Dailymotion's has none. Each endpoint belongs to the site itself, so the
// bookmark URL is never sent to a third party.
const OEMBED_ENDPOINTS: Array<[RegExp, string]> = [
  [/(^|\.)(youtube\.com|youtu\.be)$/, 'https://www.youtube.com/oembed?format=json'],
  [/(^|\.)vimeo\.com$/, 'https://vimeo.com/api/oembed.json?width=1280'],
  [/(^|\.)(dailymotion\.com|dai\.ly)$/, 'https://www.dailymotion.com/services/oembed?format=json'],
  [/(^|\.)tiktok\.com$/, 'https://www.tiktok.com/oembed?format=json']
]

// X's logged-out HTML is a JS shell (title "X", no og:image). They still emit the
// real card — tweet photo or video still — to crawlers. First-party; the URL stays on x.com.
function pageUserAgent(url: string): string {
  return isTwitterHost(url) ? 'Twitterbot/1.0' : BROWSER_USER_AGENT
}

/** Title and real thumbnail for a link on a known video site; null sends the caller on to the page itself. */
async function fetchVideoPreview(url: string): Promise<LinkPreview | null> {
  try {
    const host = new URL(url).hostname
    const endpoint = OEMBED_ENDPOINTS.find(([pattern]) => pattern.test(host))?.[1]
    if (!endpoint) return null
    const res = await ephemeralFetch(`${endpoint}&url=${encodeURIComponent(url)}`, {
      timeoutMs: TIMEOUT_MS,
      maxBytes: MAX_BYTES,
      headers: { 'User-Agent': BROWSER_USER_AGENT, Accept: 'application/json' }
    })
    if (!res.ok) return null
    const data = JSON.parse(res.body.toString('utf8')) as Record<string, unknown>
    const thumbnail = data.thumbnail_url
    if (typeof thumbnail !== 'string' || !/^https?:\/\//i.test(thumbnail)) return null

    // YouTube reports the 480x360 letterboxed size; the 16:9 one 404s for older videos.
    const large = thumbnail.replace('/hqdefault.jpg', '/maxresdefault.jpg')
    const image =
      (large !== thumbnail ? await fetchImageAsDataUrl(large, url) : undefined) ??
      (await fetchImageAsDataUrl(thumbnail, url))
    if (!image) return null
    return {
      title: typeof data.title === 'string' ? data.title.trim().slice(0, 200) || undefined : undefined,
      description:
        typeof data.description === 'string' ? data.description.trim().slice(0, 300) || undefined : undefined,
      image
    }
  } catch {
    return null
  }
}

function resolveAnyImage(raw: string | undefined, pageUrl: string): string | undefined {
  if (!raw || raw.startsWith('data:')) return undefined
  return resolveImageUrl(decodeHtmlEntities(raw), pageUrl) ?? undefined
}

/** Shared by the main fetch and the search-fallback candidate fetch. */
async function parsePreviewFromHtml(html: string, pageUrl: string): Promise<LinkPreview | null> {
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1]
  const description = extractMeta(html, 'og:description') ?? extractMeta(html, 'description')
  const poster = /<video\b[^>]*\bposter=["']([^"']+)["']/i.exec(html)?.[1]
  const openGraph = [extractMeta(html, 'og:image'), extractMeta(html, 'twitter:image'), extractMeta(html, 'thumbnailUrl')]
  // Player stills and a single VideoObject beat og:image: many tube sites put the
  // site mark (or a tiny first frame) in Open Graph and the real poster on the player.
  const twitter = isTwitterHost(pageUrl)
  const preferred = [
    ...extractPlayerThumbnails(html),
    extractVideoObjectThumbnail(html),
    poster,
    ...extractTwitterMedia(html),
    ...(twitter ? [] : openGraph)
  ].flatMap((raw) => resolveIfImage(raw, pageUrl) || [])
  // Logo-ish og:image and the first content <img> stay as fallbacks when nothing
  // preferred fetches — a page whose only image is the site mark still gets one.
  // X is the exception: og:image is a generated card or the author's avatar.
  const lastResort = twitter ? [] : openGraph.flatMap((raw) => resolveAnyImage(raw, pageUrl) || [])
  const fallback = twitter ? undefined : extractFallbackImage(html, pageUrl)
  const imageUrls = [...new Set([...preferred, fallback ?? []].flat().concat(lastResort))]
  if (!title && !description && imageUrls.length === 0) return null

  let image: string | undefined
  for (const imageUrl of imageUrls) {
    image = await fetchImageAsDataUrl(imageUrl, pageUrl)
    if (image) break
  }
  return {
    title: title ? decodeHtmlEntities(title).slice(0, 200) || undefined : undefined,
    description: description ? decodeHtmlEntities(description).slice(0, 300) || undefined : undefined,
    image
  }
}

/** GET + parse in one step, swallowing all errors — used for the search-fallback candidate page. */
async function fetchAndParsePreview(url: string): Promise<LinkPreview | null> {
  try {
    const res = await ephemeralFetch(url, {
      timeoutMs: TIMEOUT_MS,
      maxBytes: MAX_BYTES,
      headers: { 'User-Agent': pageUserAgent(url), Accept: 'text/html,application/xhtml+xml' }
    })
    if (!res.ok) return null
    const contentType = res.headers.get('content-type') ?? ''
    if (!contentType.includes('text/html')) return null
    return await parsePreviewFromHtml(res.body.toString('utf8'), url)
  } catch {
    return null
  }
}

/**
 * Many bookmarks (especially ones imported without ever successfully fetching a
 * preview) have no stored title at all. Falls back to the URL's last path segment
 * — often a meaningful slug like "reiko-kobayakawa" or "watermelon-man-1970" — as
 * a loose search query when there's nothing better to go on.
 */
function deriveQueryFromUrlSlug(url: string): string | null {
  try {
    const segments = new URL(url).pathname.split('/').filter(Boolean)
    const last = segments.at(-1)
    if (!last) return null
    const words = decodeURIComponent(last)
      .replace(/\.[a-z0-9]{1,5}$/i, '') // strip a file extension, if any
      .replace(/[-_+]+/g, ' ')
      .trim()
    if (!words || /^\d+$/.test(words)) return null
    return words
  } catch {
    return null
  }
}

// Tried in order against the bookmark's own host. `?s=` is WordPress's default
// search query param — very common among exactly the kind of sites that tend to
// lack og:image (many of this app's bookmarks are WordPress-based tube/blog
// sites) — `search?q=` covers a chunk of everything else.
const SITE_SEARCH_URL_BUILDERS: Array<(host: string, query: string) => string> = [
  (host, query) => `https://${host}/?s=${encodeURIComponent(query)}`,
  (host, query) => `https://${host}/search?q=${encodeURIComponent(query)}`
]

/** A match only counts if it's actually about the query, not just whatever a site's homepage happens to show. */
function looksRelevant(preview: LinkPreview, query: string): boolean {
  const text = `${preview.title ?? ''} ${preview.description ?? ''}`.toLowerCase()
  const words = query.toLowerCase().split(/\s+/).filter((w) => w.length >= 4)
  if (words.length === 0) return true
  return words.some((w) => text.includes(w))
}

/**
 * Last-resort fallback for a link that's reachable (even if blocked/empty) but
 * has nothing extractable from its own page — common for "this video was
 * removed" placeholders on content that's often re-posted under the same title
 * elsewhere on the same site: tries the site's own search feature directly
 * (no third-party search engine involved — those block/rate-limit this kind of
 * automated querying too unpredictably to rely on). Only ever fetches the
 * search-results page itself and checks it for a relevant preview — no further
 * hops to individual result links, to keep this bounded and simple.
 */
async function searchSameSiteForPreview(originalUrl: string, query: string): Promise<LinkPreview | null> {
  let host: string
  try {
    host = new URL(originalUrl).host
  } catch {
    return null
  }

  for (const buildUrl of SITE_SEARCH_URL_BUILDERS) {
    const searchUrl = buildUrl(host, query)
    if (searchUrl === originalUrl) continue
    const preview = await fetchAndParsePreview(searchUrl)
    if (preview && looksRelevant(preview, query)) return preview
  }
  return null
}

/**
 * Best-effort fetch of a page's <title>, description and a thumbnail image, plus
 * a liveness classification (see LinkCheckStatus) so callers can flag dead links
 * without a second request. Runs in the main process only, gated behind the same
 * Touch ID/password prompt as other URL-revealing actions, since it requires the
 * real (decrypted) bookmark URL — and through the ephemeral (non-persistent)
 * session, since several saved links are sensitive and this should never leave
 * cookies, cache or history behind (see ephemeral-fetch.ts).
 *
 * `knownTitle` (the bookmark's current title, if any) is only used as a last
 * resort: whenever the page itself yields nothing — including when the page
 * request is blocked outright (e.g. a 403 from bot-protection, which never even
 * gets to look at page content) — it (or, failing that, a query derived from the
 * URL's slug) is used to search the same site for a match. Never attempted for a
 * 'dead' link: searching for content whose own URL is confirmed gone is unlikely
 * to help and just adds a request. See searchSameSiteForPreview / deriveQueryFromUrlSlug.
 */
export async function fetchLinkPreview(url: string, knownTitle?: string): Promise<LinkCheckResult> {
  if (!/^https?:\/\//i.test(url)) return { preview: null, status: 'blocked' }

  const video = await fetchVideoPreview(url)
  if (video) return { preview: video, status: 'ok' }

  let status: LinkCheckStatus = 'blocked'
  try {
    const res = await ephemeralFetch(url, {
      timeoutMs: TIMEOUT_MS,
      maxBytes: MAX_BYTES,
      headers: { 'User-Agent': pageUserAgent(url), Accept: 'text/html,application/xhtml+xml' }
    })
    if (res.ok) {
      status = 'ok'
      const contentType = res.headers.get('content-type') ?? ''
      if (contentType.includes('text/html')) {
        const html = res.body.toString('utf8')
        let preview = await parsePreviewFromHtml(html, url)
        // Some sites only add their thumbnail tag with JavaScript, so render the page once.
        // Not X: its rendered page is full of other people's posts, so it gets the scoped lookup below.
        if (!preview?.image && !isTwitterHost(url) && /<script\b/i.test(html)) {
          const rendered = await renderPageHtml(url)
          const late = rendered ? await parsePreviewFromHtml(rendered, url) : null
          if (late?.image) preview = late
        }
        // X video posts: crawler HTML usually has the still; if not, open the player and
        // take its poster or a frame. Never keep the generated X card.
        const looksLikeVideo = /video_thumb|video\.twimg\.com|tweet_video|<video\b/i.test(html)
        if (isTwitterHost(url) && !preview?.image && looksLikeVideo) {
          const captured = await renderTwitterVideoThumb(url)
          if (captured?.image) {
            preview = { title: preview?.title, description: preview?.description, image: captured.image }
          } else if (captured?.poster && !isTwitterDefaultImage(captured.poster)) {
            const image = await fetchImageAsDataUrl(captured.poster, url)
            if (image) preview = { title: preview?.title, description: preview?.description, image }
          }
        }
        if (preview) return { preview, status }
      }
    } else {
      status = classifyHttpStatus(res.status)
    }
  } catch (err) {
    status = classifyNetworkError(err)
  }

  if (status === 'dead') return { preview: null, status }
  // Searching x.com for a missing post just surfaces someone else's media or the site card.
  if (isTwitterHost(url)) return { preview: null, status }

  const titleQuery = knownTitle?.trim()
  const searchQuery = titleQuery && titleQuery !== url ? titleQuery : deriveQueryFromUrlSlug(url)
  if (searchQuery) {
    const fallback = await searchSameSiteForPreview(url, searchQuery)
    if (fallback) return { preview: fallback, status: 'ok' }
  }

  return { preview: null, status }
}
