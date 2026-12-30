import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import test from 'node:test'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import {
  createConsoleHandler, createEnterpriseConsole, createModelGateway, createPublishedAppHandler,
  parseStudioKnowledgeSettings,
} from '@yuhangwu97/dsh-app-studio'

const tenant = 'fixture'
const providers = ['dify', 'ragflow', 'custom']
const applications = [...providers, 'combined']
const appId = source => 'policy-' + source
const sourceText = {
  dify: '差旅报销须在 30 天内提交。',
  ragflow: '休假申请须提前 3 天提交。',
  custom: '设备交接须登记资产编号。',
}
const expectedIds = Object.fromEntries(providers.map(provider => [provider, provider + ':staff:policy#chunk']))
const credential = user => 'fixture-' + user

async function listen(t, handler) {
  const server = createServer()
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening
  const origin = 'http://127.0.0.1:' + server.address().port
  server.on('request', handler(origin))
  return origin
}

async function setup(t) {
  const calls = []
  const upstream = await listen(t, () => async (req, res) => {
    const body = JSON.parse(Buffer.concat(await Array.fromAsync(req)))
    const provider = ({
      '/v1/datasets/staff/retrieve': 'dify', '/api/v1/retrieval': 'ragflow',
      '/internal/search': 'custom', '/chat/completions': 'model',
    })[req.url]
    assert.ok(provider)
    calls.push({ provider, body, authorization: req.headers.authorization })
    const row = { id: 'chunk', document_id: 'policy', content: sourceText[provider], dataset_id: 'staff' }
    let result
    if (provider === 'model') {
      const prompt = body.messages.at(-1).content
      const { passages } = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1))
      const content = JSON.stringify({
        answer: passages.map(passage => passage.text).join(' '),
        citations: passages.map(passage => passage.number),
      })
      result = {
        model: 'local-fixture', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }
    } else if (provider === 'dify') result = { records: [{ segment: row }] }
    else if (provider === 'ragflow') result = { code: 0, data: { chunks: [row] } }
    else result = { dataset_id: 'staff', hits: [row] }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(result))
  })

  // Enforce the production HTTPS configuration parser, then route the four
  // fixture domains to the local protocol server. No external network call.
  const send = globalThis.fetch
  const fixtureHosts = new Set([...providers, 'model'].map(name => name + '.example.org'))
  t.mock.method(globalThis, 'fetch', (input, init) => {
    const url = new URL(input)
    if (fixtureHosts.has(url.hostname)) return send(upstream + url.pathname, init)
    assert.equal(url.hostname, '127.0.0.1')
    return send(input, init)
  })
  const sources = providers.map(provider => ({
    provider, ref: provider, name: provider, revision: 1, apps: [appId(provider), appId('combined')],
    baseURL: 'https://' + provider + '.example.org' + (provider === 'custom' ? '/internal/search' : ''),
    apiKey: 'fixture-source-key', datasetId: 'staff',
    ...(provider === 'ragflow' ? { scope: 'documents', grants: [{ user: 'reader', documents: ['policy'] }] }
      : { scope: 'dataset', readers: ['reader'] }),
  }))
  sources.push({
    ref: 'combined', name: 'Combined', revision: 1, apps: [appId('combined')],
    scope: 'federated', sources: providers,
  })
  const { providers: models } = createModelGateway({
    tenant, routes: [{
      id: 'local-model', name: 'Local protocol fixture', model: 'local-fixture', protocol: 'openai',
      baseURL: 'https://model.example.org', apiKey: 'fixture-model-key',
      apps: applications.map(appId), rates: { inputPerMillion: 1, outputPerMillion: 1 },
    }],
  })
  const console = createEnterpriseConsole({
    tenant, store: memoryCheckpointStore(), providers: models,
    studio: { knowledgeRegistry: parseStudioKnowledgeSettings(tenant, sources) },
  })
  const roles = { admin: 'admin', reader: 'member', 'source-denied': 'member', 'app-denied': 'member' }
  await console.bootstrap({
    members: Object.entries(roles).map(([id, role]) => ({ id, name: id, department: 'test', role, active: true })),
    apps: [],
  })
  const authenticate = (token, users) => {
    const user = users.find(user => credential(user) === token)
    return user ? { tenant, user } : null
  }
  const adminOrigin = await listen(t, origin => createConsoleHandler({
    console, origin, authenticate: token => authenticate(token, ['admin']),
  }))
  const employeeOrigin = await listen(t, origin => {
    const published = createPublishedAppHandler({
      tenants: [console], origin, embedOrigins: [origin],
      authenticate: token => authenticate(token, ['reader', 'source-denied', 'app-denied']),
      allow: (principal, app) => principal.user !== 'app-denied' && applications.map(appId).includes(app),
    })
    return (req, res) => {
      if (process.env.DSH_TEST_CHROME && req.url === '/fixture-browser-check') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        return res.end(browserDriver())
      }
      return published(req, res)
    }
  })
  async function http(origin, path, user, body, expected = 200) {
    const response = await fetch(origin + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        ...(user && { authorization: 'Bearer ' + credential(user) }),
        'x-console-tenant': tenant,
        ...(body && { origin, 'content-type': 'application/json' }),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(5000),
    })
    const result = await response.json()
    assert.equal(response.status, expected, JSON.stringify(result))
    return result
  }
  return {
    calls, employeeOrigin,
    state: () => http(adminOrigin, '/api/state', 'admin'),
    async act(action) {
      const { version } = await this.state()
      return http(adminOrigin, '/api/action', 'admin', { ...action, version })
    },
    run: (source, user, status) => http(employeeOrigin, '/api/apps/' + appId(source) + '/run', user,
      { input: '制度是怎么规定的？', requestId: randomUUID() }, status),
  }
}

