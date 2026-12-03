import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as cheerio from 'cheerio'
import { DEFAULT_PASSWORD, encryptText } from '../src/lib/protect.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const walk = (dir, matches) =>
  readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    return statSync(full).isDirectory() ? walk(full, matches) : matches(name) ? [full] : []
  })

export function countProtectedSources(contentDir) {
  return walk(contentDir, (name) => /\.mdx?$/.test(name)).filter((file) => {
    const front = readFileSync(file, 'utf8').match(/^---\n([\s\S]*?)\n---/)?.[1] ?? ''
    return /^protected:\s*true\s*$/m.test(front) && !/^draft:\s*true\s*$/m.test(front)
  }).length
}

export async function protectHtml(html, password) {
  const $ = cheerio.load(html)
  const target = $('[data-protected]')
  if (!target.length) return null
  const payload = await encryptText(target.html(), password)
  const publicTitle = target.attr('data-public-title')
  target.empty().append(
    '<form class="unlock" data-unlock>' +
      '<p>This post is protected.</p>' +
      '<label>Password <input type="password" name="password" autocomplete="current-password" required></label>' +
      '<button type="submit">Open</button>' +
      '<p class="unlock-error" role="alert" hidden>That password did not work.</p>' +
      '</form>',
  )
  if (publicTitle) target.find('[data-unlock]').prepend($('<h1></h1>').text(publicTitle))
  target.attr('data-payload', JSON.stringify(payload))
  return $.html()
}

function dropFromSitemaps(dist, urls) {
  for (const file of walk(dist, (name) => /^sitemap.*\.xml$/.test(name))) {
    const xml = readFileSync(file, 'utf8')
    const kept = xml.replace(/<url>[\s\S]*?<\/url>/g, (entry) => (urls.some((url) => entry.includes(`${url}</loc>`)) ? '' : entry))
    if (kept !== xml) writeFileSync(file, kept)
  }
}

export async function protectDist(dist, expected, password) {
  const urls = []
  for (const file of walk(dist, (name) => name === 'index.html')) {
    const locked = await protectHtml(readFileSync(file, 'utf8'), password)
    if (locked === null) continue
    writeFileSync(file, locked)
    urls.push(`/${path.relative(dist, path.dirname(file)).split(path.sep).join('/')}/`)
  }
  if (urls.length !== expected) {
    throw new Error(`expected ${expected} protected pages in the build but encrypted ${urls.length}`)
  }
  dropFromSitemaps(dist, urls)
  return urls
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const expected = countProtectedSources(path.join(ROOT, 'src/content/blog'))
  const urls = await protectDist(path.join(ROOT, 'dist'), expected, process.env.PROTECT_PASSWORD || DEFAULT_PASSWORD)
  console.log(`Protected pages: ${urls.length}`)
}
