import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

test('private deployment entrypoints link against the built SDK', async () => {
  const server = await import('../deploy/tenant/server.mjs')
  await import('../deploy/tenant/private.mjs')
  assert.equal(typeof server.startWorker, 'function')
})

test('official preflight only reads the catalog and a typo never sends a request', () => {
  const hook = `
    import assert from 'node:assert/strict'
    import { writeSync } from 'node:fs'
    globalThis.fetch = async (url, request) => {
      writeSync(2, 'fetch\\n')
      assert.equal(url, 'https://api.deepseek.com/models')
      assert.equal(request.method, 'GET')
      assert.equal(request.redirect, 'error')
      return Response.json({ object: 'list', data: [
        { id: 'deepseek-v4-flash', object: 'model', owned_by: 'deepseek' },
      ] })
    }
  `
  const run = (option) => spawnSync(process.execPath, [
    '--import', 'data:text/javascript,' + encodeURIComponent(hook),
    'examples/live.mjs', '--official', option, '--json',
  ], { env: { ...process.env, DEEPSEEK_API_KEY: 'fixture', DSH_APP_MODEL: 'deepseek-v4-flash' }, encoding: 'utf8' })
  const preflight = run('--preflight')
  assert.equal(preflight.status, 0, preflight.stderr + preflight.stdout)
  assert.equal(preflight.stderr, 'fetch\n')
  assert.equal(JSON.parse(preflight.stdout).mode, 'preflight')
  const typo = run('--prefligth')
  assert.equal(typo.status, 1)
  assert.equal(typo.stderr, '')
  assert.equal(JSON.parse(typo.stdout).code, 'INVALID_INPUT')
})
