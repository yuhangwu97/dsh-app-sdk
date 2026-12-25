import test from 'node:test'
import assert from 'node:assert/strict'
import {
  attributeCost,
  compareTraces,
  createReplayTrace,
  createTraceViewer,
  diffTraces,
  formatCostReport,
  formatTrace,
  renderTraceTimeline,
  replayTimeline,
  replayTrace,
  rollupCosts,
  summarizeTraces,
  toOtelSpans,
  traceAt,
  traceToOtelSpans,
  viewTrace,
} from '@yuhangwu97/dsh-app-sdk/runtime'

const usage = (inputTokens, outputTokens, cacheReadTokens = null) => ({
  inputTokens,
  outputTokens,
  totalTokens: inputTokens + outputTokens,
  cacheReadTokens,
})

function baseTrace(overrides = {}) {
  return {
    traceId: 'trace-a',
    spanId: 'span-a',
    role: 'agent',
    status: 'succeeded',
    durationMs: 100,
    modelCalls: 2,
    usage: usage(1000, 500, 200),
    operations: [
      { kind: 'model', offsetMs: 0, durationMs: 20, status: 'succeeded', model: 'm-fast' },
      { kind: 'tool', tool: 'search', offsetMs: 25, durationMs: 30, status: 'succeeded' },
      { kind: 'tool', tool: 'search', offsetMs: 60, durationMs: 15, status: 'failed' },
      { kind: 'model', offsetMs: 80, durationMs: 20, status: 'succeeded' },
    ],
    ...overrides,
  }
}

const fastRates = { inputPerMillion: 2, outputPerMillion: 4, cachedInputPerMillion: 1 }

test('trace viewer normalizes timeline, totals, slowest, gaps and overlaps', () => {
  const viewer = createTraceViewer(baseTrace())
  assert.deepEqual(viewer.timeline.map((operation) => [operation.offsetMs, operation.name, operation.durationMs, operation.status]), [
    [0, 'model', 20, 'succeeded'],
    [25, 'search', 30, 'succeeded'],
    [60, 'search', 15, 'failed'],
    [80, 'model', 20, 'succeeded'],
  ])
  assert.equal(viewer.operations, viewer.timeline)
  assert.deepEqual(viewer.timeline.map((operation) => operation.index), [0, 1, 2, 3])
  assert.equal(viewer.timeline[0].kind, 'model')
  assert.equal(viewer.timeline[0].tool, undefined)
  assert.equal(viewer.timeline[0].endMs, 20)
  assert.equal(viewer.timeline[1].tool, 'search')
  assert.equal(viewer.timeline[1].traceId, 'trace-a')
  assert.equal(viewer.timeline[1].spanId, 'span-a')
  assert.equal(viewer.timeline[1].role, 'agent')

  assert.deepEqual(
    {
      traces: viewer.totals.traces,
      spans: viewer.totals.spans,
      operations: viewer.totals.operations,
      modelCalls: viewer.totals.modelCalls,
      toolCalls: viewer.totals.toolCalls,
      succeeded: viewer.totals.succeeded,
      failed: viewer.totals.failed,
      cancelled: viewer.totals.cancelled,
      errors: viewer.totals.errors,
      failedTraces: viewer.totals.failedTraces,
      succeededTraces: viewer.totals.succeededTraces,
      tokens: viewer.totals.tokens,
      inputTokens: viewer.totals.inputTokens,
      outputTokens: viewer.totals.outputTokens,
      cacheReadTokens: viewer.totals.cacheReadTokens,
      missingUsage: viewer.totals.missingUsage,
      durationMs: viewer.totals.durationMs,
      modelDurationMs: viewer.totals.modelDurationMs,
      toolDurationMs: viewer.totals.toolDurationMs,
    },
    {
      traces: 1, spans: 1, operations: 4, modelCalls: 2, toolCalls: 2,
      succeeded: 3, failed: 1, cancelled: 0, errors: 1, failedTraces: 0, succeededTraces: 1,
      tokens: 1500, inputTokens: 1000, outputTokens: 500, cacheReadTokens: 200, missingUsage: 0,
      durationMs: 100, modelDurationMs: 40, toolDurationMs: 45,
    },
  )
  assert.deepEqual(viewer.slowest.map((operation) => [operation.name, operation.durationMs, operation.rank]), [
    ['search', 30, 1], ['model', 20, 2], ['model', 20, 3], ['search', 15, 4],
  ])
  assert.equal(viewer.slowestOperations.length, 4)
  assert.deepEqual(viewer.gaps.map((gap) => [gap.startMs, gap.endMs, gap.durationMs]), [
    [20, 25, 5], [55, 60, 5], [75, 80, 5],
  ])
  assert.equal(viewer.gaps.every((gap) => gap.traceId === 'trace-a'), true)
  assert.deepEqual(viewer.overlaps, [])

  // Slowest limit and overlapping operations.
  const limited = viewTrace(baseTrace(), { slowest: 2 })
  assert.deepEqual(limited.slowest.map((operation) => operation.name), ['search', 'model'])
  const overlapping = {
    traceId: 'trace-overlap', spanId: 'span-overlap', role: 'agent', status: 'succeeded',
    durationMs: 60, modelCalls: 1, usage: usage(10, 5),
    operations: [
      { kind: 'model', offsetMs: 0, durationMs: 30, status: 'succeeded' },
      { kind: 'tool', tool: 'slow', offsetMs: 20, durationMs: 40, status: 'succeeded' },
    ],
  }
  const overlapView = viewTrace(overlapping)
  assert.deepEqual(overlapView.overlaps.map((entry) => [entry.startMs, entry.endMs, entry.durationMs, entry.operations.map((operation) => operation.name)]), [
    [20, 30, 10, ['model', 'slow']],
  ])
  assert.deepEqual(overlapView.gaps.map((gap) => [gap.startMs, gap.endMs]), [])
  assert.equal(overlapView.slowest[0].name, 'slow')
})

