// Source checkout only. Never accepts a production URL or an existing database.
import assert from 'node:assert/strict'
import { evaluateRetrieval } from '@yuhangwu97/dsh-app-sdk/knowledge'
import { postgresKeywordIndex, postgresKnowledge } from '@yuhangwu97/dsh-app-sdk/postgres'
import { keywords } from '../dist/knowledge/chunking.js'
import { withDatabase } from '../test/integration/database.mjs'

// Only for the randomly generated local roles in withDatabase.
export async function installIndex({ admin, configs }) {
  const grants = []
  for (const { read, ingest } of Object.values(configs)) {
    for (const { user } of [read, ingest]) assert.match(user, /^dsh_test_[a-f0-9]+_[ab]_(read|ingest)$/)
    grants.push(
      'GRANT SELECT ON dsh_app.passage_terms TO ' + read.user,
      'GRANT SELECT,INSERT,DELETE ON dsh_app.passage_terms TO ' + ingest.user,
    )
  }
  // One query keeps the lock, backfill and grants on the same connection.
  await admin.query('BEGIN;\n' + postgresKeywordIndex + grants.join(';\n') + ';\nCOMMIT')
}

const student = { tenant: 'a', user: 'student' }
const teacher = { tenant: 'a', user: 'teacher' }

// Topic labels cover alternate phrasing, missing terms, ambiguous cases and real ACL differences.
const documents = [
  ['refund', '商品签收后七日内可以申请退款。'],
  ['return', '退货运费由商家承担，申请后等待审核。'],
  ['delivery', '快递签收须提供取件码，凭证可在个人中心下载。'],
  ['invoice', '电子发票可在财务中心重新开具。'],
  ['payment', '财务中心可查询支付记录，也可线上申请退款。'],
  ['transcript', '成绩单补办请携带学生证到教务处。'],
  ['exam', '补考和缓考须在教务处登记。'],
  ['teacher', '补考答案和评分标准仅供授课人员查看。', ['teacher']],
  ['secret', 'staffonly confidential', ['teacher']],
  ['wifi', 'Guests can reset the campus WiFi password at reception.'],
  ['account', 'Account suspension requires a password reset.'],
  ['unlisted', 'unpublished', []],
]
const privateIds = ['secret#p1', 'teacher#p1']
const cases = [
  ['申请退款', ['refund', 'payment']],
  ['退货运费谁付', ['return']],
  ['收到货以后可以退钱吗', ['refund']],
  ['电子发票在哪里补开', ['invoice']],
  ['报销凭据去哪领', ['invoice']],
  ['支付凭证', ['payment']],
  ['补办成绩单', ['transcript']],
  ['补考答案和评分标准', ['exam']],
  ['补考答案和评分标准', ['teacher'], teacher],
  ['wifi password', ['wifi']],
  ['RESET password account', ['account']],
  ['staffonly', []],
  ['staffonly', ['secret'], teacher],
  ['unpublished', [], teacher],
  ['interplanetary', []],
  ['otherschool', []],
].map(([query, relevant, principal = student]) => ({
  principal,
  query,
  relevant: relevant.map((id) => id + '#p1'),
  forbidden: ['unlisted#p1', ...(principal === student ? privateIds : [])],
}))

async function seed(pool, size) {
  const subjects = ['物理', '音乐', '美术', '历史', '化学', '地理', '机械', '建筑']
  const events = ['教室安排', '设备预约', '教材领取', '选课说明', '实验安全']
  const writer = pool('a', 'ingest')
  for (let offset = 0; offset < size; offset += 500) {
    const rows = []
    for (let i = offset; i < Math.min(size, offset + 500); i++) {
      const [id, body, readers = null] = documents[i] ?? [
        'course-' + i,
        subjects[i % subjects.length] + '专业 ' + events[i % events.length] +
          ' 校区' + (i % 11) + ' 班级 C' + i + ' 参考编号 R' + (i % 137),
        i % 7 === 0 ? ['teacher'] : null,
      ]
      rows.push({ id, body, readers, terms: [...keywords(body, true)] })
    }
    await writer.query(
      `INSERT INTO dsh_app.passages (tenant,document,ordinal,revision,body,readers,terms)
       SELECT 'a',id,1,'a1',body,readers,terms
       FROM jsonb_to_recordset($1::jsonb) AS r(id text,body text,readers text[],terms text[])`,
      [JSON.stringify(rows)],
    )
  }
  const b = postgresKnowledge({ tenant: 'b', reader: pool('b', 'read'), writer: pool('b', 'ingest') })
  await b.upsert({ tenant: 'b', id: 'refund', revision: 'b1', markdown: 'otherschool 申请退款' })
  assert.equal((await b.search('otherschool', { tenant: 'b', user: 'student' }))[0].revision, 'b1')
}

