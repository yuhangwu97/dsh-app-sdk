import { createHash } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import type { BusinessTool } from '@yuhangwu97/dsh-app-sdk/internal/contracts/tool.js'
import type { PostgresPool } from '@yuhangwu97/dsh-app-sdk/internal/contracts/storage.js'
import {
  dingtalkUserTool, feishuDocumentTool, giteaIssueTool, openApiGetTool, postgresLookupTool,
  expenseStatusFields, expenseStatusTool, orderStatusFields, orderStatusTool,
  readConnector, wecomDepartmentTool, type ConnectorPolicy, type HttpConnectorPolicy,
} from '@yuhangwu97/dsh-app-sdk/internal/connectors/index.js'
import { connectorAuthHeader } from './connector-policy.js'
import { idInput } from '@yuhangwu97/dsh-app-sdk/internal/connectors/base.js'
import { mappedLookup, mappingFields, type MappingSummary } from '@yuhangwu97/dsh-app-sdk/internal/connectors/mapped.js'
import type { StudioPlugin } from './extensions.js'

const key = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const distinct = (ids: string[]) => new Set(ids).size === ids.length
const fields = z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/))
  .min(1).max(16).refine(distinct)
  .refine(names => !names.some(k => ['__proto__', 'prototype', 'constructor', 'tenant_id', 'reader_id'].includes(k)))
