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

test('a thumbnail added by the page scripts is found by rendering it', async () => {
  const url = 'https://js.test/v'
  serve({ [url]: '<title>t</title><script src="/app.js"></script>', 'https://js.test/late.jpg': '' })
  rendered.html = '<meta property="og:image" content="/late.jpg">'
  assert.equal(await imageFor(url), 'https://js.test/late.jpg')
  rendered.html = ''
})
