import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import { createConsoleHandler, createEnterpriseConsole, createPublishedAppHandler } from '@yuhangwu97/dsh-app-studio'
import { bindResources } from '../examples/templates/studio-access.mjs'
import { knowledgeReaderCheck } from '../examples/templates/knowledge-access.mjs'

test('Studio configures, probes, searches and reopens all three knowledge providers', { timeout: 65000 }, async t => {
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


  // Boot the same file-backed reader used by the deployed host. Keep both
  // listeners, the store, published revisions, and the employee sessions alive.
  const live = await saved()
  const groupApp = 'assistant-group'
  for (const entry of live.resources.knowledgeSources) {
    entry.apps.push(groupApp)
    if (entry.readers) entry.readers.push('other-reader')
    if (entry.grants) entry.grants.push({ user: 'other-reader', documents: ['policy'] })
  }
  await writeFile(config + '.updated', JSON.stringify(live), { mode: 0o600 })
  await rename(config + '.updated', config)
  const policyFile = join(workspace, '.studio/knowledge-access/revocations.json')
  const realFetch = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (input, init) => {
    const url = new URL(input)
    if (['dify.example.org', 'ragflow.example.org', 'custom.example.org'].includes(url.hostname))
      return realFetch('http://127.0.0.1:' + services.address().port + url.pathname, init)
    assert.equal(url.hostname, '127.0.0.1')
    return realFetch(input, init)
  })
  const store = memoryCheckpointStore()
  const { studio } = bindResources({ ...live.resources, tenant, store }, [], undefined,
    knowledgeReaderCheck(tenant, policyFile))
  let models = 0
  let pauseModel
  const console = createEnterpriseConsole({
    tenant, store, studio, providers: [{
      id: 'stub', name: 'Local model fixture', model: 'fixture', knowledgeBinding: () => 'fixture',
      rates: { inputPerMillion: 1, outputPerMillion: 1 },
      async execute({ input }) {
        models++
        if (input.includes('hold-answer') && pauseModel) await pauseModel()
        return { text: JSON.stringify({ answer: 'fixture answer', citations: [1] }),
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, cacheReadTokens: 0 } }
      },
    }],
  })
  await console.bootstrap({
    members: ['operator', user, 'other-reader'].map(id => ({
      id, name: id, role: id === 'operator' ? 'admin' : 'member', department: 'fixture', active: true,
    })),
    apps: [],
  })
  async function listen(build) {
    const server = createServer()
    t.after(() => { server.close(); server.closeAllConnections() })
    const listening = once(server, 'listening')
    server.listen(0, '127.0.0.1')
    await listening
    const origin = 'http://127.0.0.1:' + server.address().port
    server.on('request', build(origin))
    return origin
  }
  const adminOrigin = await listen(origin => createConsoleHandler({
    console, origin, authenticate: token => token === 'operator' ? { tenant, user: token } : null,
  }))
  const employeeOrigin = await listen(origin => createPublishedAppHandler({
    tenants: [console], origin, allow: () => true,
    authenticate: token => [user, 'other-reader'].includes(token) ? { tenant, user: token } : null,
  }))
  function post(origin, route, token, body) {
    return fetch(origin + route, { method: 'POST', signal: AbortSignal.timeout(10000), headers: {
      origin, authorization: 'Bearer ' + token, 'x-console-tenant': tenant, 'content-type': 'application/json',
    }, body: JSON.stringify(body) })
  }
  async function adminAction(action) {
    const state = await fetch(adminOrigin + '/api/state', { headers: { authorization: 'Bearer operator' } })
    const response = await post(adminOrigin, '/api/action', 'operator', { ...action, version: (await state.json()).version })
    assert.equal(response.status, 200, await response.text())
  }
  for (const [id, ref] of [[app, 'custom'], [groupApp, 'all']]) {
    await adminAction({ type: 'install', version: 1, id, name: id, template: 'policy', budget: 10000 })
    await adminAction({ type: 'flow', id, publish: true,
      steps: [{ kind: 'knowledgeAnswer', label: 'Knowledge', knowledgeRef: ref, instruction: '' }] })
  }
  const oldLink = employeeOrigin + '/apps/' + app + '?tenant=' + tenant
  const ask = (id, token, input = 'policy') =>
    post(employeeOrigin, '/api/apps/' + id + '/run', token, { input, requestId: randomUUID() })
  const initial = await ask(app, user)
  const initialBody = await initial.json()
  assert.equal(initial.status, 200, JSON.stringify(initialBody))
  const { revision } = initialBody
  assert.equal((await ask(groupApp, user)).status, 200)
  let unpause
  let modelStarted
  const started = new Promise(resolve => { modelStarted = resolve })
  pauseModel = () => new Promise(resolve => { unpause = resolve; modelStarted() })
  const inFlight = ask(app, user, 'hold-answer')
  t.after(() => unpause?.())
  await Promise.race([started, inFlight.then(async response => {
    assert.fail('Question completed before reaching the model: ' + await response.text())
  })])

  const revoke = await wizard()
  const oldSessions = await readFile(config, 'utf8')
  const revoked = await revoke.post('manage', { ...change('revoke', { user }), confirmed: true })
  assert.equal(revoked.liveKnowledge, true)
  await revoke.exit
  assert.equal(await readFile(config, 'utf8'), oldSessions)
  const beforeDenied = calls.length
  const modelCount = models
  assert.equal((await fetch(oldLink)).status, 200)
  for (const id of [app, groupApp]) {
    const denied = await ask(id, user)
    assert.equal(denied.status, 403)
    assert.deepEqual(await denied.json(), { code: 'DENIED' })
  }
  unpause()
  assert.equal((await inFlight).status, 403)
  assert.equal(calls.length, beforeDenied)
  assert.equal(models, modelCount)
  const stillAllowed = await ask(app, 'other-reader')
  assert.equal(stillAllowed.status, 200)
  assert.equal((await stillAllowed.json()).revision, revision)
  assert.equal((await ask(groupApp, 'other-reader')).status, 200)

  const final = await wizard()
  const listing = await final.post('manage', { type: 'list' })
  assert.deepEqual(listing.items.find(row => row.id === 'all').current.users, ['other-reader'])
  const n = calls.length
  for (const sourceRef of ['custom', 'all']) {
    const denied = await final.post('knowledge', {
      sourceRef, cases: [{ sourceRef, app, user, query: 'policy', kind: 'trial' }],
    })
    assert.equal(denied.cases[0].status, 'denied')
  }
  assert.equal(calls.length, n)

  const revokeDocument = await final.post('manage', {
    type: 'revoke', kind: 'knowledge', id: 'ragflow', user, confirmed: true,
  })
  assert.equal(revokeDocument.liveKnowledge, true)
  await final.exit
  assert.equal(await readFile(config, 'utf8'), oldSessions)
  assert.deepEqual(JSON.parse(await readFile(policyFile, 'utf8')).revoked,
    [{ ref: 'custom', user }, { ref: 'ragflow', user }])
  // An unavailable policy must not restore even an otherwise authorized reader.
  await rename(policyFile, policyFile + '.unavailable')
  const denied = await ask(app, 'other-reader')
  assert.equal(denied.status, 403)
  assert.equal(calls.length, n)
})
