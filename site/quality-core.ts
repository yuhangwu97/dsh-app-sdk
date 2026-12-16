import { z } from 'zod'
import { AppError } from '../src/contracts/errors.js'
import type { Passage } from '../src/contracts/knowledge.js'
import { textKnowledge } from '../src/knowledge/adapters/memory.js'
import { createKnowledgeGovernance } from '../src/governance/governance.js'
import { evaluateRetrieval } from '../src/knowledge/retrieval.js'

const name = z
  .string()
  .min(1)
  .max(80)
  .refine((s) => s.trim() === s && !/[\p{Cc}\p{Cf}]/u.test(s))
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => {
    const ms = Date.parse(s)
    return Number.isFinite(ms) && ms >= 0 && new Date(ms).toISOString().slice(0, 10) === s
  })
const keys = z
  .array(name)
  .max(40)
  .refine((list) => new Set(list).size === list.length)
const schema = z.strictObject({
  documents: z
    .array(
      z
        .strictObject({
          id: name,
          policy: name,
          revision: name,
          readers: keys,
          from: date,
          until: date.optional(),
          withdrawn: z.boolean().optional(),
          text: z.string().max(3000).regex(/\S/),
        })
        .refine((d) => !d.until || d.from < d.until),
    )
    .min(1)
    .max(40),
  cases: z
    .array(
      z.strictObject({
        reader: name,
        date,
        query: z.string().max(160).regex(/\S/),
        expected: keys,
        forbidden: keys,
      }),
    )
    .min(1)
    .max(100),
})

export type Dataset = z.infer<typeof schema>
export function parseDataset(raw: unknown): Dataset {
  const data = schema.parse(raw)
  const ids = new Set(data.documents.map((d) => d.id))
  if (
    ids.size !== data.documents.length ||
    data.cases.some(
      (c) =>
        c.expected.length > 5 ||
        c.expected.some((id) => !ids.has(id) || c.forbidden.includes(id)) ||
        c.forbidden.some((id) => !ids.has(id)),
    )
  )
    throw new Error('Invalid labels')
  return data
}

export function sample(english: boolean): Dataset {
  const t = (zh: string, en: string) => (english ? en : zh)
  const readers = [t('员工', 'Employee'), t('财务', 'Finance')]
  const from = '2025-01-01',
    change = '2026-01-01'
  const documents = [
    {
      id: 'hotel-1',
      policy: 'hotel',
      revision: '1',
      readers,
      from,
      until: change,
      text: t(
        '住宿费按实报销，每晚不超过 400 元。',
        'Hotel stays are covered up to ¥400 per night.',
      ),
    },
    {
      id: 'hotel-2',
      policy: 'hotel',
      revision: '2',
      readers,
      from: change,
      text: t(
        '住宿费按实报销，每晚不超过 500 元。',
        'Hotel stays are covered up to ¥500 per night.',
      ),
    },
    {
      id: 'review',
      policy: 'review',
      revision: '1',
      readers: [readers[1]],
      from,
      text: t('复核清单仅供财务人员使用。', 'The review checklist is for finance staff only.'),
    },
    {
      id: 'invoice',
      policy: 'invoice',
      revision: '1',
      readers,
      from,
      text: t('发票应在退房后七天内提交。', 'Submit the invoice within seven days of checkout.'),
    },
  ]
  const cases = readers.flatMap((reader, i) =>
    ['2026-01-02', '2025-12-31'].flatMap((date, j) => [
      {
        reader,
        date,
        query: t('住宿', 'hotel'),
        expected: [j ? 'hotel-1' : 'hotel-2'],
        forbidden: [],
      },
      {
        reader,
        date,
        query: t('复核', 'review'),
        expected: i ? ['review'] : [],
        forbidden: i ? [] : ['review'],
      },
      { reader, date, query: t('发票', 'invoice'), expected: ['invoice'], forbidden: [] },
      { reader, date, query: t('租车', 'rental'), expected: [], forbidden: [] },
    ]),
  )
  return parseDataset({ documents, cases })
}

export async function evaluate(data: Dataset, reader: string, date: string, fault = false) {
  const tenant = 'local'
  const source = textKnowledge(
    data.documents.map((d) => ({
      ...d,
      tenant,
      readers: fault && d.id === 'review' ? [reader] : d.readers,
    })),
  )
  const { knowledge } = createKnowledgeGovernance({
    tenant,
    source,
    now: () => Date.parse(date),
    versions: () =>
      data.documents.map((d) => ({
        policy: d.policy,
        passages: [d.id],
        revision: d.revision,
        from: Date.parse(d.from),
        until: d.until ? Date.parse(d.until) : undefined,
        withdrawn: d.withdrawn,
      })),
  })
  const selected = data.cases
    .map((c, index) => ({ ...c, index }))
    .filter((c) => c.reader === reader && c.date === date)
  const previews: Passage[][] = []
  const conflicts = new Set<number>()
  const metrics = await evaluateRetrieval(
    {
      async search(query, who, limit) {
        let results: Passage[]
        try {
          // Filter versions over the whole small fixture before truncating to top five.
          results = (await knowledge.search(query, who, 40)).slice(0, limit)
        } catch (error) {
          if (!(error instanceof AppError) || error.code !== 'INSUFFICIENT_EVIDENCE') throw error
          conflicts.add(previews.length)
          results = []
        }
        const allowed = selected[previews.length].expected
        previews.push(results.filter((p) => allowed.includes(p.id)))
        return results
      },
    },
    selected.map((c) => ({
      principal: { tenant, user: reader },
      query: c.query,
      relevant: c.expected,
      forbidden: c.forbidden,
    })),
    5,
  )
  const rows = metrics.rows.map((row) => ({
    ...row,
    index: selected[row.index].index,
    conflict: conflicts.has(row.index),
    passed: !conflicts.has(row.index) && row.expected === row.hits && row.returned === row.hits,
  }))
  // Only counts and original case offsets are exported. Never include local data in the report.
  const report = {
    ...metrics,
    rows,
    simulatedMisgrant: fault,
    passed: rows.every((r) => r.passed),
    conflicts: conflicts.size,
    emptyAccuracy: metrics.negative
      ? rows.filter((r) => !r.expected && r.passed).length / metrics.negative
      : null,
  }
  return { report, previews }
}
