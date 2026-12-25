import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'events'
import { fetchLinkPreview } from '../src/main/vault/link-preview'
import { net, rendered } from './electron-stub'

/** Serves `routes` by exact URL (404 otherwise); each image's body is its own URL, so tests can tell them apart. */
function serve(routes: Record<string, string>): void {
  net.request = ({ url }) => {
    const req = new EventEmitter()
    return Object.assign(req, {
      setHeader: () => {},
      abort: () => {},
      end: () => {
        const isImage = url.endsWith('.jpg')
        const res = Object.assign(new EventEmitter(), {
          statusCode: url in routes ? 200 : 404,
          headers: { 'content-type': isImage ? 'image/jpeg' : 'text/html' }
        })
        req.emit('response', res)
        res.emit('data', Buffer.from(isImage ? url : (routes[url] ?? '')))
        res.emit('end')
      }
    })
  }
}

async function imageFor(url: string): Promise<string | undefined> {
  const { preview } = await fetchLinkPreview(url)
  return preview?.image && Buffer.from(preview.image.split(',')[1], 'base64').toString()
}

test('YouTube links use the video thumbnail, falling back when the large one is missing', async () => {
  const url = 'https://youtu.be/abc'
  const oembed = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`
  const small = 'https://i.ytimg.com/vi/abc/hqdefault.jpg'
  const large = 'https://i.ytimg.com/vi/abc/maxresdefault.jpg'
  const body = JSON.stringify({ title: 'Clip', thumbnail_url: small })
  serve({ [oembed]: body, [small]: '', [large]: '' })
  assert.equal(await imageFor(url), large)
  assert.equal((await fetchLinkPreview(url)).preview?.title, 'Clip')
  serve({ [oembed]: body, [small]: '' })
  assert.equal(await imageFor(url), small)
})

test('a lookalike host is not treated as a video site', async () => {
  const url = 'https://notyoutube.com/v'
  serve({ [url]: '<meta property="og:image" content="/og.jpg">', 'https://notyoutube.com/og.jpg': '' })
  assert.equal(await imageFor(url), 'https://notyoutube.com/og.jpg')
})

test('other pages prefer the video thumbnail over the site image', async () => {
  const url = 'https://a.test/v'
  const images = { 'https://a.test/logo.jpg': '', 'https://a.test/t.jpg': '', 'https://a.test/p.jpg': '' }
  const og = '<meta property="og:image" content="/logo.jpg">'
  const video = '{"@type":"VideoObject","thumbnailUrl":["https:\\/\\/a.test\\/t.jpg"]}'
  const ld = (json: string): string => `<script type="application/ld+json">${json}</script>`
  const poster = '<video controls poster="/p.jpg"></video>'

  serve({ ...images, [url]: og + ld(`{"@graph":[${video}]}`) })
  assert.equal(await imageFor(url), 'https://a.test/t.jpg')
  serve({ ...images, [url]: og + ld(`[${video},${video}]`) })
  assert.equal(await imageFor(url), 'https://a.test/logo.jpg')
  serve({ ...images, [url]: ld('{broken') + poster })
  assert.equal(await imageFor(url), 'https://a.test/p.jpg')
  serve({ ...images, [url]: '<meta property="og:image" content="/gone.jpg">' + poster })
  assert.equal(await imageFor(url), 'https://a.test/p.jpg')
})

test('the player poster is used instead of a logo or a tiny Open Graph frame', async () => {
  const url = 'https://tube.test/video'
  const og = '<meta property="og:image" content="/xv_1_t.jpg">'
  const player = "html5player.setThumbUrl169('https://tube.test/poster.jpg'); html5player.setThumbUrl('/frame.jpg');"
  serve({
    [url]: og + `<script>${player}</script>`,
    'https://tube.test/poster.jpg': '',
    'https://tube.test/frame.jpg': '',
    'https://tube.test/xv_1_t.jpg': ''
  })
  assert.equal(await imageFor(url), 'https://tube.test/poster.jpg')
})

test('a header logo is skipped for the actual cover image', async () => {
  const url = 'https://blog.test/movie'
  const logo = '<img class="header-image is-logo-image" src="/logofinal6.png" width="600" height="120">'
  const cover = '<img src="/wp-content/uploads/2026/12/cover.jpg" width="800" height="538">'
  serve({
    [url]: `<title>Clip</title>${logo}${cover}`,
    'https://blog.test/logofinal6.png': '',
    'https://blog.test/wp-content/uploads/2026/12/cover.jpg': ''
  })
  assert.equal(await imageFor(url), 'https://blog.test/wp-content/uploads/2026/12/cover.jpg')
})

test('X posts use the tweet photo, not the profile picture', async () => {
  const url = 'https://x.com/u/status/1'
  const profile = 'https://pbs.twimg.com/profile_images/a.jpg'
  const photo = 'https://pbs.twimg.com/media/photo.jpg'
  const thumb = 'https://pbs.twimg.com/ext_tw_video_thumb/9/pu/img/still.jpg'
  serve({
    [url]: `<title>Post</title><meta property="og:image" content="${profile}">${photo}`,
    [profile]: '',
    [photo]: ''
  })
  assert.equal(await imageFor(url), photo)
  serve({
    [url]: `<title>Clip</title><meta property="og:image" content="${profile}">${thumb}`,
    [profile]: '',
    [thumb]: ''
  })
  assert.equal(await imageFor(url), thumb)
})

test('a thumbnail added by the page scripts is found by rendering it', async () => {
  const url = 'https://js.test/v'
  serve({ [url]: '<title>t</title><script src="/app.js"></script>', 'https://js.test/late.jpg': '' })
  rendered.html = '<meta property="og:image" content="/late.jpg">'
  assert.equal(await imageFor(url), 'https://js.test/late.jpg')
  rendered.html = ''
})