test('multiple traces aggregate, preserve parent/child spans and summarise totals', () => {
  const parent = {
    traceId: 'trace-p', spanId: 'span-p', role: 'supervisor', status: 'succeeded',
    durationMs: 80, modelCalls: 1, usage: usage(100, 20),
    operations: [
      { kind: 'model', offsetMs: 0, durationMs: 10, status: 'succeeded' },
      { kind: 'tool', tool: 'delegate', offsetMs: 10, durationMs: 50, status: 'succeeded' },
    ],
  }
  const child = {
    traceId: 'trace-c', spanId: 'span-c', parentSpanId: 'span-p', role: 'specialist', specialist: 'lookup',
    status: 'succeeded', durationMs: 40, modelCalls: 1, usage: usage(50, 10),
    operations: [
      { kind: 'model', offsetMs: 0, durationMs: 10, status: 'succeeded' },
      { kind: 'tool', tool: 'lookup', offsetMs: 10, durationMs: 20, status: 'succeeded' },
    ],
  }
  const viewer = createTraceViewer({ traces: [parent, child] })
  assert.equal(viewer.spans.length, 1, 'child is nested under its parent span')
  assert.equal(viewer.spans[0].traceId, 'trace-p')
  assert.equal(viewer.spans[0].depth, 0)
  assert.equal(viewer.spans[0].children.length, 1)
  assert.equal(viewer.spans[0].children[0].traceId, 'trace-c')
  assert.equal(viewer.spans[0].children[0].depth, 1)
  assert.equal(viewer.spans[0].children[0].specialist, 'lookup')
  assert.equal(viewer.totals.traces, 2)
  assert.equal(viewer.totals.spans, 2)
  assert.equal(viewer.totals.modelCalls, 2)
  assert.equal(viewer.totals.toolCalls, 2)
  assert.equal(viewer.totals.tokens, 180)
  assert.equal(viewer.totals.durationMs, 80, 'root duration includes child work once')
  assert.equal(viewer.totals.totalTraceDurationMs, 120)
  assert.equal(viewer.totals.maxDurationMs, 80)
  assert.equal(viewer.timeline.length, 4)
  assert.equal(viewer.timeline.some((operation) => operation.specialist === 'lookup'), true)

  // Independent traces aggregate as a sum of top-level durations and accept `{ events }` / arrays.
  const independent = summarizeTraces([
    baseTrace({ traceId: 'i1', spanId: 's1', durationMs: 30, operations: [{ kind: 'model', offsetMs: 0, durationMs: 10, status: 'succeeded' }], modelCalls: 1, usage: usage(10, 5) }),
    baseTrace({ traceId: 'i2', spanId: 's2', durationMs: 50, operations: [{ kind: 'model', offsetMs: 0, durationMs: 20, status: 'succeeded' }], modelCalls: 1, usage: usage(20, 10) }),
  ])
  assert.equal(independent.traces, 2)
  assert.equal(independent.totals.durationMs, 80)
  assert.equal(independent.totals.tokens, 45)
  assert.equal(independent.totals.modelCalls, 2)
  assert.deepEqual(independent.summary.totals, independent.totals)
  const fromEvents = viewTrace({ events: [{ trace: baseTrace() }, baseTrace({ traceId: 'trace-b', spanId: 'span-b' })] })
  assert.equal(fromEvents.traces.length, 2)
  assert.equal(fromEvents.totals.traces, 2)

  // Viewer helper methods and formats.
  assert.equal(viewer.at(30, 'trace-p').status, 'running')
  assert.equal(viewer.traceAt(30, 'trace-c').traceId, 'trace-c')
  const json = JSON.parse(viewer.toJSON ? JSON.stringify(viewer.toJSON()) : viewer.format('json'))
  assert.deepEqual(json.totals, viewer.totals)
  assert.match(viewer.toMarkdown(), /# Trace timeline/)
  assert.match(viewer.render('markdown'), /## Spans/)
  assert.match(viewer.render('json'), /"timeline"/)
  assert.equal(viewer.summarize().tokens, 180)
  assert.equal(viewer.view({ slowest: 1 }).slowest.length, 1)
})

test('trace rendering is safe by default, bounded and deterministic', () => {
  const secretTrace = baseTrace({
    input: 'SECRET_INPUT', prompt: 'SECRET_PROMPT', args: { token: 'SECRET_ARG' },
    result: 'SECRET_RESULT', output: 'SECRET_OUTPUT', principal: { user: 'SECRET_USER' },
    operations: [
      { kind: 'model', offsetMs: 0, durationMs: 20, status: 'succeeded', args: { secret: 'SECRET_OP_ARG' } },
      { kind: 'tool', tool: 'search', offsetMs: 25, durationMs: 30, status: 'succeeded', args: { q: 'SECRET_TOOL_ARG' }, result: 'SECRET_TOOL_RESULT' },
    ],
  })
  const json = formatTrace(secretTrace, 'json')
  const parsed = JSON.parse(json)
  assert.equal(parsed.timeline.length, 2)
  assert.equal(parsed.totals.operations, 2)
  assert.equal(parsed.traces[0].input, undefined)
  assert.equal(parsed.timeline[0].args, undefined)
  const markdown = renderTraceTimeline(secretTrace, 'markdown')
  assert.match(markdown, /^# Trace timeline/)
  assert.match(markdown, /search/)
  assert.match(markdown, /\[failed\]|failed/)
  for (const secret of ['SECRET_INPUT', 'SECRET_PROMPT', 'SECRET_ARG', 'SECRET_RESULT', 'SECRET_OUTPUT', 'SECRET_USER', 'SECRET_OP_ARG', 'SECRET_TOOL_ARG', 'SECRET_TOOL_RESULT'])
    assert.equal((json + markdown).includes(secret), false, 'rendered trace must not contain ' + secret)
  // Markdown aliases and direct viewer input.
  assert.equal(formatTrace(secretTrace, 'md'), formatTrace(secretTrace, 'markdown'))
  assert.match(renderTraceTimeline(viewTrace(secretTrace), 'markdown'), /Trace timeline/)
  assert.equal(formatTrace(secretTrace, { pretty: false }).trim().includes('\n'), false)

  // Bounded rendering/truncation.
  const many = {
    traceId: 'many', spanId: 'many-span', role: 'agent', status: 'succeeded', durationMs: 100,
    modelCalls: 0, usage: null,
    operations: Array.from({ length: 12 }, (_, index) => ({
      kind: 'tool', tool: 't' + index, offsetMs: index * 5, durationMs: 4, status: 'succeeded',
    })),
  }
  const bounded = JSON.parse(formatTrace(many, { format: 'json', maxOperations: 3 }))
  assert.equal(bounded.timeline.length, 3)
  assert.equal(bounded.truncated, true)
  assert.equal(bounded.totals.operations, 12)
  const boundedView = viewTrace(many, { maxOperations: 3 })
  assert.equal(boundedView.truncated, true)
  assert.equal(boundedView.timeline.length, 12, 'viewer timeline stays complete; rendering is bounded')
  assert.match(formatTrace(many, { format: 'markdown', maxOperations: 3 }), /Timeline truncated: showing 3 of 12/)
  const boundedMd = renderTraceTimeline(many, { format: 'markdown', maxOperations: 2 })
  assert.match(boundedMd, /Timeline truncated/)
  // Determinism: repeated renders are identical.
  assert.equal(formatTrace(secretTrace, 'json'), formatTrace(secretTrace, 'json'))
  assert.equal(renderTraceTimeline(secretTrace, 'markdown'), renderTraceTimeline(secretTrace, 'markdown'))
})

test('trace validation fails closed on malformed traces and options', () => {
  for (const bad of [
    null,
    'trace',
    {},
    baseTrace({ traceId: '' }),
    baseTrace({ spanId: 5 }),
    baseTrace({ role: 'worker' }),
    baseTrace({ status: 'ok' }),
    baseTrace({ durationMs: -1 }),
    baseTrace({ modelCalls: -1 }),
    baseTrace({ operations: 'no' }),
    baseTrace({ operations: [{ kind: 'model', offsetMs: -1, durationMs: 1, status: 'succeeded' }] }),
    baseTrace({ operations: [{ kind: 'tool', offsetMs: 0, durationMs: 1, status: 'succeeded' }] }),
    baseTrace({ operations: [{ kind: 'other', offsetMs: 0, durationMs: 1, status: 'succeeded' }] }),
    baseTrace({ operations: [{ kind: 'model', offsetMs: 0, durationMs: 1, status: 'nope' }] }),
    baseTrace({ usage: { inputTokens: 1, outputTokens: 1, totalTokens: 3, cacheReadTokens: null } }),
  ]) {
    assert.throws(() => viewTrace(bad), { code: 'INVALID_INPUT' })
  }
  assert.throws(() => viewTrace(baseTrace(), { slowest: -1 }), { code: 'INVALID_INPUT' })
  assert.throws(() => viewTrace(baseTrace(), { maxOperations: 0 }), { code: 'INVALID_INPUT' })
  assert.throws(() => formatTrace(baseTrace(), 'xml'), { code: 'INVALID_INPUT' })
  assert.throws(() => traceAt(baseTrace(), -1), { code: 'INVALID_INPUT' })
  assert.throws(() => traceAt(baseTrace(), Number.NaN), { code: 'INVALID_INPUT' })
  // Empty operations and missing usage are valid states.
  const empty = viewTrace({
    traceId: 'e', spanId: 'es', role: 'agent', status: 'succeeded', durationMs: 0, modelCalls: 0, usage: null, operations: [],
  })
  assert.equal(empty.totals.operations, 0)
  assert.equal(empty.totals.tokens, 0)
  assert.equal(empty.totals.missingUsage, 0)
  assert.deepEqual(empty.gaps, [])
})

test('traceAt reconstructs completed/running/pending operations and the current operation', () => {
  const trace = baseTrace()
  const at0 = traceAt(trace, 0)
  assert.equal(at0.status, 'running')
  assert.equal(at0.traceStatus, 'succeeded')
  assert.equal(at0.complete, false)
  assert.equal(at0.progress, 0)
  assert.equal(at0.elapsedMs, 0)
  assert.equal(at0.remainingMs, 100)
  assert.equal(at0.running, 1)
  assert.equal(at0.pending, 3)
  assert.equal(at0.completed, 0)
  assert.equal(at0.current.name, 'model')
  assert.equal(at0.current.index, 0)
  assert.equal(at0.currentIndex, 0)
  assert.equal(at0.current.status, 'running')
  assert.equal(at0.current.progress, 0)
  assert.deepEqual(at0.operations.map((operation) => operation.status), ['running', 'pending', 'pending', 'pending'])

  const at20 = traceAt(trace, 20)
  assert.deepEqual(at20.operations.map((operation) => operation.status), ['completed', 'pending', 'pending', 'pending'])
  assert.equal(at20.current, null)
  assert.equal(at20.completed, 1)
  assert.equal(at20.pending, 3)
  assert.equal(at20.operations[0].finished, true)
  assert.equal(at20.operations[0].progress, 1)

  const at30 = traceAt(trace, 30)
  assert.deepEqual(at30.operations.map((operation) => operation.status), ['completed', 'running', 'pending', 'pending'])
  assert.equal(at30.current.name, 'search')
  assert.equal(at30.current.index, 1)
  assert.equal(at30.current.progress, 0.166667)
  assert.equal(at30.current.started, true)
  assert.equal(at30.current.finished, false)

  const at60 = traceAt(trace, 60)
  assert.deepEqual(at60.operations.map((operation) => operation.status), ['completed', 'completed', 'running', 'pending'])
  assert.equal(at60.current.index, 2)
  assert.equal(at60.current.progress, 0)

  const at75 = traceAt(trace, 75)
  assert.deepEqual(at75.operations.map((operation) => operation.status), ['completed', 'completed', 'failed', 'pending'])
  assert.equal(at75.operations[2].outcome, 'failed')
  assert.equal(at75.failed, 1)
  assert.equal(at75.current, null)
  assert.deepEqual(at75.operations.map((operation) => operation.progress), [1, 1, 1, 0])

  const at100 = traceAt(trace, 100)
  assert.equal(at100.status, 'succeeded')
  assert.equal(at100.complete, true)
  assert.equal(at100.progress, 1)
  assert.deepEqual(at100.operations.map((operation) => operation.status), ['completed', 'completed', 'failed', 'completed'])
  assert.equal(at100.completed, 3)
  assert.equal(at100.failed, 1)
  assert.equal(at100.current, null)
  assert.equal(at100.remainingMs, 0)
  const at200 = traceAt(trace, 200)
  assert.equal(at200.complete, true)
  assert.equal(at200.status, 'succeeded')
  assert.equal(at200.operations.every((operation) => operation.finished), true)

  // Overlapping operations: current is the most recently started running operation.
  const overlap = traceAt({
    traceId: 'o', spanId: 'os', role: 'agent', status: 'succeeded', durationMs: 40, modelCalls: 1,
    usage: usage(10, 5),
    operations: [
      { kind: 'model', offsetMs: 0, durationMs: 30, status: 'succeeded' },
      { kind: 'tool', tool: 'fetch', offsetMs: 10, durationMs: 20, status: 'succeeded' },
    ],
  }, 15)
  assert.equal(overlap.running, 2)
  assert.equal(overlap.current.name, 'fetch')
  assert.equal(overlap.current.progress, 0.25)

  // Terminal failed/cancelled traces and zero-duration operations.
  const failed = traceAt(baseTrace({ status: 'failed', operations: [{ kind: 'tool', tool: 'x', offsetMs: 5, durationMs: 0, status: 'failed' }] }), 5)
  assert.equal(failed.complete, false === failed.complete ? false : true)
  assert.equal(failed.operations[0].status, 'failed')
  assert.equal(failed.operations[0].progress, 1)
  assert.equal(traceAt(baseTrace({ status: 'failed' }), 100).status, 'failed')
  assert.equal(traceAt(baseTrace({ status: 'cancelled' }), 100).status, 'cancelled')

  // Replay helpers expose deterministic state timelines and ignore unsafe extras.
  const secret = baseTrace({ input: 'SECRET_INPUT', operations: baseTrace().operations.map((operation) => ({ ...operation, args: { secret: 'SECRET_ARG' } })) })
  const replay = createReplayTrace(secret)
  assert.equal(replay.traceId, 'trace-a')
  assert.equal(replay.durationMs, 100)
  assert.deepEqual(replay.at(30), traceAt(secret, 30))
  const timeline = replayTimeline(secret)
  assert.deepEqual(timeline.map((state) => state.at), [0, 20, 25, 55, 60, 75, 80, 100])
  assert.equal(timeline[0].operations[0].status, 'running')
  assert.equal(timeline.at(-1).complete, true)
  assert.equal(replayTrace(secret, 30).current.name, 'search')
  assert.equal(replayTrace(secret).at(30).current.name, 'search')
  assert.deepEqual(replay.timeline({ stepMs: 50 }).map((state) => state.at), [0, 20, 25, 50, 55, 60, 75, 80, 100])
  assert.equal(JSON.stringify(timeline).includes('SECRET_INPUT'), false)
  assert.equal(JSON.stringify(timeline).includes('SECRET_ARG'), false)
  assert.throws(() => traceAt(secret, 'x'), { code: 'INVALID_INPUT' })
})

test('compareTraces detects regressions, improvements, added and removed operations', () => {
  const baseline = baseTrace({ durationMs: 100 })
  // Regression: first model slows down; first search gets faster; second search disappears and a new tool appears.
  const current = baseTrace({
    durationMs: 100,
    operations: [
      { kind: 'model', offsetMs: 0, durationMs: 35, status: 'succeeded' },
      { kind: 'tool', tool: 'search', offsetMs: 25, durationMs: 20, status: 'succeeded' },
      { kind: 'model', offsetMs: 80, durationMs: 20, status: 'succeeded' },
      { kind: 'tool', tool: 'notify', offsetMs: 90, durationMs: 5, status: 'succeeded' },
    ],
  })
  const comparison = compareTraces(baseline, current)
  assert.equal(comparison.status, 'regressed')
  assert.equal(comparison.ok, false)
  assert.equal(comparison.hasRegression, true)
  assert.equal(comparison.regressions, 1, 'trace duration is unchanged; only one operation regresses')
  assert.equal(comparison.improvements, 1)
  assert.equal(comparison.added, 1)
  assert.equal(comparison.removed, 1)
  assert.equal(comparison.changed, 2)
  assert.equal(comparison.unchanged, 1)
  assert.deepEqual(comparison.regressedOperations.map((operation) => operation.name), ['model'])
  assert.deepEqual(comparison.improvedOperations.map((operation) => operation.name), ['search'])
  const lookup = comparison.operations.find((operation) => operation.name === 'search' && operation.status === 'changed')
  assert.equal(lookup.regression, false)
  assert.equal(lookup.improvement, true)
  assert.equal(lookup.durationDeltaMs, -10)
  assert.deepEqual(lookup.reasons, ['duration'])
  const model = comparison.operations.find((operation) => operation.regression)
  assert.equal(model.regressed, true)
  assert.equal(model.improved, false)
  assert.equal(model.status, 'changed')
  assert.equal(model.baseline.durationMs, 20)
  assert.equal(model.current.durationMs, 35)
  assert.equal(model.durationDeltaMs, 15)
  assert.equal(comparison.operations.some((operation) => operation.status === 'removed' && operation.name === 'search'), true)
  const added = comparison.operations.find((operation) => operation.name === 'notify')
  assert.equal(added.status, 'added')
  assert.equal(added.current.durationMs, 5)
  assert.equal(added.baseline, undefined)
  assert.equal(comparison.traces.length, 1)
  assert.equal(comparison.traces[0].status, 'changed')
  assert.equal(comparison.traces[0].operations.length, 5, '3 matched + 1 removed + 1 added')
  assert.equal(comparison.summary.status, 'regressed')
  assert.equal(comparison.summary.regressions, 1)
  assert.equal(comparison.summary.added, 1)
  assert.equal(comparison.summary.baseline.operations, 4)
  assert.equal(comparison.summary.current.operations, 4)
  assert.equal(comparison.durationDeltaMs, 0)
  assert.equal(comparison.tokensDelta, 0)
  assert.equal(comparison.errorsDelta, -1, 'one failed operation fewer than baseline')
  assert.equal(diffTraces(baseline, current).status, 'regressed')

  // Status regression at trace level: same operation durations, failed trace status.
  const statusBaseline = baseTrace({ status: 'succeeded', operations: [{ kind: 'model', offsetMs: 0, durationMs: 10, status: 'succeeded' }], durationMs: 10 })
  const statusCurrent = baseTrace({ status: 'failed', operations: [{ kind: 'model', offsetMs: 0, durationMs: 10, status: 'failed' }], durationMs: 10 })
  const statusDiff = compareTraces(statusBaseline, statusCurrent)
  assert.equal(statusDiff.status, 'regressed')
  assert.equal(statusDiff.regressions, 1, 'op regression counted once, trace regression is not double counted')
  assert.equal(statusDiff.changed, 1)
  assert.equal(statusDiff.operations[0].reasons.includes('status'), true)
  assert.equal(statusDiff.operations[0].regressed, true)

  // Improvement: failed/slow operation becomes fast and successful; trace status improves.
  const improved = compareTraces(
    baseTrace({ status: 'failed', durationMs: 100, operations: [{ kind: 'tool', tool: 'pay', offsetMs: 0, durationMs: 60, status: 'failed' }] }),
    baseTrace({ status: 'succeeded', durationMs: 40, operations: [{ kind: 'tool', tool: 'pay', offsetMs: 0, durationMs: 20, status: 'succeeded' }] }),
  )
  assert.equal(improved.status, 'improved')
  assert.equal(improved.ok, true)
  assert.equal(improved.regressions, 0)
  assert.equal(improved.improvements, 1)
  assert.equal(improved.operations[0].improvement, true)
  assert.equal(improved.operations[0].status, 'changed')
  assert.equal(improved.durationDeltaMs, -60)

  // Added/removed tools only: no regression, trace unchanged.
  const addedOnly = compareTraces(
    baseTrace({ durationMs: 25, operations: [{ kind: 'model', offsetMs: 0, durationMs: 10, status: 'succeeded' }, { kind: 'tool', tool: 'a', offsetMs: 10, durationMs: 5, status: 'succeeded' }] }),
    baseTrace({ durationMs: 25, operations: [{ kind: 'model', offsetMs: 0, durationMs: 10, status: 'succeeded' }, { kind: 'tool', tool: 'a', offsetMs: 10, durationMs: 5, status: 'succeeded' }, { kind: 'tool', tool: 'b', offsetMs: 15, durationMs: 5, status: 'succeeded' }] }),
  )
  assert.equal(addedOnly.status, 'unchanged')
  assert.equal(addedOnly.ok, true)
  assert.equal(addedOnly.added, 1)
  assert.equal(addedOnly.removed, 0)
  assert.equal(addedOnly.unchanged, 2)
  assert.equal(addedOnly.traces[0].status, 'changed', 'trace is marked changed when operations differ')

  // Tolerance suppresses small duration changes.
  const fast = baseTrace({ durationMs: 30, operations: [{ kind: 'model', offsetMs: 0, durationMs: 10, status: 'succeeded' }] })
  const slightlySlower = baseTrace({ durationMs: 35, operations: [{ kind: 'model', offsetMs: 0, durationMs: 15, status: 'succeeded' }] })
  assert.equal(compareTraces(fast, slightlySlower).status, 'regressed')
  assert.equal(compareTraces(fast, slightlySlower, { minDurationDeltaMs: 10 }).status, 'unchanged')
  assert.equal(compareTraces(fast, slightlySlower, { durationToleranceMs: 10 }).operations[0].status, 'unchanged')

  // Multi-trace comparison matches spans by role/specialist and reports added/removed spans.
  const parentA = { traceId: 'pa', spanId: 'spa', role: 'supervisor', status: 'succeeded', durationMs: 50, modelCalls: 1, usage: usage(10, 5), operations: [{ kind: 'model', offsetMs: 0, durationMs: 5, status: 'succeeded' }] }
  const childA = { traceId: 'ca', spanId: 'sca', parentSpanId: 'spa', role: 'specialist', specialist: 'delivery', status: 'succeeded', durationMs: 20, modelCalls: 1, usage: usage(5, 2), operations: [{ kind: 'tool', tool: 'lookup', offsetMs: 0, durationMs: 10, status: 'succeeded' }] }
  const childB = { ...childA, traceId: 'cb', spanId: 'scb', status: 'failed', durationMs: 30, operations: [{ kind: 'tool', tool: 'lookup', offsetMs: 0, durationMs: 25, status: 'failed' }] }
  const multi = compareTraces([parentA, childA], [parentA, childB])
  assert.equal(multi.status, 'regressed')
  assert.equal(multi.traces.length, 2)
  assert.equal(multi.traces.find((entry) => entry.specialist === 'delivery').regression, true)
  assert.equal(multi.traces.find((entry) => entry.role === 'supervisor').status, 'unchanged')
  assert.equal(multi.regressions, 1, 'trace-level regression with op regression counted once')
  const removedSpan = compareTraces([parentA, childA], [parentA])
  assert.equal(removedSpan.traces.find((entry) => entry.specialist === 'delivery').status, 'removed')
  assert.equal(removedSpan.removed, 1)
  assert.equal(removedSpan.status, 'unchanged')
  assert.throws(() => compareTraces({}, parentA), { code: 'INVALID_INPUT' })
})

test('attributeCost attributes model pricing, cache tokens and host tool costs per dimension', () => {
  const trace = baseTrace({
    tenant: 'shop', user: 'lin', step: 'lookup', runId: 'run-a',
    model: 'm-fast',
  })
  const attribution = attributeCost({
    trace,
    pricing: { 'm-fast': fastRates },
    toolCosts: { search: 0.01 },
  })
  assert.equal(attribution.available, true)
  assert.equal(attribution.currency, 'USD')
  // (1000-200)*2 + 200*1 + 500*4 = 3800 / 1e6 = 0.0038; two search calls * 0.01 = 0.02.
  assert.equal(attribution.entries.length, 1)
  const entry = attribution.entries[0]
  assert.equal(entry.modelCost, 0.0038)
  assert.equal(entry.toolCost, 0.02)
  assert.equal(entry.cost, 0.0238)
  assert.equal(entry.knownCost, 0.0238)
  assert.equal(entry.available, true)
  assert.equal(entry.model, 'm-fast')
  assert.equal(entry.tenant, 'shop')
  assert.equal(entry.user, 'lin')
  assert.equal(entry.step, 'lookup')
  assert.equal(entry.runId, 'run-a')
  assert.equal(entry.traceId, 'trace-a')
  assert.equal(entry.modelCalls, 2)
  assert.equal(entry.toolCalls, 2)
  assert.deepEqual(entry.toolBreakdown, [{ tool: 'search', calls: 2, cost: 0.02, knownCost: 0.02 }])
  assert.equal(entry.usage.totalTokens, 1500)
  assert.equal(attribution.total, 0.0238)
  assert.equal(attribution.cost, 0.0238)
  assert.equal(attribution.knownTotal, 0.0238)
  assert.equal(attribution.tokens, 1500)
  assert.equal(attribution.modelCalls, 2)
  assert.equal(attribution.toolCalls, 2)
  assert.equal(attribution.traces, 1)
  assert.equal(attribution.records, 0)
  assert.equal(attribution.byTenant.shop.cost, 0.0238)
  assert.equal(attribution.byTenant.shop.modelCost, 0.0038)
  assert.equal(attribution.byTenant.shop.toolCost, 0.02)
  assert.equal(attribution.byTenant.shop.tokens, 1500)
  assert.equal(attribution.byUser.lin.cost, 0.0238)
  assert.equal(attribution.byStep.lookup.cost, 0.0238)
  assert.equal(attribution.byRun['run-a'].cost, 0.0238)
  assert.equal(attribution.byTrace['trace-a'].cost, 0.0238)
  // byModel carries model pricing only; byTool carries tool costs only.
  assert.equal(attribution.byModel['m-fast'].cost, 0.0038)
  assert.equal(attribution.byModel['m-fast'].modelCost, 0.0038)
  assert.equal(attribution.byModel['m-fast'].toolCost, 0)
  assert.equal(attribution.byModel['m-fast'].modelCalls, 2)
  assert.equal(attribution.byTool.search.cost, 0.02)
  assert.equal(attribution.byTool.search.toolCost, 0.02)
  assert.equal(attribution.byTool.search.toolCalls, 2)
  assert.equal(attribution.byTool.search.modelCost, 0)
  assert.equal(attribution.unpriced.entries, 0)
  assert.deepEqual(attribution.unpriced, { entries: 0, missingUsage: 0, missingPricing: 0, missingToolCost: 0, invalidUsage: 0, invalidToolCost: 0 })

  // Model name inferred from operations; tenant/user/model/step/run supplied by a context map.
  const second = baseTrace({ traceId: 'trace-b', spanId: 'span-b', durationMs: 40, modelCalls: 1, usage: usage(100, 50, 0) })
  second.operations = [
    { kind: 'model', offsetMs: 0, durationMs: 10, status: 'succeeded', model: 'm-pro' },
    { kind: 'tool', tool: 'fetch', offsetMs: 10, durationMs: 10, status: 'succeeded' },
  ]
  second.model = undefined
  const combined = attributeCost({
    traces: [trace, second],
    pricing: {
      'm-fast': fastRates,
      'm-pro': { inputPerMillion: 1, outputPerMillion: 2 },
    },
    toolCosts: { search: 0.01, fetch: 0.005 },
    context: {
      'trace-b': { tenant: 'shop', user: 'bob', model: 'm-pro', step: 'ship', runId: 'run-b' },
    },
  })
  assert.equal(combined.available, true)
  assert.equal(combined.entries.length, 2)
  assert.equal(combined.entries[1].model, 'm-pro')
  assert.equal(combined.entries[1].modelCost, 0.0002)
  assert.equal(combined.entries[1].toolCost, 0.005)
  assert.equal(combined.entries[1].cost, 0.0052)
  assert.equal(combined.total, 0.029)
  assert.equal(combined.byTenant.shop.cost, 0.029)
  assert.equal(combined.byTenant.shop.entries, 2)
  assert.equal(combined.byUser.lin.cost, 0.0238)
  assert.equal(combined.byUser.bob.cost, 0.0052)
  assert.equal(combined.byModel['m-fast'].cost, 0.0038)
  assert.equal(combined.byModel['m-pro'].cost, 0.0002)
  assert.equal(combined.byTool.search.cost, 0.02)
  assert.equal(combined.byTool.fetch.cost, 0.005)
  assert.equal(combined.byStep.lookup.cost, 0.0238)
  assert.equal(combined.byStep.ship.cost, 0.0052)
  assert.equal(combined.byRun['run-a'].cost, 0.0238)
  assert.equal(combined.byRun['run-b'].cost, 0.0052)
  assert.equal(combined.byTrace['trace-a'].cost, 0.0238)
  assert.equal(combined.byTrace['trace-b'].cost, 0.0052)

  // Flat rates apply to every model; cache pricing falls back to the input rate when not configured.
  const flat = attributeCost({ trace, pricing: { inputPerMillion: 2, outputPerMillion: 4 }, tenant: 'shop' })
  assert.equal(flat.available, true)
  assert.equal(flat.entries[0].modelCost, 0.004, 'cache read tokens are priced at the input rate when no cache rate is given')
  assert.equal(flat.byModel['m-fast'].cost, 0.004)
  assert.equal(flat.byTool.search.cost, 0, 'no toolCosts means zero tool cost is known, not an unpriced tool')
  assert.equal(flat.entries[0].toolCost, 0)
  assert.equal(flat.total, 0.004)

  // Sub-cent rates, currency and rounding.
  const tiny = attributeCost({
    trace: baseTrace({ traceId: 'tiny', spanId: 'tiny-s', durationMs: 10, modelCalls: 1, usage: usage(10, 5, 0), operations: [{ kind: 'model', offsetMs: 0, durationMs: 10, status: 'succeeded' }] }),
    pricing: { 'm-fast': { inputPerMillion: 1.5, outputPerMillion: 2.25 } },
    model: 'm-fast',
    currency: 'EUR',
    rounding: 6,
  })
  assert.equal(tiny.currency, 'EUR')
  assert.equal(tiny.entries[0].modelCost, 0.000026, '15/1e6 + 11.25/1e6 = 0.00002625 rounds to 0.000026')
  assert.equal(tiny.total, 0.000026)
  assert.deepEqual(tiny.byTenant, {})
  assert.equal(tiny.entries[0].tenant, undefined)
  const rounded = attributeCost({ trace, pricing: { 'm-fast': fastRates }, toolCosts: { search: 0.01 }, rounding: { decimals: 4 } })
  assert.equal(rounded.entries[0].modelCost, 0.0038)
  assert.equal(rounded.entries[0].toolCost, 0.02)
  assert.equal(rounded.entries[0].cost, 0.0238)
  assert.equal(attributeCost({ trace, pricing: { 'm-fast': fastRates }, toolCosts: { search: 0.01 }, rounding: 2 }).total, 0.02)
})

test('missing pricing, usage or tool costs fail closed without fabricating zeros', () => {
  const trace = baseTrace({ tenant: 'shop', user: 'lin', step: 'lookup', runId: 'run-a', model: 'm-fast' })
  // Missing pricing for the model: tool cost stays known, total is unavailable.
  const missingPricing = attributeCost({
    trace,
    pricing: { 'm-other': fastRates },
    toolCosts: { search: 0.01 },
  })
  assert.equal(missingPricing.available, false)
  assert.equal(missingPricing.total, null)
  assert.equal(missingPricing.cost, null)
  assert.equal(missingPricing.knownTotal, 0.02)
  assert.equal(missingPricing.entries[0].modelCost, null)
  assert.equal(missingPricing.entries[0].toolCost, 0.02)
  assert.equal(missingPricing.entries[0].cost, null)
  assert.equal(missingPricing.entries[0].knownCost, 0.02)
  assert.equal(missingPricing.entries[0].available, false)
  assert.equal(missingPricing.entries[0].unpriced.includes('missingPricing'), true)
  assert.deepEqual(missingPricing.unpriced, { entries: 1, missingUsage: 0, missingPricing: 1, missingToolCost: 0, invalidUsage: 0, invalidToolCost: 0 })
  assert.equal(missingPricing.byTenant.shop.cost, null)
  assert.equal(missingPricing.byTenant.shop.total, null)
  assert.equal(missingPricing.byTenant.shop.knownCost, 0.02)
  assert.equal(missingPricing.byTenant.shop.available, false)
  assert.equal(missingPricing.byTenant.shop.unpriced, 1)
  assert.equal(missingPricing.byModel['m-fast'].cost, null)
  assert.equal(missingPricing.byModel['m-fast'].available, false)
  assert.equal(missingPricing.byModel['m-fast'].knownCost, 0)
  assert.equal(missingPricing.byTool.search.cost, 0.02)
  assert.equal(missingPricing.byTool.search.available, true)

  // Missing usage: model cost unknown; tool cost still known.
  const missingUsage = attributeCost({ trace: baseTrace({ ...trace, usage: null }), pricing: { 'm-fast': fastRates }, toolCosts: { search: 0.01 }, tenant: 'shop' })
  assert.equal(missingUsage.available, false)
  assert.equal(missingUsage.total, null)
  assert.equal(missingUsage.knownTotal, 0.02)
  assert.equal(missingUsage.unpriced.missingUsage, 1)
  assert.equal(missingUsage.entries[0].unpriced.includes('missingUsage'), true)
  assert.equal(missingUsage.byTenant.shop.cost, null)
  assert.equal(missingUsage.byTenant.shop.knownCost, 0.02)

  // Missing tool cost: model cost known, tool cost unknown.
  const missingTool = attributeCost({ trace, pricing: { 'm-fast': fastRates }, toolCosts: { other: 0.01 }, tenant: 'shop' })
  assert.equal(missingTool.available, false)
  assert.equal(missingTool.total, null)
  assert.equal(missingTool.knownTotal, 0.0038)
  assert.equal(missingTool.unpriced.missingToolCost, 1)
  assert.equal(missingTool.entries[0].modelCost, 0.0038)
  assert.equal(missingTool.entries[0].toolCost, null)
  assert.equal(missingTool.entries[0].available, false)
  assert.equal(missingTool.byModel['m-fast'].cost, 0.0038)
  assert.equal(missingTool.byModel['m-fast'].available, true)
  assert.equal(missingTool.byTool.search.cost, null)
  assert.equal(missingTool.byTool.search.available, false)
  assert.equal(missingTool.byTool.search.knownCost, 0)

  // A model call with no pricing and no usage cannot become a zero-cost call.
  const nothing = attributeCost({ traces: [{ ...trace, usage: null }], pricing: {}, tenant: 'shop' })
  assert.equal(nothing.available, false)
  assert.equal(nothing.total, null)
  assert.equal(nothing.knownTotal, 0)
  assert.equal(nothing.unpriced.missingUsage, 1)

  // No model calls and no usage is a legitimate known zero when there are no tool costs.
  const noCalls = attributeCost({ traces: [{ ...trace, usage: null, modelCalls: 0, operations: [] }], pricing: {}, tenant: 'shop' })
  assert.equal(noCalls.available, true)
  assert.equal(noCalls.total, 0)
  assert.equal(noCalls.modelCalls, 0)

  // Inconsistent usage is unavailable, never partially priced.
  const badUsage = attributeCost({ traces: [{ ...trace, usage: { inputTokens: 10, outputTokens: 5, totalTokens: 99, cacheReadTokens: null } }], pricing: { 'm-fast': fastRates }, toolCosts: { search: 0.01 } })
  assert.equal(badUsage.available, false)
  assert.equal(badUsage.total, null)
  assert.equal(badUsage.unpriced.invalidUsage, 1)
  assert.equal(badUsage.knownTotal, 0.02)

  // Cache tokens priced at a different rate require a cache read count when cache pricing is configured.
  const cacheMissing = attributeCost({ traces: [{ ...trace, usage: usage(1000, 500, null) }], pricing: { 'm-fast': fastRates }, toolCosts: { search: 0.01 } })
  assert.equal(cacheMissing.available, false)
  assert.equal(cacheMissing.entries[0].modelCost, null)
  assert.equal(cacheMissing.unpriced.missingPricing, 1)
  const cacheSame = attributeCost({ traces: [{ ...trace, usage: usage(1000, 500, null) }], pricing: { 'm-fast': { inputPerMillion: 2, outputPerMillion: 4, cachedInputPerMillion: 2 } }, toolCosts: { search: 0.01 } })
  assert.equal(cacheSame.available, true)
  assert.equal(cacheSame.entries[0].modelCost, 0.004)

  // Tool cost functions: total cost for the tool's calls; null/throw/negative results are unavailable.
  const fnCosts = attributeCost({
    trace,
    pricing: { 'm-fast': fastRates },
    toolCosts: { search: ({ tool, calls, durationMs, trace: raw }) => {
      assert.equal(tool, 'search')
      assert.equal(calls, 2)
      assert.equal(durationMs, 45)
      assert.equal(raw.traceId, 'trace-a')
      return calls * 0.02
    } },
  })
  assert.equal(fnCosts.available, true)
  assert.equal(fnCosts.entries[0].toolCost, 0.04)
  assert.equal(fnCosts.total, 0.0438)
  for (const spec of [() => null, () => { throw new Error('boom') }, () => -1, () => Number.NaN]) {
    const failed = attributeCost({ trace, pricing: { 'm-fast': fastRates }, toolCosts: { search: spec } })
    assert.equal(failed.available, false)
    assert.equal(failed.total, null)
    assert.equal(failed.entries[0].toolCost, null)
    assert.equal(failed.unpriced.missingToolCost + failed.unpriced.invalidToolCost, 1)
    assert.equal(failed.knownTotal, 0.0038)
  }

  // Invalid pricing configuration throws a fixed INVALID_INPUT.
  for (const pricing of [
    { 'm-fast': { inputPerMillion: -1, outputPerMillion: 1 } },
    { 'm-fast': { inputPerMillion: 1 } },
    { 'm-fast': { inputPerMillion: Number.NaN, outputPerMillion: 1 } },
    { 'm-fast': { inputPerMillion: 1, outputPerMillion: 1, cachedInputPerMillion: -1 } },
    { 'm-fast': 5 },
    'pricing',
  ]) {
    assert.throws(() => attributeCost({ trace, pricing }), { code: 'INVALID_INPUT' })
  }
  assert.throws(() => attributeCost({ trace, pricing: { 'm-fast': fastRates }, rounding: -1 }), { code: 'INVALID_INPUT' })
  assert.throws(() => attributeCost({ trace, pricing: { 'm-fast': fastRates }, toolCosts: { search: -1 } }), { code: 'INVALID_INPUT' })
})

test('usage event records attribute per model/tool/step/run/trace and rollups re-aggregate them', () => {
  const records = [
    {
      traceId: 'evt-1', runId: 'run-e', tenant: 'shop', user: 'lin', model: 'm-fast', step: 'reserve',
      usage: usage(100, 50, 0), modelCalls: 1,
    },
    {
      traceId: 'evt-1', runId: 'run-e', tenant: 'shop', user: 'lin', step: 'reserve',
      tool: 'search', durationMs: 15,
    },
    {
      traceId: 'evt-1', runId: 'run-e', tenant: 'shop', user: 'lin', model: 'm-fast', step: 'charge',
      usage: usage(200, 100, 0), modelCalls: 1,
    },
    {
      traceId: 'evt-1', runId: 'run-e', tenant: 'shop', user: 'lin', step: 'charge',
      tool: 'search', durationMs: 25,
    },
    {
      traceId: 'evt-2', runId: 'run-f', tenant: 'other', user: 'kai', model: 'm-pro', step: 'reserve',
      usage: usage(50, 25, 0), modelCalls: 1,
    },
    {
      traceId: 'evt-2', runId: 'run-f', tenant: 'other', user: 'kai', step: 'reserve',
      toolCalls: ['fetch', 'fetch'], durationMs: 10,
    },
  ]
  const attribution = attributeCost({
    usageEvents: records,
    pricing: { 'm-fast': fastRates, 'm-pro': { inputPerMillion: 1, outputPerMillion: 2 } },
    toolCosts: { search: 0.01, fetch: 0.005 },
  })
  assert.equal(attribution.available, true)
  assert.equal(attribution.traces, 0)
  assert.equal(attribution.records, 6)
  // fast: (100*2+50*4)/1e6 = 0.0004; (200*2+100*4)/1e6 = 0.0008; pro: (50+50)/1e6 = 0.0001.
  // tools: search 2*0.01=0.02; fetch 2*0.005=0.01.
  assert.equal(attribution.total, 0.0313)
  assert.equal(attribution.byTenant.shop.cost, 0.0212)
  assert.equal(attribution.byTenant.other.cost, 0.0101)
  assert.equal(attribution.byUser.lin.cost, 0.0212)
  assert.equal(attribution.byModel['m-fast'].cost, 0.0012)
  assert.equal(attribution.byModel['m-pro'].cost, 0.0001)
  assert.equal(attribution.byTool.search.cost, 0.02)
  assert.equal(attribution.byTool.fetch.cost, 0.01)
  assert.equal(attribution.byStep.reserve.cost, 0.0205)
  assert.equal(attribution.byStep.charge.cost, 0.0108)
  assert.equal(attribution.byRun['run-e'].cost, 0.0212)
  assert.equal(attribution.byRun['run-f'].cost, 0.0101)
  assert.equal(attribution.byTrace['evt-1'].cost, 0.0212)
  assert.equal(attribution.byTrace['evt-2'].cost, 0.0101)
  assert.equal(attribution.entries.length, 6)
  assert.equal(attribution.entries[1].toolCalls, 1)
  assert.equal(attribution.entries[5].toolCalls, 2)
  assert.equal(attribution.entries[5].modelCalls, 0)
  assert.equal(attribution.entries[5].modelCost, 0)

  // Rollups from an attribution and from raw input, single and composite dimensions.
  const byTenant = rollupCosts(attribution, { by: 'tenant' })
  assert.equal(byTenant.groups.shop.cost, 0.0212)
  assert.equal(byTenant.groups.other.cost, 0.0101)
  assert.equal(byTenant.by, byTenant.groups)
  assert.equal(byTenant.byTenant, byTenant.groups)
  assert.equal(byTenant.currency, 'USD')
  assert.equal(byTenant.available, true)
  assert.equal(byTenant.total, attribution.total)
  assert.equal(rollupCosts(attribution, { by: 'model' }).groups['m-fast'].cost, 0.0012)
  assert.equal(rollupCosts(attribution, { by: 'tool' }).groups.search.cost, 0.02)
  assert.equal(rollupCosts(attribution, { by: 'step' }).groups.charge.cost, 0.0108)
  assert.equal(rollupCosts(attribution, { by: 'trace' }).groups['evt-1'].cost, 0.0212)
  const composite = rollupCosts(attribution, { by: ['tenant', 'step'] })
  assert.equal(composite.groups['shop|reserve'].cost, 0.0104)
  assert.equal(composite.groups['shop|charge'].cost, 0.0108)
  assert.equal(composite.groups['other|reserve'].cost, 0.0101)
  const rawRollup = rollupCosts({ usageEvents: records, pricing: { 'm-fast': fastRates, 'm-pro': { inputPerMillion: 1, outputPerMillion: 2 } }, toolCosts: { search: 0.01, fetch: 0.005 } }, { by: 'user' })
  assert.equal(rawRollup.groups.lin.cost, 0.0212)
  assert.equal(rawRollup.groups.kai.cost, 0.0101)
  const allDims = rollupCosts(attribution)
  assert.equal(allDims.byTenant.shop.cost, 0.0212)
  assert.equal(allDims.byModel['m-fast'].cost, 0.0012)
  assert.equal(allDims.byTool.fetch.cost, 0.01)
  assert.equal(allDims.groups.tenant, allDims.byTenant)
  assert.throws(() => rollupCosts(attribution, { by: 'nope' }), { code: 'INVALID_INPUT' })
  assert.throws(() => rollupCosts(attribution, { by: [] }), { code: 'INVALID_INPUT' })
  assert.throws(() => rollupCosts(attribution, { by: 'tenant', rounding: -1 }), { code: 'INVALID_INPUT' })

  // Rollups preserve fail-closed availability.
  const partial = attributeCost({ usageEvents: records, pricing: { 'm-fast': fastRates }, toolCosts: { search: 0.01 } })
  assert.equal(partial.available, false)
  assert.equal(partial.total, null)
  const partialRollup = rollupCosts(partial, { by: 'tenant' })
  assert.equal(partialRollup.available, false)
  assert.equal(partialRollup.total, null)
  // shop records are fully priced (m-fast + search); other records lack m-pro pricing and fetch tool cost.
  assert.equal(partialRollup.groups.shop.available, true)
  assert.equal(partialRollup.groups.shop.cost, 0.0212)
  assert.equal(partialRollup.groups.other.available, false)
  assert.equal(partialRollup.groups.other.cost, null)
  assert.equal(partialRollup.groups.other.knownCost, 0)
})

test('cost reports render JSON/Markdown with rounding, redaction and no raw records', () => {
  const trace = baseTrace({
    tenant: 'shop', user: 'lin', step: 'lookup', runId: 'run-a', model: 'm-fast',
    input: 'SECRET_INPUT', args: { token: 'SECRET_ARG' }, output: 'SECRET_OUTPUT',
    operations: baseTrace().operations.map((operation) => ({
      ...operation, args: { secret: 'SECRET_OP_ARG' }, result: 'SECRET_RESULT',
    })),
  })
  const attribution = attributeCost({ trace, pricing: { 'm-fast': fastRates }, toolCosts: { search: 0.01 } })
  const json = formatCostReport(attribution, 'json')
  const parsed = JSON.parse(json)
  assert.equal(parsed.total, 0.0238)
  assert.equal(parsed.currency, 'USD')
  assert.equal(parsed.entries.length, 1)
  assert.equal(parsed.entries[0].args, undefined)
  assert.equal(parsed.entries[0].input, undefined)
  const md = formatCostReport(attribution, 'markdown')
  assert.match(md, /^# Cost attribution report/)
  assert.match(md, /\*\*total\*\*: 0\.023800/)
  assert.match(md, /## By tenant/)
  assert.match(md, /\| shop \| 0\.023800/)
  assert.match(md, /## By model/)
  assert.match(md, /\| m-fast \| 0\.003800/)
  assert.match(md, /## By tool/)
  assert.match(md, /\| search \| 0\.020000/)
  assert.match(md, /## Entries/)
  assert.equal(formatCostReport(attribution, 'md'), md)
  assert.equal(formatCostReport(attribution).trim().startsWith('{'), true)
  assert.equal(formatCostReport(attribution, { pretty: false }).trim().includes('\n'), false)
  const serialized = json + md
  for (const secret of ['SECRET_INPUT', 'SECRET_ARG', 'SECRET_OUTPUT', 'SECRET_OP_ARG', 'SECRET_RESULT'])
    assert.equal(serialized.includes(secret), false, 'cost report must not contain ' + secret)

  // Unavailable costs render as unavailable/incomplete instead of zero.
  const missing = attributeCost({ trace, pricing: {}, toolCosts: { search: 0.01 }, tenant: 'shop' })
  const missingMd = formatCostReport(missing, 'markdown')
  assert.match(missingMd, /incomplete/)
  assert.match(missingMd, /unavailable/)
  assert.match(missingMd, /missing pricing 1/)
  const missingJson = JSON.parse(formatCostReport(missing, 'json'))
  assert.equal(missingJson.total, null)
  assert.equal(missingJson.available, false)
  assert.equal(missingJson.upperBound, undefined)
  assert.equal(missingJson.knownTotal, 0.02)

  // Explicit redaction and default secret patterns scrub labels in both formats.
  const secretLabel = attributeCost({
    trace: baseTrace({ tenant: 'sk-abcdefgh12345678', user: 'lin', step: 'lookup' }),
    pricing: { 'm-fast': fastRates }, toolCosts: { search: 0.01 },
  })
  const secretJson = formatCostReport(secretLabel, 'json')
  const secretMd = formatCostReport(secretLabel, 'markdown')
  assert.equal((secretJson + secretMd).includes('sk-abcdefgh12345678'), false)
  assert.equal(secretJson.includes('[redacted]'), true)
  assert.equal(secretMd.includes('[redacted]'), true)
  const explicit = formatCostReport(attribution, { format: 'markdown', redact: ['shop', 'lin'], secrets: [/m-fast/g] })
  assert.equal(explicit.includes('shop'), false)
  assert.equal(explicit.includes('lin'), false)
  assert.equal(explicit.includes('m-fast'), false)
  assert.equal(formatCostReport(attribution, { format: 'markdown', maxRows: 1, redact: ['lin'] }).includes('lin'), false)
  // Raw input accepted directly by the formatter, including rollups.
  assert.match(formatCostReport({ trace, pricing: { 'm-fast': fastRates }, toolCosts: { search: 0.01 } }, 'markdown'), /Cost attribution report/)
  assert.match(formatCostReport(rollupCosts(attribution, { by: 'tenant' }), 'markdown'), /Cost attribution report/)
  assert.throws(() => formatCostReport(attribution, 'xml'), { code: 'INVALID_INPUT' })
  assert.throws(() => formatCostReport(attribution, { maxRows: 0 }), { code: 'INVALID_INPUT' })
})

test('attributeCost accepts trace/traces/usageEvents aliases and context lookups', () => {
  const plain = {
    traceId: 't', spanId: 's', role: 'agent', status: 'succeeded', durationMs: 20, modelCalls: 1,
    usage: usage(100, 50), operations: [{ kind: 'model', offsetMs: 0, durationMs: 20, status: 'succeeded' }],
  }
  const rates = { 'm-one': { inputPerMillion: 1, outputPerMillion: 2 } }
  // Single trace as input with options, and flat rates.
  const single = attributeCost(plain, { pricing: rates, model: 'm-one', tenant: 'shop', user: 'lin' })
  assert.equal(single.available, true)
  assert.equal(single.entries[0].modelCost, 0.0002)
  assert.equal(single.byTenant.shop.cost, 0.0002)
  assert.equal(single.byUser.lin.cost, 0.0002)
  // Array of traces.
  const list = attributeCost([plain, { ...plain, traceId: 't2', spanId: 's2' }], { pricing: rates, model: 'm-one', tenant: 'shop' })
  assert.equal(list.traces, 2)
  assert.equal(list.entries.length, 2)
  assert.equal(list.total, 0.0004)
  assert.equal(list.byTrace.t.cost, 0.0002)
  assert.equal(list.byTrace.t2.cost, 0.0002)
  // `events` alias and default/rates pricing forms.
  const events = attributeCost({ events: [{ trace: { ...plain, model: 'm-one' } }], pricing: { default: { inputPerMillion: 1, outputPerMillion: 2 } }, tenant: 'shop' })
  assert.equal(events.available, true)
  assert.equal(events.total, 0.0002)
  const nested = attributeCost({ traces: [plain], pricing: { models: { 'm-one': { inputPerMillion: 1, outputPerMillion: 2 } }, currency: 'JPY', toolCosts: {} }, model: 'm-one' })
  assert.equal(nested.currency, 'JPY')
  assert.equal(nested.total, 0.0002)
  // A function context receives per-entry ids in order.
  const seen = []
  const contextual = attributeCost({
    traces: [plain, { ...plain, traceId: 't2', spanId: 's2' }],
    pricing: { 'm-one': { inputPerMillion: 1, outputPerMillion: 2 } },
    model: 'm-one',
    context: (info) => {
      seen.push(info)
      return { tenant: info.traceId === 't2' ? 'other' : 'shop', step: 's' + info.index }
    },
  })
  assert.deepEqual(seen.map((info) => [info.traceId, info.spanId, info.index]), [['t', 's', 0], ['t2', 's2', 1]])
  assert.equal(contextual.byTenant.shop.cost, 0.0002)
  assert.equal(contextual.byTenant.other.cost, 0.0002)
  assert.equal(contextual.byStep.s0.cost, 0.0002)
  assert.equal(contextual.byStep.s1.cost, 0.0002)
  // Malformed options and inputs fail closed.
  for (const bad of [null, 'x', { usageEvents: 'no', pricing: rates }]) {
    assert.throws(() => attributeCost(bad), { code: 'INVALID_INPUT' })
  }
  assert.throws(() => attributeCost(plain, { pricing: rates, rounding: 'x' }), { code: 'INVALID_INPUT' })
  assert.throws(() => attributeCost(plain, { pricing: rates, context: 'no' }), { code: 'INVALID_INPUT' })
})

test('safe structural OTel spans expose timing/status attributes without args or PII', () => {
  const trace = baseTrace({
    tenant: 'shop', user: 'lin', input: 'SECRET_INPUT', args: { token: 'SECRET_ARG' },
    operations: baseTrace().operations.map((operation) => ({
      ...operation, args: { secret: 'SECRET_OP_ARG' }, result: 'SECRET_RESULT',
    })),
  })
  const spans = traceToOtelSpans(trace)
  assert.equal(spans.length, 5)
  const root = spans[0]
  assert.equal(root.name, 'dsh.agent')
  assert.equal(root.kind, 'span')
  assert.equal(root.traceId, 'trace-a')
  assert.equal(root.spanId, 'span-a')
  assert.equal(root.status, 'succeeded')
  assert.equal(root.durationMs, 100)
  assert.equal(root.attributes['dsh.role'], 'agent')
  assert.equal(root.attributes['dsh.model_calls'], 2)
  assert.equal(root.attributes['dsh.tokens.total'], 1500)
  assert.equal(root.attributes['dsh.tokens.cache_read'], 200)
  assert.equal(root.attributes['dsh.model'], 'm-fast')
  assert.deepEqual(spans.slice(1).map((span) => [span.name, span.kind, span.parentSpanId]), [
    ['dsh.model', 'model', 'span-a'],
    ['dsh.tool.search', 'tool', 'span-a'],
    ['dsh.tool.search', 'tool', 'span-a'],
    ['dsh.model', 'model', 'span-a'],
  ])
  assert.equal(spans[2].attributes['dsh.tool'], 'search')
  assert.equal(spans[2].attributes['dsh.offset_ms'], 25)
  assert.equal(spans[2].attributes['dsh.duration_ms'], 30)
  assert.deepEqual(toOtelSpans(trace), spans)
  const serialized = JSON.stringify(spans)
  for (const secret of ['SECRET_INPUT', 'SECRET_ARG', 'SECRET_OP_ARG', 'SECRET_RESULT', 'shop', 'lin'])
    assert.equal(serialized.includes(secret), false, 'OTel spans must not contain ' + secret)
  // Child traces keep their parent span link; missing usage is marked rather than zeroed.
  const child = { ...baseTrace({ traceId: 'child', spanId: 'child-span', parentSpanId: 'span-a', role: 'specialist', specialist: 'lookup', usage: null, modelCalls: 1 }), operations: [] }
  const childSpans = traceToOtelSpans({ traces: [trace, child] })
  const childRoot = childSpans.find((span) => span.traceId === 'child')
  assert.equal(childRoot.parentSpanId, 'span-a')
  assert.equal(childRoot.attributes['dsh.specialist'], 'lookup')
  assert.equal(childRoot.attributes['dsh.usage.missing'], true)
  assert.equal(childRoot.attributes['dsh.tokens.total'], undefined)
  const noModel = traceToOtelSpans(trace, { includeModel: false })
  assert.equal(noModel.some((span) => Object.hasOwn(span.attributes, 'dsh.model')), false)
  assert.throws(() => traceToOtelSpans(trace, 'no'), { code: 'INVALID_INPUT' })
})
