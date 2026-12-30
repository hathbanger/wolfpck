import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import test from 'node:test'
import { chatWebUrl, firstLink, previewLinks } from '../ui/link-preview.ts'
import {
  linkPreview,
  loadPreview,
  previewUrl,
  publicAddress,
  publicLookup,
  readPreview,
} from '../runtime/link-preview.ts'

test('previews only dial public addresses', async () => {
  for (const address of [
    '127.0.0.1',
    '10.1.2.3',
    '100.101.4.4',
    '169.254.169.254',
    '172.20.0.1',
    '192.168.1.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    '::ffff:127.0.0.1',
    '64:ff9b::7f00:1',
    '2002:7f00:1::',
    '2001::1',
    'nonsense',
  ])
    assert.equal(publicAddress(address), false, address)
  for (const address of ['1.1.1.1', '140.82.112.3', '2606:4700::1111'])
    assert.equal(publicAddress(address), true, address)
  const error = await new Promise((done) => publicLookup('localhost', {}, (failure) => done(failure)))
  assert.match(String(error), /Not a public address/)
})

test('previews skip anything that is not a plain https web address', async () => {
  for (const value of [
    'http://example.com',
    'https://127.0.0.1/x',
    'https://[::1]/',
    'https://localhost/',
    'https://me:pw@example.com',
    'https://example.com:8443/',
    'file:///etc/passwd',
    'nope',
  ]) {
    assert.equal(previewUrl(value), undefined, value)
    assert.equal(await linkPreview(value), null)
  }
  assert.equal(previewUrl('/next', 'https://example.com/a#b')?.href, 'https://example.com/next')
})

test('a preview reads the page title, description and site as plain text', () => {
  const url = new URL('https://www.example.com/post')
  assert.deepEqual(
    readPreview(
      `<head><title>Fallback</title><meta content='Cats &amp; dogs &#x2014; a story' property="og:title">
    <meta name="description" content="Two
    lines &lt;b&gt;"></head>`,
      url,
    ),
    { url: url.href, site: 'example.com', title: 'Cats & dogs — a story', description: 'Two lines <b>' },
  )
  assert.equal(readPreview('<title>Only a title</title>', url)?.title, 'Only a title')
  assert.equal(readPreview('<p>No title</p>', url), null)
  assert.equal(readPreview(`<title>${'x'.repeat(500)}</title>`, url)?.title.length, 140)
})

test('a message previews its first real web link', () => {
  assert.equal(firstLink('See https://example.com/a?b=1, then https://example.org.'), 'https://example.com/a?b=1')
  assert.equal(firstLink('(https://example.com/path)'), 'https://example.com/path')
  assert.equal(firstLink('Run `curl https://example.com` first'), undefined)
  assert.equal(firstLink('http://example.com and nothing else'), undefined)
})

test('chat previews distinct Markdown destinations and keeps the original fragment when opening', () => {
  assert.deepEqual(
    previewLinks(
      '[https://e.com/a](https://e.com/a#part)[two](https://b.com/a_(b)) https://e.com/a#again\n\n' +
        '| One | Two |\n| --- | --- |\n| https://example.org/ | https://example.net/ |',
    ),
    ['https://e.com/a#part', 'https://b.com/a_(b)', 'https://example.org/'],
  )
  assert.deepEqual(
    previewLinks(
      '![pixel](https://e.com/tracker) `https://e.com/literal`\n~~~\nhttps://e.com/code\n~~~\n' +
        'https://user:pw@example.com https://127.0.0.1 https://local.host:9999 [ref][id]\n\n[id]: https://example.org/ref',
    ),
    ['https://example.org/ref'],
  )
})

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
const page = new URL('https://example.org/start')
function reply(type: string, ...chunks: (string | Buffer)[]) {
  return Object.assign(Readable.from(chunks.map((chunk) => Buffer.from(chunk))), {
    headers: { 'content-type': type },
    statusCode: 200,
  })
}
function redirect(location: string) {
  return Object.assign(Readable.from([]), { headers: { location }, statusCode: 302 })
}

