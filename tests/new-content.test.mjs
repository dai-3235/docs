import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

function generate(...args) {
  const root = mkdtempSync(path.join(tmpdir(), 'content-'))
  cpSync('scripts/new-content.mjs', path.join(root, 'scripts/new-content.mjs'))
  cpSync('templates', path.join(root, 'templates'), { recursive: true })
  execFileSync('node', [path.join(root, 'scripts/new-content.mjs'), ...args])
  return (name) => readFileSync(path.join(root, 'src/content/blog', name), 'utf8')
}

test('a system design post starts as a protected draft with the full skeleton', () => {
  const read = generate('design', 'Design a sample system', '--protected', '--tags', 'a,b')

  const text = read('design-a-sample-system.md')
  assert.match(text, /^title: "Design a sample system"$/m)
  assert.match(text, /^draft: true$/m)
  assert.match(text, /^protected: true$/m)
  assert.match(text, /^tags: \[a, b\]$/m)
  for (const heading of ['## 1. Purpose and users', '## 2. Requirements', '## 11. Scale on demand', '## Open questions']) {
    assert.ok(text.includes(heading), heading)
  }
  assert.ok(!text.includes('{{'))
})

test('a system design post is open unless protection is asked for', () => {
  const text = generate('design', 'Open design')('open-design.md')

  assert.match(text, /^protected: false$/m)
  assert.match(text, /^tags: \[system-design\]$/m)
})

test('a switch before the title does not swallow it', () => {
  const text = generate('design', '--protected', 'Switch first')('switch-first.md')

  assert.match(text, /^protected: true$/m)
})

test('an ordinary post still comes from the short template', () => {
  const text = generate('post', 'Short note')('short-note.md')

  assert.match(text, /^draft: false$/m)
  assert.ok(!text.includes('Owner points'))
})
