import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluate, evaluateTrace, search, validateWorkspace } from '../dist/engine.mjs'

const first = {
  id: 'policy',
  title: 'Metadata',
  markdown: '# 退款\nrefund policy\n\nrefund time',
  access: 'all',
}
const second = { id: '条款', title: 'Guide', markdown: 'refund policy', access: 'all' }
const staff = {
  id: 'internal',
  title: 'Internal',
  markdown: 'refund staffonly restricted',
  access: 'staff',
}
const question = { id: 'q', query: 'refund', role: 'customer', expected: '条款' }
const suite = {
  version: 1,
  name: '测试',
  k: 3,
  documents: [first, second, staff],
  cases: [
    question,
    { id: 'q2', query: 'staffonly', role: 'customer', expected: null },
    { id: 'q3', query: 'staffonly', role: 'staff', expected: 'internal' },
    { id: 'q4', query: 'refund', role: 'customer', expected: null },
    { id: 'q5', query: 'absent', role: 'customer', expected: 'policy' },
  ],
}

test('SDK ranking counts passages, preserves ties and finds the first matching rank', async () => {
  const report = await evaluate(suite)
  const { rows, ...counts } = report
  assert.deepEqual(counts, { passed: 3, total: 5, missed: 1, unexpected: 1, leaks: 0 })
  assert.deepEqual(
    rows.map(({ id, status, rank }) => [id, status, rank]),
    [
      ['q', 'pass', 3],
      ['q2', 'pass', null],
      ['q3', 'pass', 1],
      ['q4', 'unexpected', null],
      ['q5', 'miss', null],
    ],
  )
  assert.deepEqual(rows[0].hits, [
    { id: 'policy', passage: 'policy#p1', text: '退款\nrefund policy' },
    { id: 'policy', passage: 'policy#p2', text: '退款\nrefund time' },
    { id: '条款', passage: '条款#p1', text: second.markdown },
  ])
  const topTwo = await evaluate({ ...suite, k: 2, cases: [question] })
  assert.equal(topTwo.rows[0].status, 'miss')
  assert.equal(topTwo.rows[0].hits.length, 2)
  assert.equal(topTwo.rows[0].rank, null)
  const repeat = await evaluate({ ...suite, cases: [{ ...question, expected: 'policy' }] })
  assert.equal(repeat.rows[0].rank, 1)
})

test('search reuses SDK normalization, Markdown headings, scoring and role filters', async () => {
  assert.equal((await search(suite, 'ＲＥＦＵＮＤ time', 'customer'))[0].passage, 'policy#p2')
  assert.equal((await search(suite, '退款', 'customer')).length, 2)
  assert.deepEqual(await search(suite, 'metadata', 'customer'), [])
  assert.deepEqual(await search(suite, 'staffonly', 'customer'), [])
  assert.equal((await search(suite, 'staffonly', 'staff'))[0].text, staff.markdown)
  const report = await evaluate({
    ...suite,
    cases: [{ ...question, expected: staff.id, query: 'staffonly' }],
  })
  assert.equal(report.missed, 1)
  assert.doesNotMatch(JSON.stringify(report), /internal|staffonly|restricted/)
  await assert.rejects(search(suite, 'staffonly', 'admin'), /身份/)
  await assert.rejects(search(suite, '？！', 'customer'), /检索/)
})

test('runs snapshot inputs and index permissions again after an edit', async () => {
  const input = structuredClone(suite)
  const copy = validateWorkspace(input)
  const pending = evaluate(input)
  input.documents[2].access = 'all'
  input.cases[1].query = 'refund'
  assert.deepEqual(copy, suite)
  assert.deepEqual((await pending).rows[1].hits, [])
  assert.equal((await search(input, 'staffonly', 'customer'))[0].id, staff.id)
  assert.deepEqual(await search(suite, 'staffonly', 'customer'), [])
})

test('empty workspaces remain editable without synthetic passing cases', async () => {
  const empty = { ...suite, documents: [], cases: [] }
  assert.deepEqual(await evaluate(empty), {
    passed: 0,
    total: 0,
    missed: 0,
    unexpected: 0,
    leaks: 0,
    rows: [],
  })
  assert.deepEqual(await search(empty, 'refund', 'staff'), [])
  assert.deepEqual(evaluateTrace(empty, { version: 1, k: 3, rows: [] }), await evaluate(empty))
})

test('invalid or polluted fields fail without invoking getters or echoing private values', () => {
  let reads = 0
  const getter = {
    ...suite,
    get documents() {
      reads++
      return []
    },
  }
  const array = [first]
  Object.defineProperty(array, 0, {
    get() {
      reads++
      return first
    },
  })
  const poison = JSON.parse('{"__proto__":{"private":true}}')
  const bad = [
    undefined,
    null,
    [],
    {},
    { ...suite, ...poison },
    { ...suite, [Symbol('secret')]: true },
    Object.create(suite),
    getter,
    { ...suite, documents: array },
    { ...suite, cases: Array(1) },
    { ...suite, documents: [{ ...first, ...poison }] },
    { ...suite, cases: [{ ...question, private: true }] },
    { ...suite, version: '1' },
    { ...suite, name: ' ' },
    { ...suite, documents: [first, first] },
    { ...suite, cases: [question, question] },
    { ...suite, cases: [{ ...question, expected: 'private' }] },
    { ...suite, cases: [{ ...question, role: 'admin' }] },
    { ...suite, cases: [{ ...question, query: '!!!' }] },
    { ...suite, documents: [{ ...first, access: 'everyone' }] },
    { ...suite, documents: [{ ...first, markdown: '# private\n## secret' }] },
    ...['constructor', '__proto__', 'prototype', 'a#p1', 'a b', 'x'.repeat(65), '\ud800'].map(
      (id) => ({
        ...suite,
        documents: [{ ...first, id }],
        cases: [],
      }),
    ),
  ]
  for (const value of bad)
    assert.throws(
      () => validateWorkspace(value),
      (error) => {
        assert.doesNotMatch(error.message, /private|secret|restricted/)
        return true
      },
    )
  assert.equal(reads, 0)
  assert.equal({}.private, undefined)
})