// Explain the actual SDK query inside its reader transaction. Do not time EXPLAIN.
async function inspectPlan(pool, query) {
  const indexes = new Set()
  let passageScans = 0
  const reader = {
    async connect() {
      const c = await pool.connect()
      return {
        release: (destroy) => c.release(destroy),
        async query(sql, values) {
          if (sql.includes('dsh_app.passage_terms')) {
            const result = await c.query('EXPLAIN (ANALYZE, FORMAT JSON) ' + sql, values)
            function visit(plan) {
              if (plan['Index Name'] && plan['Actual Loops']) indexes.add(plan['Index Name'])
              if (plan['Node Type'] === 'Seq Scan' && plan['Relation Name'] === 'passages')
                passageScans += plan['Actual Loops']
              for (const child of plan.Plans ?? []) visit(child)
            }
            visit(result.rows[0]['QUERY PLAN'][0].Plan)
          }
          return c.query(sql, values)
        },
      }
    },
  }
  const kb = postgresKnowledge({ tenant: 'a', reader, keywordIndex: true })
  await kb.search(query, student)
  return { indexes: [...indexes].sort(), passageScans }
}

function timings(ms) {
  const sorted = ms.toSorted((a, b) => a - b)
  const quantile = (q) => Number(sorted[Math.ceil(ms.length * q) - 1].toFixed(2))
  return { samples: ms.length, p50Ms: quantile(0.5), p95Ms: quantile(0.95) }
}

async function measure(kb, suite) {
  const ms = []
  const outcomes = []
  const measured = {
    async search(...args) {
      const start = performance.now()
      const rows = await kb.search(...args)
      ms.push(performance.now() - start)
      for (const row of rows) assert.equal(row.revision, 'a1', 'cross-tenant revision')
      outcomes.push(rows.map(({ id }) => id))
      return rows
    },
  }
  await kb.search('成绩单', student)
  const { rows, ...quality } = await evaluateRetrieval(measured, suite, 5)
  assert.equal(quality.forbiddenHits, 0)
  assert.equal(quality.emptyAccuracy, 1)
  return { outcomes, metrics: { ...quality, ...timings(ms) } }
}

async function main() {
  const size = Number(process.env.DSH_BENCH_PASSAGES ?? 10000)
  assert.ok(Number.isSafeInteger(size) && size >= 1000 && size <= 100000)
  await withDatabase(async (db) => {
    const { pool, admin } = db
    await seed(pool, size)
    await admin.query('ANALYZE dsh_app.passages')
    const reader = pool('a', 'read')
    const plain = postgresKnowledge({ tenant: 'a', reader })
    const indexed = postgresKnowledge({ tenant: 'a', reader, keywordIndex: true })
    // Keep workload timings separate from relevance metrics so exact IDs cannot pad recall.
    const workload = Array.from({ length: 150 }, (_, i) => {
      const n = documents.length + ((i + 1) * 617) % (size - documents.length)
      const common = ['物理 设备预约', '机械 教材领取', '历史 教室安排', '音乐 实验安全']
      return {
        group: ['rare', 'medium', 'common'][i % 3],
        query: ['C' + n, 'R' + (n % 137), common[i % common.length]][i % 3],
      }
    })
    const before = performance.now()
    await installIndex(db)
    const buildMs = Math.round(performance.now() - before)
    const plans = {}
    for (const { group, query } of workload.slice(0, 3)) plans[group] = await inspectPlan(reader, query)
    const { rows: [stats] } = await admin.query(
      `SELECT current_setting('server_version') AS version, count(*)::int AS postings,
       pg_total_relation_size('dsh_app.passage_terms')::float8 AS bytes FROM dsh_app.passage_terms`,
    )
    const scan = await measure(plain, cases)
    const index = await measure(indexed, cases)
    assert.deepEqual(index.outcomes, scan.outcomes, 'quality rankings changed')
    const durations = {
      scan: { rare: [], medium: [], common: [] },
      index: { rare: [], medium: [], common: [] },
    }
    // Alternate order within each pair to balance warm caches and host load.
    for (const [i, { query, group }] of workload.entries()) {
      const pair = [['scan', plain], ['index', indexed]]
      if (i % 2) pair.reverse()
      const observed = []
      for (const [name, kb] of pair) {
        const started = performance.now()
        const hits = await kb.search(query, student, 5)
        durations[name][group].push(performance.now() - started)
        for (const hit of hits) {
          assert.equal(hit.revision, 'a1')
          const course = /^course-(\d+)#p1$/.exec(hit.id)
          assert.ok(course && Number(course[1]) % 7 !== 0, 'unexpected or restricted course')
        }
        observed.push(hits)
      }
      assert.deepEqual(observed[0], observed[1], 'ordered results changed')
    }
    function summarize(quality, groups) {
      return {
        quality,
        workload: timings(Object.values(groups).flat()),
        groups: Object.fromEntries(Object.entries(groups).map(([k, ms]) => [k, timings(ms)])),
      }
    }
    console.log(JSON.stringify({
      ...stats, tenantPassages: size, buildMs, plans, equalResults: true,
      scan: summarize(scan.metrics, durations.scan),
      index: summarize(index.metrics, durations.index),
    }, null, 2))
    assert.ok(plans.rare.indexes.includes('passage_terms_pkey'), 'reader did not use the term index')
    assert.equal(plans.rare.passageScans, 0, 'rare search scanned the passages table')
  })
}

if (import.meta.main) await main()
