import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

test('single-file UI embeds both assets with matching browser CSP hashes', async () => {
  const html = await readFile(new URL('../dist/knowledge-check.html', import.meta.url), 'utf8')
  const policy = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)?.[1]
  assert.match(policy, /default-src 'none'/)
  assert.match(policy, /connect-src 'none'/)
  for (const tag of ['style', 'script']) {
    const content = html.split('<' + tag + '>')[1]?.split('</' + tag + '>')[0]
    assert.ok(content && content.length > 1000)
    const hash = createHash('sha256').update(content.replace(/\r\n?/g, '\n')).digest('base64')
    assert.ok(policy.includes(tag + "-src 'sha256-" + hash + "'"))
  }
})
