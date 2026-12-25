import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createNextProxyHandler,
  createReactApproval,
  createReactServerUi,
  createReactStreamingChat,
  createReactUi,
  createStreamingChat,
  createVueUi,
  createVueStreamingChat,
  parseUiNdjson,
  parseUiSse,
  renderApprovalCard,
  renderArtifact,
  renderArtifacts,
  renderCitations,
  renderToolCall,
} from '../dist/gateway/index.js'
import { createReactChat, createVueChat } from '../dist/gateway/client.js'

const h = (tag, attrs, ...children) => ({
  tag, attrs: attrs ?? {}, children: children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false),
})
const textOf = node => typeof node === 'string' ? node : (node?.children ?? []).map(textOf).join('')
function walk(node, fn) {
  if (typeof node === 'string' || node === null || node === undefined) return
  fn(node)
  for (const child of node.children ?? []) walk(child, fn)
}
const nodes = (root, tag) => { const out = []; walk(root, node => { if (node.tag === tag) out.push(node) }); return out }
const waitFor = async (check, label = 'condition') => {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > 2000) throw new Error('timed out waiting for ' + label)
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

test('ApprovalCard renders safe fields, state-specific actions, disabled/busy and errors without extra payloads', () => {
  let approved = 0
  let rejected = 0
  const secret = 'RAW-APPROVAL-SECRET'
  const node = renderApprovalCard(h, {
    id: 'req-1', state: 'pending', tool: 'orders.refund', summary: 'Refund A1', requester: 'lin',
    createdAt: '2026-01-01T00:00:00.000Z', args: { secret }, token: secret,
    onApprove: () => { approved++ }, onReject: () => { rejected++ },
  })
  assert.equal(node.attrs['data-dsh-approval'], '')
  assert.equal(node.attrs['data-state'], 'pending')
  const text = textOf(node)
  assert.match(text, /Refund A1/); assert.match(text, /orders\.refund/); assert.match(text, /lin/)
  assert.equal(text.includes(secret), false, 'unknown payload fields are never rendered')
  assert.equal(nodes(node, 'script').length, 0)
  const buttons = nodes(node, 'button')
  assert.equal(buttons.length, 2)
  const approve = buttons.find(button => button.attrs['data-action'] === 'approve')
  const reject = buttons.find(button => button.attrs['data-action'] === 'reject')
  assert.equal(approve.attrs.disabled, false); assert.equal(reject.attrs.disabled, false)
  approve.attrs.onClick(); reject.attrs.onClick()
  assert.equal(approved, 1); assert.equal(rejected, 1)

  const busy = renderApprovalCard(h, { state: 'pending', summary: 'x', busy: true, onApprove: () => {} })
  assert.ok(nodes(busy, 'button').every(button => button.attrs.disabled === true))
  assert.match(textOf(busy), /正在提交/)
  const submitting = renderApprovalCard(h, { state: 'submitting', summary: 'x', onApprove: () => {} })
  assert.ok(nodes(submitting, 'button').every(button => button.attrs.disabled === true))
  for (const state of ['approved', 'rejected', 'expired', 'completed', 'failed']) {
    const done = renderApprovalCard(h, { state, summary: 'done', onApprove: () => {} })
    assert.equal(done.attrs['data-state'], state)
    assert.equal(nodes(done, 'button').length, 0)
  }
  const error = renderApprovalCard(h, { state: 'error', summary: 'x', error: '操作失败，请刷新后重试' })
  assert.equal(error.attrs['data-state'], 'error')
  assert.ok(nodes(error, 'p').some(p => p.attrs.role === 'alert' && textOf(p).includes('请刷新')))
  assert.equal(renderApprovalCard(h, { state: 'bogus', summary: 'x' }).attrs['data-state'], 'error')
})