test('bound raw, expanded and segmented inputs before building an index', () => {
  const make = (markdown) => ({ ...suite, documents: [{ ...first, markdown }], cases: [] })
  assert.doesNotThrow(() => validateWorkspace(make('a'.repeat(32_000))))
  assert.throws(() => validateWorkspace(make('a'.repeat(32_001))), /32000/)
  assert.throws(() => validateWorkspace(make('a\n\n'.repeat(2001))), /2000/)
  assert.throws(
    () => validateWorkspace(make('# ' + 'x'.repeat(2000) + '\n' + 'a\n\n'.repeat(300))),
    /600000/,
  )
  const documents = Array.from({ length: 10 }, (_, i) => ({
    ...first,
    id: String(i),
    markdown: 'x'.repeat(31000),
  }))
  assert.throws(() => validateWorkspace({ ...suite, documents }), /300000/)
  assert.throws(() => validateWorkspace({ ...suite, documents: Array(101) }), /100/)
  assert.throws(() => validateWorkspace({ ...suite, cases: Array(201) }), /200/)
  assert.throws(() => validateWorkspace({ ...suite, name: 'a'.repeat(81) }), /80/)
  assert.throws(
    () => validateWorkspace({ ...suite, documents: [{ ...first, title: 'a'.repeat(121) }] }),
    /120/,
  )
  assert.throws(
    () => validateWorkspace({ ...suite, cases: [{ ...question, query: 'a'.repeat(201) }] }),
    /200/,
  )
  for (const k of [0, 11, '3', 1.5, Infinity, NaN])
    assert.throws(() => validateWorkspace({ ...suite, k }), /Top K/)
})

const trace = {
  version: 1,
  k: 3,
  rows: [
    { id: 'q5', hits: [] },
    { id: 'q4', hits: ['条款'] },
    { id: 'q3', hits: ['internal', 'internal'] },
    { id: 'q2', hits: ['policy', 'internal'] },
    { id: 'q', hits: ['policy', 'policy', '条款'] },
  ],
}

test('external rankings keep repeated passages, match by case ID and never include bodies', () => {
  const { rows, ...counts } = evaluateTrace(suite, trace)
  assert.deepEqual(counts, { passed: 2, total: 5, missed: 1, unexpected: 1, leaks: 1 })
  assert.deepEqual(
    rows.map(({ id, status, rank }) => [id, status, rank]),
    [
      ['q', 'pass', 3],
      ['q2', 'leak', null],
      ['q3', 'pass', 1],
      ['q4', 'unexpected', null],
      ['q5', 'miss', null],
    ],
  )
  assert.deepEqual(rows[1].hits[1], { id: 'internal', passage: '#2', text: '' })
  assert.ok(rows.every((row) => row.hits.every((hit) => hit.text === '')))
  assert.doesNotMatch(JSON.stringify(rows), /退款|refund|restricted|staffonly/)
})

test('a single unauthorized passage fails the case even on a correct first hit', () => {
  const single = { ...suite, cases: [question] }
  for (const hits of [['条款', 'internal', 'internal'], ['internal']]) {
    const report = evaluateTrace(single, { version: 1, k: 3, rows: [{ id: 'q', hits }] })
    assert.equal(report.leaks, 1)
    assert.equal(report.passed + report.unexpected + report.missed, 0)
    assert.equal(report.rows[0].status, 'leak')
  }
})

test('external rankings require an exact, bounded and complete set of known cases', () => {
  const [last, ...rest] = trace.rows
  for (const input of [
    null,
    { ...trace, version: 2 },
    { ...trace, k: '3' },
    { ...trace, k: 4 },
    { ...trace, raw: 'private' },
    { ...trace, rows: rest },
    { ...trace, rows: [rest[0], ...rest] },
    ...[
      { ...last, id: 'unknown' },
      { ...last, query: 'private' },
      { ...last, hits: ['policy', 'policy', 'policy', 'policy'] },
      { ...last, hits: ['unknown'] },
      { ...last, hits: ['policy#p1'] },
      { ...last, hits: [{ id: 'policy', text: 'private' }] },
      { ...last, hits: [null] },
      { ...last, hits: 'policy' },
      { ...last, hits: Array(1) },
    ].map((item) => ({ ...trace, rows: [item, ...rest] })),
  ])
    assert.throws(() => evaluateTrace(suite, input), /检索日志|日志记录|条日志/)
})
