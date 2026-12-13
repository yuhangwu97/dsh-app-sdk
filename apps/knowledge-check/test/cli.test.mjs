import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const file = 'private-file.json'
const traceFile = 'private-ranking.json'
const workspace = {
  version: 1,
  name: 'private-workspace',
  k: 2,
  documents: [
    {
      id: 'private-doc',
      title: 'private-title',
      markdown: 'privateReturns 退货期限',
      access: 'all',
    },
    {
      id: 'private-staff',
      title: 'private-label',
      markdown: 'privateRota 值班安排',
      access: 'staff',
    },
  ],
  cases: [
    { id: 'private-one', query: 'privateReturns', role: 'customer', expected: 'private-doc' },
    { id: 'private-two', query: 'privateRota', role: 'customer', expected: null },
    { id: 'private-three', query: 'privateRota', role: 'staff', expected: 'private-staff' },
  ],
}

// Copy the bundle out of the checkout to also test offline use without installed packages.
async function isolated(check) {
  const cwd = await mkdtemp(join(tmpdir(), 'private-check-'))
  try {
    await copyFile(new URL('../dist/check.mjs', import.meta.url), join(cwd, 'check.mjs'))
    const save = (data, target = file) => writeFile(join(cwd, target), data)
    const run = (exit, ...args) => {
      const { error, signal, status, stdout, stderr } = spawnSync(
        process.execPath,
        ['check.mjs', ...args],
        {
          cwd,
          encoding: 'utf8',
          timeout: 15_000,
        },
      )
      assert.ifError(error)
      assert.equal(signal, null)
      assert.doesNotMatch(stdout + stderr, /private|退货期限|值班安排|\.mjs:\d+/i)
      assert.equal(status, exit)
      if (args.includes('--json')) {
        assert.equal(stderr, '')
        return JSON.parse(stdout)
      }
      if (exit === 2) {
        assert.equal(stdout, '')
        return stderr
      }
      assert.equal(stderr, '')
      return stdout
    }
    await check(save, run)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

test('help and argument errors do not echo user-supplied paths or flags', () =>
  isolated(async (_save, run) => {
    assert.match(run(0, '--help'), /4 MiB/)
    assert.match(run(0, '-h'), /--json/)
    for (const args of [[], ['--private-option'], [file, file]]) {
      assert.match(run(2, ...args), /--help/)
    }
    for (const args of [[], ['--json', file], [file, '--private-option']]) {
      assert.deepEqual(run(2, '--json', ...args), { error: 'INVALID_ARGUMENTS' })
    }
  }))

test('all cases pass including a customer restricted from staff content', () =>
  isolated(async (save, run) => {
    await save(JSON.stringify(workspace))
    assert.deepEqual(run(0, '--json', file), {
      passed: 3,
      total: 3,
      missed: 0,
      unexpected: 0,
      leaks: 0,
      failures: [],
    })
    assert.equal(run(0, file).trim(), 'Passed 3/3 | Missed 0 | Unexpected 0 | Leaks 0')
  }))

test('only failing case numbers and statuses are reported in original order', () =>
  isolated(async (save, run) => {
    const [first, second, third] = workspace.cases
    await save(
      JSON.stringify({
        ...workspace,
        cases: [
          first,
          { ...third, query: 'privateMissing' },
          second,
          { id: 'private-four', query: 'privateReturns', role: 'customer', expected: null },
        ],
      }),
    )
    assert.deepEqual(run(1, '--json', file), {
      passed: 2,
      total: 4,
      missed: 1,
      unexpected: 1,
      leaks: 0,
      failures: [
        { caseNumber: 2, status: 'miss' },
        { caseNumber: 4, status: 'unexpected' },
      ],
    })
    assert.deepEqual(run(1, file).trim().split('\n'), [
      'Passed 2/4 | Missed 1 | Unexpected 1 | Leaks 0',
      'Case 2 miss',
      'Case 4 unexpected',
    ])
  }))

test('missing, invalid, and empty workspaces cannot pass CI', () =>
  isolated(async (save, run) => {
    const invalid = { error: 'INVALID_WORKSPACE' }
    assert.deepEqual(run(2, '--json', file), invalid)
    assert.deepEqual(run(2, '--json', '.'), invalid)
    const malformedUtf8 = Buffer.from(JSON.stringify(workspace))
    malformedUtf8[malformedUtf8.indexOf(workspace.name)] = 0xff
    for (const input of [
      '{"privateKey":',
      JSON.stringify({ ...workspace, version: 8 }),
      malformedUtf8,
    ]) {
      await save(input)
      assert.deepEqual(run(2, '--json', file), invalid)
      assert.match(run(2, file), /Cannot read or validate/)
    }
    await save(JSON.stringify({ ...workspace, cases: [] }))
    assert.deepEqual(run(2, '--json', file), { error: 'NO_CASES' })
    assert.match(run(2, file), /at least one case/)
  }))

test('the 4 MiB limit counts UTF-8 bytes and includes the boundary', () =>
  isolated(async (save, run) => {
    const input = Buffer.alloc(4 * 1024 * 1024, 32)
    input.write(JSON.stringify(workspace))
    await save(input)
    assert.equal(run(0, '--json', file).passed, 3)
    await save(Buffer.concat([input, Buffer.from(' ')]))
    assert.deepEqual(run(2, '--json', file), { error: 'INVALID_WORKSPACE' })
  }))

test('trace scores an external ranking and locates forbidden hits by workspace case number', () =>
  isolated(async (save, run) => {
    await save(JSON.stringify(workspace))
    const trace = {
      version: 1,
      k: 2,
      rows: [
        { id: 'private-three', hits: [] },
        { id: 'private-one', hits: ['private-doc'] },
        { id: 'private-two', hits: ['private-staff'] },
      ],
    }
    await save(JSON.stringify(trace), traceFile)
    assert.deepEqual(run(1, '--json', '--trace', traceFile, file), {
      passed: 1,
      total: 3,
      missed: 1,
      unexpected: 0,
      leaks: 1,
      failures: [
        { caseNumber: 2, status: 'leak' },
        { caseNumber: 3, status: 'miss' },
      ],
    })
    assert.match(run(1, file, '--trace', traceFile), /Case 2 leak/)
    trace.rows[0].hits = ['private-staff']
    trace.rows[2].hits = []
    await save(JSON.stringify(trace), traceFile)
    assert.equal(run(0, '--trace', traceFile, '--json', file).passed, 3)
  }))

test('missing, invalid or inconsistent traces never fall back to a passing local search', () =>
  isolated(async (save, run) => {
    await save(JSON.stringify(workspace))
    const rows = workspace.cases.map(({ id }) => ({ id, hits: [] }))
    const invalid = { error: 'INVALID_WORKSPACE_OR_TRACE' }
    const overLimit = Buffer.alloc(4 * 1024 * 1024 + 1, 32)
    overLimit.write(JSON.stringify({ version: 1, k: 2, rows }))
    const score = () => run(2, '--json', '--trace', traceFile, file)
    assert.deepEqual(score(), invalid)
    for (const raw of [
      '{"privateKey":',
      'null',
      JSON.stringify({ version: 1, k: 1, rows }),
      JSON.stringify({ version: 1, k: 2, rows: rows.slice(1) }),
      JSON.stringify({ version: 1, k: 2, rows: [rows[0], rows[0], rows[2]] }),
      JSON.stringify({
        version: 1,
        k: 2,
        rows: [{ ...rows[0], hits: Array(3).fill('private-doc') }, ...rows.slice(1)],
      }),
      overLimit,
    ]) {
      await save(raw, traceFile)
      assert.deepEqual(score(), invalid)
    }
    assert.match(run(2, '--trace', traceFile, file), /workspace or trace/)
    for (const args of [
      ['--trace'],
      ['--trace', '--json'],
      ['--trace', traceFile, '--trace', traceFile],
    ]) {
      assert.deepEqual(run(2, '--json', file, ...args), { error: 'INVALID_ARGUMENTS' })
    }
  }))