test('ToolCallCard renders statuses, redacts/truncates input and result, and never emits raw HTML', () => {
  const input = { orderId: 'A1', token: 'input-secret', note: 'x'.repeat(500) }
  const running = renderToolCall(h, { name: 'lookup_order', status: 'running', input })
  const runningText = textOf(running)
  assert.equal(running.attrs['data-status'], 'running')
  assert.match(runningText, /lookup_order/); assert.match(runningText, /A1/)
  assert.equal(runningText.includes('input-secret'), false)
  assert.match(runningText, /\[redacted\]/)
  const pre = nodes(running, 'pre')[0]
  assert.ok(textOf(pre).length <= 300, 'input summary is bounded')

  const success = renderToolCall(h, {
    name: 'lookup_order', status: 'success', input: { id: 'A2' },
    result: 'token=result-secret ' + 'y'.repeat(2000), maxLength: 80,
  })
  const resultText = textOf(nodes(success, 'pre').find(node => node.attrs['data-result'] !== undefined))
  assert.equal(resultText.includes('result-secret'), false)
  assert.match(resultText, /\[redacted\]/)
  assert.ok(resultText.length <= 80)

  const failure = renderToolCall(h, { name: 'lookup_order', status: 'error', error: '<script>alert(1)</script> secret=zzz' })
  assert.equal(nodes(failure, 'script').length, 0)
  assert.equal(textOf(failure).includes('zzz'), false)
  assert.ok(nodes(failure, 'p').some(p => p.attrs.role === 'alert'))
})