const apps = z.array(key).min(1).max(100).refine(distinct)
export const connectorFields = {
  id: z.string().regex(/^[a-z][a-z0-9_]{0,47}$/).refine(v => v !== 'demo'),
  name: z.string().trim().min(1).max(60).regex(/^[^\p{C}]+$/u),
  revision: key, apps, timeoutMs: z.int().min(1).max(60000).optional(),
}
const baseURL = z.string().url().max(2048).regex(/^https:\/\/[^\\\s@?#]+$/)
const common = connectorFields
const network = <T extends z.ZodRawShape>(access: T) => z.discriminatedUnion('kind', [
  z.strictObject({ ...common, ...access, kind: z.literal('feishu') }),
  z.strictObject({ ...common, ...access, kind: z.literal('dingtalk') }),
  z.strictObject({ ...common, ...access, kind: z.literal('wecom') }),
  z.strictObject({ ...common, ...access, kind: z.literal('gitea'), baseURL, owner: idInput, repo: idInput }),
  z.strictObject({ ...common, ...access, kind: z.literal('expense'), baseURL }),
  z.strictObject({ ...common, ...access, kind: z.literal('order'), baseURL }),
  z.strictObject({ ...common, ...access, kind: z.literal('openapi'), baseURL, ...mappingFields, authHeader: connectorAuthHeader }),
  z.strictObject({ ...common, ...access, kind: z.literal('http'), baseURL, path: z.string().min(1).max(512), fields }),
])
const auth = {
  token: z.string().regex(/^[!-~]{1,8192}$/),
  grants: z.array(z.strictObject({ user: key, ids: z.array(idInput).min(1).max(1000).refine(distinct) }))
    .min(1).max(1000).refine(rows => distinct(rows.map(row => row.user))),
}
const settings = z.array(network(auth)).max(48)
const service = {
  token: z.custom<HttpConnectorPolicy['token']>(fn => typeof fn === 'function'),
  authorize: z.custom<ConnectorPolicy['authorize']>(fn => typeof fn === 'function'),
}
const database = z.strictObject({
  ...common, kind: z.literal('postgres'), authorize: service.authorize,
  reader: z.custom<PostgresPool>(value => !!value && typeof (value as PostgresPool).connect === 'function'),
  schema: key, view: key, fields,
})
const binding = z.union([database, network(service)])
const listGrants = new WeakMap<ConnectorPolicy['authorize'], (who: Parameters<ConnectorPolicy['authorize']>[0]) => boolean>()
export function allowConnectorList(authorize: ConnectorPolicy['authorize'], check: (who: Parameters<ConnectorPolicy['authorize']>[0]) => boolean) {
  listGrants.set(authorize, check)
}
export type StudioConnectorBinding = z.input<typeof binding>
type Kind = StudioConnectorBinding['kind'] | 'demo'
const directory: Record<Kind, { title: string; category: string; summary: string; input: string; output: string[] }> = {
  demo: { title: '本机单据查询', category: '本机体验', summary: '在本机读取一条示例单据，体验授权、编排和撤权。', input: 'A41', output: ['id', 'category', 'status'] },
  feishu: { title: '飞书文档', category: '办公协作', summary: '读取新版文档标题与修订号，不返回正文。', input: '27 位文档 ID', output: ['id', 'title', 'revision'] },
  dingtalk: { title: '钉钉成员', category: '组织目录', summary: '按成员 ID 读取显示名称，不返回手机号、邮箱或角色。', input: '企业 userId', output: ['id', 'name'] },
  wecom: { title: '企业微信部门', category: '组织目录', summary: '读取部门名称与上级部门编号，不返回成员名单。', input: '正整数部门 ID', output: ['id', 'name', 'parentId'] },
  gitea: { title: 'Gitea 工单', category: '办公协作', summary: '读取固定仓库的工单标题及状态，排除合并请求与正文。', input: '工单编号', output: ['number', 'title', 'state'] },
  expense: { title: '本人报销进度', category: '业务数据', summary: '按报销单号查询本人报销进度、单据版本和回执号。', input: '报销单号', output: expenseStatusFields },
  order: { title: '本人订单状态', category: '业务数据', summary: '查询本人订单状态、订单版本和回执号，不返回金额或收货信息。', input: '订单号', output: orderStatusFields },
  openapi: { title: 'OpenAPI 单据查询', category: '业务数据', summary: '按登录企业、员工及单号核验归属，只返回选定字段。', input: '单据编号', output: [] },
  http: { title: 'HTTP 查询', category: '业务数据', summary: '调用获批的单记录 HTTPS GET，核对响应 ID 并筛选字段。', input: '记录 ID', output: [] },
  postgres: { title: 'PostgreSQL 视图', category: '业务数据', summary: '在只读事务中同时匹配企业、读者和记录编号。', input: '记录 ID', output: [] },
}
function invalid(): never { throw new AppError('INVALID_INPUT', 'Connector configuration') }

// Bind static record grants to the reviewed connector without attaching grant lists to its public catalog.
const grantPins = new WeakMap<ConnectorPolicy['authorize'], string>()
// Only the wizard's single-reader grants can be converted without changing access semantics.
const recipes = new WeakMap<ConnectorPolicy['authorize'], { token: string; user: string; ids: string[] }>()
export function wizardRecipe(row: StudioConnectorBinding) {
  return row.kind === 'openapi' ? recipes.get(row.authorize) : undefined
}

/** Convert a private JSON configuration to fixed resource grants. Dynamic credentials use SDK callbacks. */
export function parseStudioConnectorSettings(input: unknown): StudioConnectorBinding[] {
  const result = settings.safeParse(input)
  if (!result.success) invalid()
  return result.data.map(entry => {
    const { token, grants, ...config } = entry
    const allowed = new Map(grants.map(row => [row.user, new Set(row.ids)]))
    const authorize: ConnectorPolicy['authorize'] = (who, id) => allowed.get(who.user)?.has(id) === true
    if (entry.kind === 'openapi') {
      if ((!entry.authHeader && !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) || entry.inputs.some(row => row.value === token)) invalid()
      allowConnectorList(authorize, who => allowed.has(who.user))
      if (grants.length === 1 && !entry.timeoutMs) recipes.set(authorize, { token, ...grants[0] })
      const scope = [...allowed.entries()].sort(([a], [b]) => a < b ? -1 : 1)
        .map(([user, ids]) => [user, [...ids].sort()])
      grantPins.set(authorize, createHash('sha256').update(JSON.stringify(scope)).digest('hex'))
    }
    return { ...config, token: () => token, authorize }
  })
}

function lookup(tenant: string, entry: Exclude<StudioConnectorBinding, { kind: 'openapi' }>): BusinessTool {
  const policy = {
    name: 'lookup_' + entry.id, description: directory[entry.kind].summary,
    tenant, timeoutMs: entry.timeoutMs, authorize: entry.authorize,
  }
  const output = (fields: string[]) => z.object(Object.fromEntries(fields.map(field =>
    [field, z.union([z.string().max(2048), z.number(), z.boolean(), z.null()])])))
  switch (entry.kind) {
    case 'postgres': return postgresLookupTool({
      ...policy, reader: entry.reader, schema: entry.schema, view: entry.view, output: output(entry.fields),
    })
    case 'feishu': return feishuDocumentTool({ ...policy, token: entry.token })
    case 'dingtalk': return dingtalkUserTool({ ...policy, token: entry.token })
    case 'wecom': return wecomDepartmentTool({ ...policy, token: entry.token })
    case 'expense': return expenseStatusTool({ ...policy, token: entry.token, baseURL: entry.baseURL })
    case 'order': return orderStatusTool({ ...policy, token: entry.token, baseURL: entry.baseURL })
    case 'gitea': return giteaIssueTool({
      ...policy, token: entry.token, baseURL: entry.baseURL, owner: entry.owner, repo: entry.repo,
    })
    case 'http': {
      // Reuse the exact route, ID and output checks of the SDK's constrained OpenAPI profile.
      const get = { operationId: policy.name, parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }] }
      return openApiGetTool({
        ...policy, token: entry.token, baseURL: entry.baseURL, path: entry.path, operationId: get.operationId,
        document: { openapi: '3.1.0', paths: { [entry.path]: { get } } }, output: output(entry.fields),
      })
    }
  }
}