function browserDriver() {
  return `<!doctype html><meta charset="utf-8"><output id="fixture-result"></output><script>
    const result = document.querySelector('output');
    const until = async (ready) => {
      for (let i = 0; i < 200; i++) {
        if (ready()) return;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw Error('Timed out waiting for employee page');
    };
    async function run() {
      for (const source of ${JSON.stringify(applications)}) {
        const frame = document.createElement('iframe');
        const ready = new Promise(resolve => frame.onload = resolve);
        frame.src = '/apps/policy-' + source + '?tenant=fixture';
        document.body.append(frame);
        await ready;
        const by = id => frame.contentDocument.getElementById(id);
        const submit = user => {
          by('token').value = 'fixture-' + user;
          by('input').value = '制度是怎么规定的？';
          by('run').requestSubmit();
        };
        submit('reader');
        await until(() => by('status').textContent === '已完成');
        const expected = source === 'combined' ? Object.values(${JSON.stringify(sourceText)}) : [${JSON.stringify(sourceText)}[source]];
        if (!expected.every(text => by('output').textContent.includes(text)))
          throw Error('Answer missing for ' + source);
        if (by('citations').hidden || by('citation-list').children.length !== expected.length)
          throw Error('Citations missing for ' + source);
        if (![...by('citation-list').children].every(el => el.textContent.includes('资料版本 sha256:')))
          throw Error('Citation revision missing for ' + source);
        if (source === 'combined' && !${JSON.stringify(providers)}.every(name =>
          by('citation-list').textContent.includes('federated:' + name + ':')))
          throw Error('Combined citation refs missing');
        submit('source-denied');
        await until(() => by('status').textContent === '未完成');
        if (!by('citations').hidden || by('citation-list').children.length ||
            expected.some(text => by('output').textContent.includes(text)))
          throw Error('Denied result retained evidence for ' + source);
        if (!by('output').textContent.includes('访问权限')) throw Error('Missing access denied feedback');
        frame.remove();
      }
      result.textContent = 'STUDIO_PUBLISHED_BROWSER_PASS';
    }
    run().catch(error => result.textContent = 'STUDIO_PUBLISHED_BROWSER_FAIL ' + error.message);
  </script>`
}

test('Studio publishes protected knowledge workflows for Dify, RAGFlow and custom RAG', { timeout: 45_000 }, async t => {
  const fixture = await setup(t)
  for (const source of applications) {
    const id = appId(source)
    await fixture.act({ type: 'install', template: 'policy', id, name: source, budget: 10000 })
    const steps = [{ kind: 'knowledgeAnswer', label: '受保护知识问答', instruction: '', knowledgeRef: source }]
    await fixture.act({ type: 'flow', id, steps, publish: false })
    assert.deepEqual(await fixture.run(source, 'reader', 403), { code: 'DENIED' })
    await fixture.act({ type: 'flow', id, steps, publish: true })

    const expected = source === 'combined' ? providers : [source]
    const { output, revision, citations } = await fixture.run(source, 'reader')
    assert.ok(revision > 0)
    assert.equal(output, expected.map(name => sourceText[name]).join(' '))
    assert.deepEqual(citations, expected.map(name => ({
      id: (source === 'combined' ? 'federated:' + name + ':' : '') + expectedIds[name],
      revision: 'sha256:' + createHash('sha256').update(sourceText[name]).digest('hex'),
    })))
    const callCount = fixture.calls.length
    for (const role of ['source-denied', 'app-denied']) {
      assert.deepEqual(await fixture.run(source, role, 403), { code: 'DENIED' })
    }
    assert.equal(fixture.calls.length, callCount, 'denials must not query upstream or the model')
  }
  assert.ok(fixture.calls.filter(row => row.provider === 'ragflow').every(row =>
    JSON.stringify(row.body.document_ids) === '["policy"]'))
  assert.ok(fixture.calls.filter(row => row.provider === 'custom').every(row =>
    row.body.tenant === tenant && row.body.user === 'reader'))
  assert.equal(fixture.calls.filter(row => row.provider === 'model').length, applications.length)

  if (process.env.DSH_TEST_CHROME) {
    const profile = await mkdtemp(join(tmpdir(), 'dsh-published-chrome-'))
    try {
      const { stdout } = await promisify(execFile)(process.env.DSH_TEST_CHROME, [
        '--headless', '--no-first-run', '--disable-background-networking', '--user-data-dir=' + profile,
        '--dump-dom', '--virtual-time-budget=25000', fixture.employeeOrigin + '/fixture-browser-check',
      ], { timeout: 30000 })
      assert.equal(stdout.match(/<output id="fixture-result">([^<]*)<\/output>/)?.[1], 'STUDIO_PUBLISHED_BROWSER_PASS')
      t.diagnostic('Chrome verified answer, citation IDs and revisions, denied feedback and cleared citations on all four published pages.')
    } finally {
      await rm(profile, { recursive: true, force: true })
    }
  }
})