test('Citations dedupe by id/url, number sources, and only link safe http(s) URLs', () => {
  const node = renderCitations(h, {
    title: '来源', citations: [
      { id: 's1', title: 'Handbook', url: 'https://example.com/handbook', revision: 'r2' },
      { id: 's1', title: 'Handbook duplicate', url: 'https://example.com/handbook' },
      { id: 's2', title: '<script>x</script>', url: 'javascript:alert(1)' },
      { id: 's3', title: 'Creds', url: 'https://user:pass@example.com/private' },
      { title: 'Handbook again', url: 'https://example.com/handbook' },
      { id: 's4', title: 'Docs', url: 'http://example.com/docs' },
    ],
  })
  assert.equal(nodes(node, 'script').length, 0)
  const items = nodes(node, 'li')
  assert.equal(items.length, 4, 'duplicate id and duplicate url are removed; unsafe urls stay as text')
  assert.deepEqual(items.map(item => item.attrs.value), [1, 2, 3, 4])
  const links = nodes(node, 'a')
  assert.equal(links.length, 2)
  for (const link of links) {
    assert.equal(link.attrs.rel, 'noopener noreferrer')
    assert.equal(link.attrs.target, '_blank')
    assert.match(link.attrs.href, /^https?:\/\//)
  }
  const text = textOf(node)
  assert.equal(text.includes('<script>x</script>') ? nodes(node, 'script').length : 0, 0)
  assert.match(text, /Handbook/); assert.match(text, /来源/)
  assert.equal(nodes(node, 'span').length, 2, 'javascript: and credential URLs render as plain text')
})

test('Artifacts render text/markdown/file/card safely with trusted links and redacted card fields', () => {
  const text = renderArtifact(h, { type: 'text', title: 'Note', text: 'hello <b>world</b>' })
  assert.equal(nodes(text, 'b').length, 0)
  assert.match(textOf(text), /hello <b>world<\/b>/)
  const markdown = renderArtifact(h, { type: 'markdown', title: 'Md', text: '# Title\n<script>alert(1)</script>' })
  assert.equal(nodes(markdown, 'script').length, 0)
  assert.equal(nodes(markdown, 'h1').length, 0, 'markdown is not parsed to HTML')
  assert.match(textOf(markdown), /不解析 HTML/)

  const file = renderArtifact(h, { type: 'file', title: 'Report', filename: 'report.pdf', mimeType: 'application/pdf', size: 2048, url: 'https://example.com/report.pdf' })
  const link = nodes(file, 'a')[0]
  assert.equal(link.attrs.rel, 'noopener noreferrer')
  assert.match(textOf(file), /report\.pdf/); assert.match(textOf(file), /2\.0 KB/)
  const unsafeFile = renderArtifact(h, { type: 'file', filename: 'x', url: 'javascript:alert(1)' })
  assert.equal(nodes(unsafeFile, 'a').length, 0)
  assert.equal(nodes(unsafeFile, 'script').length, 0)

  const card = renderArtifact(h, { type: 'card', title: 'Order', fields: { id: 'A1', total: 12, paid: true, token: 'card-secret', nested: { x: 1 } } })
  const cardText = textOf(card)
  assert.match(cardText, /A1/); assert.match(cardText, /total/); assert.equal(cardText.includes('card-secret'), false)
  assert.match(cardText, /\[redacted\]/)
  assert.equal(nodes(card, 'dl').length, 1)

  const list = renderArtifacts(h, { artifacts: Array.from({ length: 25 }, (_, i) => ({ type: 'text', title: 'a' + i, text: 'x' })) })
  assert.equal(nodes(list, 'article').length, 20, 'artifact list is bounded')
})

test('React/Vue UI wrappers render the same safe components and compose with existing chat factories', () => {
  const reactUi = createReactUi({ createElement: h })
  const approval = reactUi.ApprovalCard({ state: 'approved', summary: 'ok' })
  assert.equal(approval.attrs['data-dsh-approval'], '')
  assert.equal(reactUi.ToolCallCard({ name: 'x', status: 'success', result: 'r' }).attrs['data-dsh-tool-call'], '')
  assert.equal(reactUi.Citations({ citations: [{ id: 'a', title: 'A' }] }).attrs['data-dsh-citations'], '')
  assert.equal(reactUi.Artifacts({ artifacts: [{ type: 'text', text: 'x' }] }).attrs['data-dsh-artifacts'], '')
  const reactApproval = createReactApproval({ createElement: h })
  assert.equal(reactApproval({ state: 'pending', summary: 's' }).attrs['data-dsh-approval'], '')

  const vueH = (tag, props, children) => ({ tag, attrs: props ?? {}, children: children.flat() })
  const vueUi = createVueUi({ h: vueH })
  assert.equal(vueUi.ApprovalCard({ state: 'pending', summary: 's' }).attrs['data-dsh-approval'], '')
  assert.equal(vueUi.ToolCallCard({ name: 'x', status: 'running' }).attrs['data-dsh-tool-call'], '')
  assert.equal(vueUi.Citations({ citations: [{ id: 'a', title: 'A' }] }).attrs['data-dsh-citations'], '')

  const react = {
    createElement: h,
    useMemo: create => create(),
    useSyncExternalStore: (_subscribe, read) => read(),
    useRef: initial => ({ current: initial }),
    useEffect: () => {},
  }
  const chat = createReactChat(react)
  for (const key of ['DshChat', 'ApprovalCard', 'ToolCallCard', 'Citations', 'Artifacts', 'useDshStreamingChat']) assert.equal(typeof chat[key], 'function', key)
  assert.equal(chat.ApprovalCard({ state: 'approved', summary: 's' }).attrs['data-dsh-approval'], '')
  const vue = { h: vueH, shallowReactive: object => object, watch: () => () => {}, onScopeDispose: () => {} }
  const vueChat = createVueChat(vue)
  assert.equal(typeof vueChat.DshChat, 'object')
  for (const key of ['ApprovalCard', 'ToolCallCard', 'Citations', 'Artifacts', 'useDshStreamingChat']) assert.equal(typeof vueChat[key], 'function', key)
  assert.equal(vueChat.ToolCallCard({ name: 'x', status: 'success' }).attrs['data-dsh-tool-call'], '')
})

test('streaming chat accumulates deltas/tool events, completes, errors, cancels and reconnects with Last-Event-ID', async () => {
  const events = [
    { type: 'text.delta', text: 'Hel', id: '1' }, { type: 'tool.start', name: 'lookup', id: '2' },
    { type: 'tool.result', name: 'lookup', result: 'ok', id: '3' }, { type: 'text.delta', text: 'lo', id: '4' },
    { type: 'run.finish', result: { text: 'Hello', citations: [{ id: 'c1' }] }, id: '5' },
  ]
  let connected = 0
  const chat = createStreamingChat({
    connect: async function* () { connected++; for (const event of events) yield event },
  })
  assert.equal(chat.actions.send('hi'), true)
  await waitFor(() => !chat.snapshot().isLoading, 'completion')
  const state = chat.snapshot()
  assert.equal(state.messages.length, 2)
  const assistant = state.messages[1]
  assert.equal(assistant.role, 'assistant'); assert.equal(assistant.text, 'Hello'); assert.equal(assistant.status, 'completed')
  assert.deepEqual(assistant.tools.map(tool => tool.phase), ['start', 'result'])
  assert.deepEqual(assistant.citations, [{ id: 'c1' }])
  assert.equal(connected, 1)

  const errored = createStreamingChat({ connect: async function* () { yield { type: 'run.error', code: 'TOOL_FAILED', requestId: 'r1' } } })
  errored.actions.send('hi')
  await waitFor(() => !errored.snapshot().isLoading, 'error')
  assert.equal(errored.snapshot().messages[1].status, 'error')
  assert.equal(errored.snapshot().messages[1].code, 'TOOL_FAILED')

  const calls = []
  const reconnecting = createStreamingChat({
    reconnect: true, maxReconnects: 1, retryMs: 0,
    connect: async function* (input, options) {
      calls.push({ input, lastEventId: options.lastEventId })
      if (calls.length === 1) { yield { type: 'text.delta', text: 'a', id: '1' }; return }
      yield { type: 'text.delta', text: 'b', id: '2' }
      yield { type: 'run.finish', result: { text: 'ab' } }
    },
  })
  reconnecting.actions.send('hi')
  await waitFor(() => !reconnecting.snapshot().isLoading, 'reconnect')
  assert.equal(calls.length, 2)
  assert.equal(calls[1].lastEventId, '1')
  assert.equal(reconnecting.snapshot().reconnects, 1)
  assert.equal(reconnecting.snapshot().messages[1].text, 'ab')

  const incomplete = createStreamingChat({ connect: async function* () { yield { type: 'text.delta', text: 'partial' } } })
  incomplete.actions.send('hi')
  await waitFor(() => !incomplete.snapshot().isLoading, 'incomplete')
  assert.equal(incomplete.snapshot().messages[1].status, 'error')
  assert.equal(incomplete.snapshot().messages[1].code, 'INCOMPLETE_STREAM')

  let aborted = false
  const cancellable = createStreamingChat({
    connect: async function* (_input, options) {
      options.signal.addEventListener('abort', () => { aborted = true }, { once: true })
      yield { type: 'text.delta', text: 'partial' }
      await new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
      })
    },
  })
  assert.equal(cancellable.actions.send('hi'), true)
  await waitFor(() => cancellable.snapshot().isLoading, 'start')
  assert.equal(cancellable.actions.send('another'), false, 'no concurrent turn')
  cancellable.actions.stop()
  await waitFor(() => !cancellable.snapshot().isLoading, 'stop')
  assert.equal(aborted, true)
  assert.equal(cancellable.snapshot().messages[1].status, 'stopped')
  cancellable.actions.clear()
  assert.deepEqual(cancellable.snapshot().messages, [])
})