export interface StudioConnectorListing {
  kind: Kind
  title: string
  category: string
  summary: string
  input: string
  output: string[]
  binding?: { name: string; plugin: string; revision: string; apps: string[]; mapping?: MappingSummary
    http?: { method: string; path: string; list: boolean; fields: string[]; chained: boolean } }
}

/** Only the catalog is browser-safe. Pass the plugins directly into this tenant's Studio runtime. */
export function createStudioConnectors({ tenant, bindings = [], demo = false }: {
  tenant: string
  bindings?: readonly StudioConnectorBinding[]
  demo?: boolean
}) {
  const parsed = z.array(binding).max(48).safeParse(bindings)
  if (!key.safeParse(tenant).success || !parsed.success || !distinct(parsed.data.map(row => row.id)) ||
      typeof demo !== 'boolean' || (demo && parsed.data.some(entry => entry.kind !== 'openapi' || entry.baseURL !== 'https://example.invalid'))) invalid()
  const plugins: StudioPlugin[] = []
  const catalog: StudioConnectorListing[] = []
  function add(kind: Kind, id: string, name: string, revision: string, apps: string[],
    output: string[], target: string[], tool: BusinessTool, mapping?: MappingSummary) {
    const plugin = 'connector-' + id
    const descriptor = directory[kind]
    const allowed = new Set(apps)
    // Bind approval to the reviewed target, fields and allowed apps. Credentials never enter the digest.
    const scope = [tenant, kind, revision, target, output, [...apps].sort()]
    const digest = createHash('sha256').update(JSON.stringify(scope)).digest('hex')
    plugins.push({
      id: plugin, name, version: '1.0.0-' + digest.slice(0, 24), tools: [tool.name],
      summary: descriptor.summary, refreshOnResume: true,
      async execute({ principal, app, input, signal, checkAccess }) {
        if (principal.tenant !== tenant || (kind !== 'demo' && !allowed.has(app))) throw new AppError('DENIED')
        const value = await tool.invoke({ id: input.trim() }, { principal, signal, checkAccess })
        if (value.length > 16000) throw new AppError('INVALID_OUTPUT')
        return value
      },
    })
    catalog.push({ ...descriptor, kind, output: [...output], binding: {
      name, plugin, revision, apps: [...apps], ...(mapping && { mapping }),
    } })
  }
  if (demo) {
    const local = readConnector({
      tenant, name: 'lookup_demo', description: directory.demo.summary,
      authorize: (_, id) => id === 'A41',
      output: z.object({ id: idInput, category: z.string(), status: z.string() }),
      read: id => ({ id, category: '差旅报销', status: '已提交' }),
    })
    add('demo', 'demo', directory.demo.title, '1', [], directory.demo.output, [], local)
  }
  for (const entry of parsed.data) {
    if (entry.kind === 'openapi') {
      const mapped = mappedLookup({ ...entry, tenant, name: 'lookup_' + entry.id, description: directory.openapi.summary,
        authorizeList: listGrants.get(entry.authorize),
        ...(demo && { exampleRows: (who, query) => {
          const build = (ticketId: string, index: number) => ({
            tenantId: who.tenant, employeeId: who.user, ticketId, status: index % 2 ? '处理中' : '已完成',
            priority: index % 3 ? '普通' : '高', updatedAt: '2026-01-' + String(index % 28 + 1).padStart(2, '0'),
            customer: { name: '示例客户 ' + index },
          })
          if (entry.operationId === 'getTicket' && query.id) return build(query.id, 1)
          if (entry.operationId !== 'listTickets') invalid()
          const size = entry.pageSize ?? 20
          const start = (query.page - 1) * size
          return Array.from({ length: 45 }, (_, i) => build('T-' + (1001 + i), i + 1))
            .filter(row => !query.filter || row.status === query.filter).slice(start, start + size)
        } }),
      })
      const target = [...mapped.target, grantPins.get(entry.authorize) ?? 'host-managed']
      add(entry.kind, entry.id, entry.name, entry.revision, entry.apps,
        entry.outputs.map(row => row.alias), target, mapped.tool, mapped.summary)
      continue
    }
    const target = entry.kind === 'http' ? [entry.baseURL, entry.path]
      : entry.kind === 'expense' || entry.kind === 'order' ? [entry.baseURL]
      : entry.kind === 'postgres' ? [entry.schema, entry.view]
      : entry.kind === 'gitea' ? [entry.baseURL, entry.owner, entry.repo] : []
    add(entry.kind, entry.id, entry.name, entry.revision, entry.apps,
      'fields' in entry ? entry.fields : directory[entry.kind].output, target, lookup(tenant, entry))
  }
  for (const kind of Object.keys(directory) as Kind[]) {
    if (kind !== 'demo' && !catalog.some(row => row.kind === kind))
      catalog.push({ ...directory[kind], kind, output: [...directory[kind].output] })
  }
  return { catalog, plugins }
}
