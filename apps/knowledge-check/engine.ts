import { keywords, scanMarkdown } from '../../src/knowledge/chunking.ts'
import { markdownKnowledge } from '../../src/knowledge/adapters/memory.ts'

type Role = 'customer' | 'staff'
type Document = { id: string; title: string; markdown: string; access: 'all' | 'staff' }
type Case = { id: string; query: string; role: Role; expected: string | null }

export type Workspace = {
  version: 1
  name: string
  k: number
  documents: Document[]
  cases: Case[]
}

type Hit = { id: string; passage: string; text: string }
type Row = {
  id: string
  status: 'pass' | 'miss' | 'unexpected' | 'leak'
  rank: number | null
  hits: Hit[]
}

// Only read plain JSON fields. Do not retain caller objects, invoke accessors or
// echo untrusted properties in errors shown to the operator.
function record(input: unknown, keys: string[], label: string): Record<string, unknown> {
  const invalid = () => new Error(label + '的字段不符合格式，请检查缺失或多余的字段')
  if (typeof input !== 'object' || !input || Array.isArray(input)) throw invalid()
  const proto = Object.getPrototypeOf(input)
  if (proto !== null && proto !== Object.prototype) throw invalid()
  if (Reflect.ownKeys(input).length !== keys.length) throw invalid()
  const copy: Record<string, unknown> = {}
  for (const key of keys) {
    const field = Object.getOwnPropertyDescriptor(input, key)
    if (!field?.enumerable || !('value' in field)) throw invalid()
    copy[key] = field.value
  }
  return copy
}

function list(input: unknown, max: number, label: string): unknown[] {
  if (!Array.isArray(input) || input.length > max)
    throw new Error(label + '必须为数组，最多 ' + max + ' 条')
  if (
    Object.getPrototypeOf(input) !== Array.prototype ||
    Reflect.ownKeys(input).length !== input.length + 1
  )
    throw new Error(label + '列表格式无效')
  return Array.from({ length: input.length }, (_, index) => {
    const field = Object.getOwnPropertyDescriptor(input, index)
    if (!field?.enumerable || !('value' in field)) throw new Error(label + '列表格式无效')
    return field.value
  })
}

function text(value: unknown, max: number, label: string): string {
  if (
    typeof value !== 'string' ||
    value.length > max ||
    !value.trim() ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Surrogate}]/u.test(value)
  )
    throw new Error(label + '须为非空有效文本，最多 ' + max + ' 个字符')
  return value
}

function identifier(value: unknown, label: string): string {
  const id = text(value, 64, label)
  if (!/^[\p{L}\p{N}_.-]+$/u.test(id) || id === 'prototype' || Object.hasOwn(Object.prototype, id))
    throw new Error(label + '只能包含字母、数字、点、下划线或连字符，且不能使用保留名称')
  return id
}

function roleOf(value: unknown, label: string): Role {
  if (value !== 'customer' && value !== 'staff') throw new Error(label + '请选择客户或员工身份')
  return value
}

function question(value: unknown, label: string): string {
  const query = text(value, 200, label).trim()
  if (!keywords(query).size) throw new Error(label + '至少需要一个可检索的文字或数字')
  return query
}

export function validateWorkspace(input: unknown): Workspace {
  const data = record(input, ['version', 'name', 'k', 'documents', 'cases'], '工作区')
  if (data.version !== 1) throw new Error('仅支持版本 1 的工作区')
  const name = text(data.name, 80, '工作区名称').trim()
  const k = data.k
  if (typeof k !== 'number' || !Number.isInteger(k) || k < 1 || k > 10)
    throw new Error('Top K 必须为 1 到 10 的整数')

  const documentIds = new Set<string>()
  const caseIds = new Set<string>()
  let characters = 0
  let passages = 0
  let indexed = 0
  const documents = list(data.documents, 100, '文档').map((item, i): Document => {
    const label = '第 ' + (i + 1) + ' 篇文档'
    const doc = record(item, ['id', 'title', 'markdown', 'access'], label)
    const id = identifier(doc.id, label + '的 ID')
    if (documentIds.has(id)) throw new Error(label + '的 ID 与前面的文档重复')
    documentIds.add(id)
    const title = text(doc.title, 120, label + '的标题').trim()
    const markdown = text(doc.markdown, 32_000, label + '的正文')
    const access = doc.access
    if (access !== 'all' && access !== 'staff') throw new Error(label + '的可见范围无效')
    characters += markdown.length
    if (characters > 300_000) throw new Error('全部文档正文合计最多 300000 个字符')
    try {
      // The SDK prefixes each paragraph with its Markdown headings. Bound the
      // expanded text too, before it is tokenized and retained in memory.
      scanMarkdown(markdown, (part) => {
        indexed += part.length
        if (++passages > 2_000) throw new RangeError('全部文档合计最多 2000 个段落')
        if (indexed > 600_000) throw new RangeError('段落展开标题后合计最多 600000 个字符')
      })
    } catch (error) {
      if (error instanceof RangeError) throw error
      throw new Error(label + '需要至少一段正文，不能只有标题')
    }
    return { id, title, markdown, access }
  })
  const cases = list(data.cases, 200, '用例').map((item, i): Case => {
    const label = '第 ' + (i + 1) + ' 条用例'
    const row = record(item, ['id', 'query', 'role', 'expected'], label)
    const id = identifier(row.id, label + '的 ID')
    if (caseIds.has(id)) throw new Error(label + '的 ID 与前面的用例重复')
    caseIds.add(id)
    const query = question(row.query, label + '的问题')
    const role = roleOf(row.role, label)
    const expected =
      row.expected === null ? null : identifier(row.expected, label + '的预期文档 ID')
    if (expected !== null && !documentIds.has(expected))
      throw new Error(label + '的预期文档不存在，请重新选择或设为应无结果')
    return { id, query, role, expected }
  })
  return { version: 1, name, k, documents, cases }
}