test('SSE/NDJSON stream parsers decode typed events with ids and ignore malformed frames', () => {
  const sse = parseUiSse('event: text.delta\nid: 7\ndata: {"type":"text.delta","text":"hi"}\n\ndata: [DONE]\n\ndata: {bad\n\n')
  assert.deepEqual(sse, [{ type: 'text.delta', text: 'hi', id: '7' }])
  const ndjson = parseUiNdjson('{"type":"tool.start","name":"x","id":"1"}\n\nnot-json\n{"type":"run.finish","result":{"text":"ok"}}\n')
  assert.deepEqual(ndjson, [{ type: 'tool.start', name: 'x', id: '1' }, { type: 'run.finish', result: { text: 'ok' } }])
})

test('React/Vue streaming hooks expose state/actions and update through the shared controller', async () => {
  let memo
  let readState = () => ({ messages: [], isLoading: false, input: '', reconnects: 0 })
  const subscribers = new Set()
  const React = {
    useMemo: create => { if (memo === undefined) memo = create(); return memo },
    useSyncExternalStore: (subscribe, read) => { subscribers.add(subscribe); readState = read; return read() },
  }
  const useReactStream = createReactStreamingChat(React)
  const first = useReactStream({ connect: async function* () { yield { type: 'run.finish', result: { text: 'hi' } } } })
  assert.deepEqual(first.messages, [])
  first.setInput('hello')
  first.send()
  await waitFor(() => readState().messages.length === 2 && !readState().isLoading, 'react hook completion')
  const second = useReactStream({ connect: async function* () { yield { type: 'run.finish', result: { text: 'hi' } } } })
  assert.equal(second.messages[1].text, 'hi')
  assert.equal(second.messages[1].status, 'completed')
  assert.equal(typeof second.stop, 'function')

  let vueChat
  const Vue = {
    shallowReactive: object => object,
    watch: () => () => {},
    onScopeDispose: () => {},
  }
  const useVueStream = createVueStreamingChat(Vue)
  vueChat = useVueStream({ connect: async function* () { yield { type: 'text.delta', text: 'v' }; yield { type: 'run.finish', result: { text: 'v' } } } })
  vueChat.setInput('hey')
  vueChat.send()
  await waitFor(() => vueChat.messages.length === 2 && !vueChat.isLoading, 'vue hook completion')
  assert.equal(vueChat.messages[1].text, 'v')
  assert.equal(vueChat.messages[1].status, 'completed')
})

