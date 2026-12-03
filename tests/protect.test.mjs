import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { decryptText, encryptText } from '../src/lib/protect.mjs'
import { countProtectedSources, protectDist, protectHtml } from '../scripts/protect-pages.mjs'

const page = '<html><body><article><a>back</a><div data-protected=""><h1>Quiet title</h1><div class="prose"><p>secret words</p></div></div></article></body></html>'

test('the right password gives the text back and a wrong one fails', async () => {
  const payload = await encryptText('héllo 你好', '000000')

  assert.equal(await decryptText(payload, '000000'), 'héllo 你好')
  await assert.rejects(decryptText(payload, '000001'))
})

test('encrypting the same text twice gives different output', async () => {
  const first = await encryptText('same', '000000')
  const second = await encryptText('same', '000000')

  assert.notEqual(first.data, second.data)
})

test('a protected page keeps no plain text and can be decrypted back', async () => {
  const locked = await protectHtml(page, '000000')

  assert.ok(!locked.includes('secret words'))
  assert.ok(!locked.includes('Quiet title'))
  assert.ok(locked.includes('data-unlock'))
  const attribute = locked.match(/data-payload="([^"]+)"/)[1].replaceAll('&quot;', '"')
  assert.ok((await decryptText(JSON.parse(attribute), '000000')).includes('secret words'))
})

test('a page without the marker is left alone', async () => {
  assert.equal(await protectHtml('<html><body><p>open</p></body></html>', '000000'), null)
})

function site() {
  const root = mkdtempSync(path.join(tmpdir(), 'protect-'))
  const write = (name, text) => {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
    writeFileSync(path.join(root, name), text)
  }
  write('dist/blog/quiet/index.html', page)
  write('dist/blog/open/index.html', '<html><body><p>open</p></body></html>')
  write('dist/sitemap-0.xml', '<urlset><url><loc>https://x.test/docs/blog/quiet/</loc></url><url><loc>https://x.test/docs/blog/open/</loc></url></urlset>')
  write('content/quiet.md', '---\ntitle: q\nprotected: true\n---\nbody')
  write('content/open.md', '---\ntitle: o\n---\nprotected: true')
  write('content/hidden.md', '---\ntitle: h\nprotected: true\ndraft: true\n---\n')
  return root
}

test('only published posts marked protected in their front matter are counted', () => {
  assert.equal(countProtectedSources(path.join(site(), 'content')), 1)
})

test('the build step encrypts protected pages and removes them from the sitemap', async () => {
  const root = site()

  const urls = await protectDist(path.join(root, 'dist'), 1, '000000')

  assert.deepEqual(urls, ['/blog/quiet/'])
  assert.ok(!readFileSync(path.join(root, 'dist/blog/quiet/index.html'), 'utf8').includes('secret words'))
  const sitemap = readFileSync(path.join(root, 'dist/sitemap-0.xml'), 'utf8')
  assert.ok(!sitemap.includes('blog/quiet'))
  assert.ok(sitemap.includes('blog/open'))
})

test('the build step fails when a protected post was not encrypted', async () => {
  await assert.rejects(protectDist(path.join(site(), 'dist'), 2, '000000'), /expected 2/)
})
