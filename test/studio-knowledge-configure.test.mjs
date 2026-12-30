import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'

test('Studio configures, probes, searches and reopens all three knowledge providers', { timeout: 50_000 }, async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-studio-knowledge-'))
  const calls = []
  const services = createServer(async (req, res) => {
    const body = JSON.parse(Buffer.concat(await Array.fromAsync(req)))
    calls.push({ path: req.url, body, authorization: req.headers.authorization })
    const provider = req.url === '/v1/datasets/dify/retrieve' ? 'dify'
      : req.url === '/api/v1/retrieval' ? 'ragflow' : 'custom'
    const query = body.query ?? body.question
    const row = { id: 'chunk', document_id: 'policy', dataset_id: provider, content: 'fixture-private-text' }
    const entries = query === 'empty' ? [] : [row]
    const response = provider === 'dify' ? { records: entries.map(segment => ({ segment })) }
      : provider === 'ragflow' ? { code: 0, data: { chunks: entries } }
      : { dataset_id: 'custom', hits: entries }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(query === 'bad-response' ? { private: 'fixture-private-error' } : response))
  })
  const listening = once(services, 'listening')
  services.listen(0, '127.0.0.1')
  await listening
  t.after(async () => {
    await Promise.all([
      new Promise(resolve => services.close(resolve)),
      rm(workspace, { recursive: true, force: true }),
    ])
  })

  const hook = `
    const fetch = globalThis.fetch
    globalThis.fetch = (input, init) => {
      const url = new URL(input)
      if (!['dify.example.org', 'ragflow.example.org', 'custom.example.org'].includes(url.hostname))
        throw Error('Unexpected outbound call')
      return fetch('http://127.0.0.1:${services.address().port}' + url.pathname, init)
    }
  `
  async function wizard() {
    const child = spawn(process.execPath, [
      '--import', 'data:text/javascript,' + encodeURIComponent(hook),
      fileURLToPath(new URL('../examples/templates/configure/server.mjs', import.meta.url)),
    ], { cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'] })
    const exit = once(child, 'exit')
    let errors = ''
    child.stderr.on('data', chunk => { errors += chunk })
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill()
      await exit
    })
    const lines = createInterface({ input: child.stdout })
    let address
    for await (const line of lines) {
      if (line.startsWith('http://127.0.0.1:')) {
        address = new URL(line)
        break
      }
    }
    assert.ok(address, errors)
    async function post(route, body, expected = 200) {
      const result = await fetch(address.origin + '/api/' + route, {
        method: 'POST', headers: {
          origin: address.origin, authorization: 'Bearer ' + address.hash.slice(1),
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      })
      const text = await result.text()
      assert.equal(result.status, expected, text)
      assert.doesNotMatch(text, /fixture-private|fixture-key|fixture-rotated-key|fixture-model-key|internal\/retrieve/)
      if (route !== 'manage') assert.doesNotMatch(text, /example\.org/)
      return JSON.parse(text)
    }
    return { post, exit }
  }

  const tenant = 'alpha', app = 'assistant', user = 'employee'
  for (const [index, provider] of ['dify', 'ragflow', 'custom'].entries()) {
    const source = {
      ref: provider, name: 'Fixture ' + provider, revision: 1, provider, datasetId: provider,
      baseURL: 'https://' + provider + '.example.org' + (provider === 'custom' ? '/internal/retrieve/' : ''),
      apiKey: 'fixture-key', apps: [app],
      ...(provider === 'ragflow' ? { scope: 'documents', grants: [{ user, documents: ['policy'] }] }
        : { scope: 'dataset', readers: [user] }),
    }
    const { post, exit } = await wizard()
    const check = { app, sourceRef: source.ref, user, query: 'policy' }
    const probe = await post('knowledge', { tenant, source, cases: [{ ...check, kind: 'probe', query: 'empty', limit: 1 }] })
    assert.equal(probe.cases[0].status, 'connected')
    assert.equal(probe.cases[0].returned, 0)
    assert.equal(probe.passed, true)
    const trial = await post('knowledge', { tenant, source, cases: [{ ...check, kind: 'trial' }] })
    assert.equal(trial.cases[0].status, 'retrieved')
    assert.equal(trial.cases[0].returned, 1)
    const beforeFull = calls.length
    const full = await post('knowledge', {
      tenant, source, cases: [
        { ...check, kind: 'hit', documentId: 'policy' }, { ...check, kind: 'denied', user: 'guest' },
        { ...check, kind: 'recheck' },
      ],
    })
    assert.deepEqual(full.cases.map(row => row.status), ['hit', 'denied', 'rechecked'])
    assert.equal(calls.length - beforeFull, 3)
    const invalid = await post('knowledge', { tenant, source, cases: [{ ...check, kind: 'probe', query: 'bad-response' }] })
    assert.equal(invalid.cases[0].status, 'invalid_output')
    await post('knowledge', { tenant, source, cases: [{ ...check, sourceRef: 'other', kind: 'trial' }] }, 400)
    const model = {
      id: 'model', model: 'deepseek-v4-flash', protocol: 'deepseek', name: 'Model', apps: [app],
      apiKey: 'fixture-model-key', rates: { inputPerMillion: 1, outputPerMillion: 1 },
    }
    const draft = { app, user, source, ...(index ? { existingRoute: 'model' } : {
      profile: { mode: 'local', tenant, admin: 'operator', port: 18717, appPort: 18718, origin: '', publishOrigin: '' },
      route: model,
    }) }
    await post('check', draft)
    await post('save', draft)
    await exit
  }
  const last = await wizard()
  const list = await last.post('manage', { type: 'list' })
  assert.deepEqual(list.items.filter(item => item.kind === 'knowledge').map(item => item.id), ['dify', 'ragflow', 'custom'])
  for (const sourceRef of ['dify', 'ragflow', 'custom']) {
    const response = await last.post('knowledge', {
      sourceRef, cases: [{ sourceRef, app, user, query: 'policy', kind: 'trial' }],
    })
    assert.equal(response.cases[0].status, 'retrieved')
  }
  assert.ok(calls.every(row => row.authorization === 'Bearer fixture-key'))
  assert.deepEqual(calls.find(row => row.path === '/api/v1/retrieval').body.document_ids, ['policy'])
  assert.deepEqual(calls.find(row => row.path === '/internal/retrieve/').body,
    { query: 'empty', dataset_id: 'custom', limit: 1, tenant, user })
  const config = join(workspace, '.studio', 'sessions.json')
  const sessions = JSON.parse(await readFile(config, 'utf8'))
  sessions.resources.knowledgeSources.push({
    ref: 'all', name: 'Combined', revision: 1, apps: [app], scope: 'federated',
    sources: ['dify', 'ragflow', 'custom'],
  })
  await writeFile(config + '.updated', JSON.stringify(sessions), { mode: 0o600 })
  await rename(config + '.updated', config)
  await last.post('knowledge', {
    sourceRef: 'custom', cases: [{ sourceRef: 'custom', app, user, query: 'policy', kind: 'trial' }],
  }, 400)
  const reopened = await wizard()
  const grouped = await reopened.post('manage', { type: 'list' })
  assert.deepEqual(grouped.items.find(item => item.id === 'all').current.users, [user])
  const result = await reopened.post('knowledge', {
    sourceRef: 'all', cases: [{ sourceRef: 'all', app, user, query: 'policy', kind: 'hit', documentId: 'policy' }],
  })
  assert.equal(result.cases[0].hits, 3)

  function change(type, extra = {}) {
    return { type, kind: 'knowledge', id: 'custom', ...extra }
  }
  async function previewChange(wizard, draft) {
    return wizard.post('knowledge', {
      sourceRef: 'custom', change: draft,
      cases: [{ sourceRef: 'custom', app, user, query: 'policy', kind: 'probe' }],
    })
  }
  const before = await readFile(config, 'utf8')
  assert.equal((await previewChange(reopened, change('rotate', { credential: 'fixture-rotated-key' }))).passed, true)
  assert.equal(calls.at(-1).authorization, 'Bearer fixture-rotated-key')
  assert.equal(await readFile(config, 'utf8'), before, 'preview of a rotation must not save')
  const rotate = await reopened.post('manage', { ...change('rotate', { credential: 'fixture-rotated-key' }), confirmed: true })
  assert.equal(rotate.impact.requiresRepublish, false)
  assert.deepEqual(rotate.impact.references, ['custom', 'all'])
  await reopened.exit
  const saved = async () => JSON.parse(await readFile(config, 'utf8'))
  const custom = sessions => sessions.resources.knowledgeSources.find(row => row.ref === 'custom')
  assert.equal(custom(await saved()).revision, 1)
  assert.equal(custom(await saved()).apiKey, 'fixture-rotated-key')

  const editor = await wizard()
  const update = change('update', { changes: {
    name: 'Updated', baseURL: 'https://custom.example.org/next/retrieve', datasetId: 'custom', timeoutMs: 2500,
  } })
  assert.equal((await previewChange(editor, update)).cases[0].status, 'connected')
  assert.equal(calls.at(-1).path, '/next/retrieve')
  assert.equal(custom(await saved()).revision, 1)
  const updated = await editor.post('manage', { ...update, confirmed: true })
  assert.equal(updated.impact.requiresRepublish, true)
  assert.deepEqual(updated.impact.configuredApps, [app])
  await editor.exit
  assert.equal(custom(await saved()).revision, 2)
  assert.equal(custom(await saved()).baseURL, 'https://custom.example.org/next/retrieve')
  assert.deepEqual(custom(await saved()).readers, [user])

  const revoke = await wizard()
  const removed = await revoke.post('manage', { ...change('revoke', { user }), confirmed: true })
  assert.equal(removed.removed, false)
  assert.equal(removed.impact.requiresRepublish, true)
  await revoke.exit
  assert.deepEqual(custom(await saved()).readers, [])
  assert.ok((await saved()).resources.knowledgeSources.some(row => row.ref === 'all'))
  const final = await wizard()
  const beforeDenied = calls.length
  for (const sourceRef of ['custom','all']) {
    const denied = await final.post('knowledge', {
      sourceRef, cases: [{ sourceRef, app, user, query: 'policy', kind: 'trial' }],
    })
    assert.equal(denied.cases[0].status, 'denied')
  }
  assert.equal(calls.length, beforeDenied)
  const revokeDocument = await final.post('manage', {
    type: 'revoke', kind: 'knowledge', id: 'ragflow', user, confirmed: true,
  })
  assert.equal(revokeDocument.removed, false)
  await final.exit
  const ragflow = (await saved()).resources.knowledgeSources.find(row => row.ref === 'ragflow')
  assert.deepEqual(ragflow.grants, [])
  const afterDocumentRevoke = await wizard()
  const denied = await afterDocumentRevoke.post('knowledge', {
    sourceRef: 'ragflow', cases: [{ sourceRef: 'ragflow', app, user, query: 'policy', kind: 'probe' }],
  })
  assert.equal(denied.cases[0].status, 'denied')
  assert.equal(calls.length, beforeDenied)
})