test('Next proxy forwards /v1/app with Bearer and Last-Event-ID, streams the response and hides secrets in errors', async () => {
  const calls = []
  const upstream = new Response('data: {"type":"text.delta","text":"ok"}\n\n', {
    status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
  })
  const proxy = createNextProxyHandler({
    upstream: 'https://api.example.com/', path: '/v1/app',
    token: async () => 'token-secret',
    fetch: async (url, init) => { calls.push({ url: String(url), init }); return upstream },
  })
  const request = new Request('http://localhost/api/dsh', {
    method: 'POST', headers: { 'content-type': 'application/json', 'last-event-id': '42' }, body: '{"input":"hi"}',
  })
  const response = await proxy(request)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'text/event-stream')
  assert.equal(await response.text(), 'data: {"type":"text.delta","text":"ok"}\n\n')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://api.example.com/v1/app')
  assert.equal(calls[0].init.headers.authorization, 'Bearer token-secret')
  assert.equal(calls[0].init.headers['last-event-id'], '42')
  assert.equal(calls[0].init.body, '{"input":"hi"}')

  const get = await proxy(new Request('http://localhost/api/dsh', { method: 'GET' }))
  assert.equal(get.status, 405)
  assert.equal((await get.json()).error.code, 'method_not_allowed')

  const failing = createNextProxyHandler({
    upstream: 'https://api.example.com', token: 'token-secret',
    fetch: async () => { throw new Error('network down token-secret https://api.example.com') },
  })
  const failure = await failing(new Request('http://localhost/api/dsh', { method: 'POST', body: '{}' }))
  assert.equal(failure.status, 502)
  const failureText = await failure.text()
  assert.equal(failureText.includes('token-secret'), false)
  assert.equal(failureText.includes('api.example.com'), false)
  assert.equal(JSON.parse(failureText).error.code, 'upstream_unavailable')
  assert.throws(() => createNextProxyHandler({ upstream: 'ftp://example.com' }), TypeError)
  assert.throws(() => createNextProxyHandler({ upstream: 'https://example.com', headers: { authorization: 'Bearer x' } }), TypeError)
})

test('RSC server UI renders display-only components without event handlers; interactive wrappers stay client-side', () => {
  const ui = createReactServerUi({ createElement: h })
  let called = 0
  const approval = ui.ApprovalCard({ state: 'pending', summary: 'Review', onApprove: () => { called++ } })
  const buttons = nodes(approval, 'button')
  assert.ok(buttons.length > 0)
  assert.ok(buttons.every(button => button.attrs.disabled === true && typeof button.attrs.onClick !== 'function'))
  assert.equal(called, 0)
  assert.equal(ui.ApprovalCard({ state: 'approved', summary: 'ok' }).attrs['data-state'], 'approved')
  assert.equal(ui.ToolCallCard({ name: 'x', status: 'success', result: 'r' }).attrs['data-dsh-tool-call'], '')
  assert.equal(ui.Citations({ citations: [{ id: 'a', title: 'A' }] }).attrs['data-dsh-citations'], '')
  assert.equal(ui.Artifact({ type: 'text', text: 'x' }).attrs['data-artifact-type'], 'text')
  assert.equal(ui.Artifacts({ artifacts: [{ type: 'text', text: 'x' }] }).attrs['data-dsh-artifacts'], '')
})
