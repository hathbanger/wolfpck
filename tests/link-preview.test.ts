import assert from 'node:assert/strict'
import test from 'node:test'
import { firstLink } from '../ui/link-preview.ts'
import { linkPreview, previewUrl, publicAddress, publicLookup, readPreview } from '../runtime/link-preview.ts'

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