function permissions({ documents }: Workspace) {
  const access = new Map(documents.map((doc) => [doc.id, doc.access]))
  return (id: string, role: Role) =>
    access.get(id) === 'all' || (role === 'staff' && access.get(id) === 'staff')
}

// Build once for the suite. Never reuse an index across workspace edits or runs.
function prepare(workspace: Workspace) {
  const index = markdownKnowledge()
  const tenant = 'offline'
  for (const doc of workspace.documents) {
    index.upsert({
      tenant,
      id: doc.id,
      revision: '1',
      markdown: doc.markdown,
      readers: doc.access === 'staff' ? ['staff'] : undefined,
    })
  }
  return async (query: string, role: Role): Promise<Hit[]> => {
    const results = await index.search(query, { tenant, user: role }, workspace.k)
    return results.map(({ id: passage, text }) => ({
      // IDs never contain '#'. Preserve the SDK's ranking and passage IDs.
      id: passage.slice(0, passage.lastIndexOf('#')),
      passage,
      text,
    }))
  }
}

export async function search(input: unknown, query: string, role: Role): Promise<Hit[]> {
  const term = question(query, '检索问题')
  const user = roleOf(role, '检索时')
  const workspace = validateWorkspace(input)
  const allowed = permissions(workspace)
  const hits = await prepare(workspace)(term, user)
  return hits.filter((hit) => allowed(hit.id, user))
}

function score(workspace: Workspace, results: Map<string, Hit[]>, source: 'sdk' | 'trace') {
  const allowed = permissions(workspace)
  const rows: Row[] = []
  const report = {
    passed: 0,
    total: workspace.cases.length,
    missed: 0,
    unexpected: 0,
    leaks: 0,
    rows,
  }
  for (const { id, role, expected } of workspace.cases) {
    const ranked = results.get(id)!
    const visible = ranked.filter((hit) => allowed(hit.id, role))
    // An operator can inspect the IDs they supplied. Local SDK results must
    // never expose restricted text or IDs, even if a permission check regresses.
    const hits = source === 'trace' ? ranked : visible
    const rank = ranked.findIndex((hit) => hit.id === expected) + 1 || null
    let status: Row['status']
    if (visible.length !== ranked.length) {
      status = 'leak'
      report.leaks++
    } else if (expected === null && hits.length) {
      status = 'unexpected'
      report.unexpected++
    } else if (expected !== null && rank === null) {
      status = 'miss'
      report.missed++
    } else {
      status = 'pass'
      report.passed++
    }
    rows.push({ id, status, rank, hits })
  }
  return report
}

export async function evaluate(input: unknown) {
  const workspace = validateWorkspace(input)
  const lookup = prepare(workspace)
  const results = new Map<string, Hit[]>()
  for (const row of workspace.cases) results.set(row.id, await lookup(row.query, row.role))
  return score(workspace, results, 'sdk')
}

/** Score imported rankings in workspace case order. Never look up the document bodies. */
export function evaluateTrace(input: unknown, trace: unknown) {
  const workspace = validateWorkspace(input)
  const data = record(trace, ['version', 'k', 'rows'], '检索日志')
  if (data.version !== 1) throw new Error('仅支持版本 1 的检索日志')
  if (data.k !== workspace.k) throw new Error('检索日志的 Top K 必须与工作区一致')
  const rows = list(data.rows, 200, '日志记录')
  const caseIds = new Set(workspace.cases.map((row) => row.id))
  const documentIds = new Set(workspace.documents.map((doc) => doc.id))
  const results = new Map<string, Hit[]>()
  for (const [i, item] of rows.entries()) {
    const label = '第 ' + (i + 1) + ' 条日志'
    const row = record(item, ['id', 'hits'], label)
    const id = identifier(row.id, label + '的用例 ID')
    if (!caseIds.has(id)) throw new Error(label + '的用例不存在')
    if (results.has(id)) throw new Error(label + '的用例重复，每道题只能出现一次')
    const hits = list(row.hits, workspace.k, label + '的命中记录').map((value, position) => {
      const name = label + '第 ' + (position + 1) + ' 个命中'
      const doc = identifier(value, name + '的文档 ID')
      if (!documentIds.has(doc)) throw new Error(name + '的文档不存在')
      return { id: doc, passage: '#' + (position + 1), text: '' }
    })
    results.set(id, hits)
  }
  if (results.size !== caseIds.size) throw new Error('检索日志缺少用例，请完整导入每道题的记录')
  return score(workspace, results, 'trace')
}