test('rich previews resolve artwork against the final page and follow checked redirects under one deadline', async () => {
  const calls: string[] = []
  const signals = new Set<AbortSignal>()
  const card = await loadPreview(page, true, async (url, signal) => {
    calls.push(url.href)
    signals.add(signal)
    switch (calls.length) {
      case 1:
        return redirect('https://news.example.org/post/article')
      case 2:
        return reply(
          'text/html; charset=utf-8',
          `<title>Fallback</title>
        <meta property='og:site_name' content='News &amp; More'>
        <meta name='twitter:title' content='Article'>
        <meta name='twitter:description' content='A summary'>
        <meta property='og:image' content='./cover.png?w=600&amp;h=300#fragment'>
        <meta property='og:image:alt' content='A drawing'>`,
        )
      case 3:
        return redirect('https://cdn.example.org/picture')
      default:
        return reply('image/png', png)
    }
  })
  assert.deepEqual(calls, [
    page.href,
    'https://news.example.org/post/article',
    'https://news.example.org/post/cover.png?w=600&h=300',
    'https://cdn.example.org/picture',
  ])
  assert.equal(signals.size, 1)
  assert.deepEqual(card, {
    url: calls[1],
    site: 'news.example.org',
    siteName: 'News & More',
    title: 'Article',
    description: 'A summary',
    image: `data:image/png;base64,${png.toString('base64')}`,
    imageAlt: 'A drawing',
  })
})

test('text clients never download artwork and a direct image can be previewed by a rich client', async () => {
  let count = 0
  const card = await loadPreview(page, false, async () => {
    count++
    return reply('text/html', '<title>Hello</title><meta name="twitter:image" content="/cover.png">')
  })
  assert.equal(count, 1)
  assert.deepEqual(card, { url: page.href, site: 'example.org', title: 'Hello' })
  const image = await loadPreview(new URL('/cat.png', page), true, async () => reply('image/png', png))
  assert.equal(image?.title, 'cat.png')
  assert.equal(image?.image, `data:image/png;base64,${png.toString('base64')}`)
})

test('broken, oversized, mislabeled and non-public images leave the page card intact', async () => {
  const huge = Buffer.from(png)
  huge.writeUInt32BE(5000, 16)
  huge.writeUInt32BE(4000, 20)
  for (const artwork of [
    () => redirect('https://127.0.0.1/'),
    () => redirect('http://example.org/'),
    () => reply('image/svg+xml', '<svg/>'),
    () => reply('image/png', '<html>'),
    () => reply('image/jpeg', png),
    () => reply('image/png', huge),
    () => reply('image/png', png, Buffer.alloc(1024 * 1024)),
    () => {
      throw Error('Timed out')
    },
  ]) {
    const calls: string[] = []
    const card = await loadPreview(page, true, async (url) => {
      calls.push(url.href)
      if (calls.length > 1) return artwork()
      return reply(
        'text/html',
        `<title>Hello</title>
        <meta property="og:image" content="https://127.0.0.1/protected">
        <meta name="twitter:image" content="/cover.png">`,
      )
    })
    assert.deepEqual(calls, [page.href, 'https://example.org/cover.png'])
    assert.deepEqual(card, { url: page.href, site: 'example.org', title: 'Hello' })
  }
})

test('chat clicks preserve web destinations, including links that do not get a card', () => {
  for (const url of [
    'https://example.net/post?x=1&y=two#section',
    'http://example.org/help',
    'https://example.com:8443/path',
  ])
    assert.equal(chatWebUrl(url), url)
  assert.equal(chatWebUrl('HTTPS://Example.COM'), 'https://example.com/')
  for (const url of [
    'javascript:alert(1)',
    'data:text/plain,foo',
    'file:///tmp/foo',
    'mailto:me@example.com',
    '//example.org',
    'https://me:pw@example.com/',
    'https://example.org\\path',
    '#owner-page/123',
    'https://',
  ])
    assert.equal(chatWebUrl(url), undefined, url)
})

test('links carrying sign-in codes and credentials stay clickable without an automatic request', () => {
  for (const query of [
    'code=example',
    'access_token=example',
    'api_key=example',
    'signature=example',
    'ToKeN=example',
    'refresh_token=example',
    'id_token=example',
    'confirmation_token=example',
    'resetToken=example',
    'sig=example',
    'X-Goog-Signature=example',
    'oobCode=example',
    'otp=example',
    'ticket=example',
    'key=example',
  ]) {
    const url = `https://example.org/login?${query}`
    assert.equal(chatWebUrl(url), url)
    assert.deepEqual(previewLinks(url), [])
  }
  for (const path of [
    'unsubscribe/example',
    'unsubscribe?id=123',
    'reset/example',
    'reset-password/example',
    'magic-link/example',
  ]) {
    const url = `https://example.org/${path}`
    assert.equal(chatWebUrl(url), url)
    assert.deepEqual(previewLinks(url), [])
  }
  assert.deepEqual(previewLinks('https://example.org/search?q=docs#intro'), ['https://example.org/search?q=docs#intro'])
})
