import { parse } from 'yaml'
import { z } from 'zod'
import { loadDshPluginMarketIndex } from '@yuhangwu97/dsh-app-sdk/internal/runtime/dsh-adapter/index.js'
import { searchPlugins } from '@yuhangwu97/dsh-app-sdk/internal/tooling/plugins/catalog.js'
import { AppError } from '@yuhangwu97/dsh-app-sdk/internal/contracts/errors.js'
import { inspectConnectorApi, previewMappedRecord } from '@yuhangwu97/dsh-app-sdk/internal/connectors/index.js'
import { httpPlan, httpSteps } from '@yuhangwu97/dsh-app-sdk/internal/connectors/http-plan.js'
import { sensitiveMappingKey } from '@yuhangwu97/dsh-app-sdk/internal/connectors/openapi.js'
import { httpSandbox } from './connector-sandbox.js'

const text = z.string().min(1).max(1024 * 1024)
const subject = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const sample = {
  openapi: '3.0.3', info: { title: '售后服务', version: '1' },
  paths: {
    '/tenants/{tenantId}/staff/{employeeId}/tickets/{ticketId}': {
      get: {
        operationId: 'getTicket', summary: '查询本人工单',
        parameters: [
          ...['tenantId', 'employeeId', 'ticketId'].map(name => ({
            name, in: 'path', required: true, schema: { type: 'string' },
          })),
          { name: 'lang', in: 'query', required: false, schema: { type: 'string' } },
        ],
        responses: { '200': { description: '工单详情', content: { 'application/json': {
          schema: { type: 'object', properties: { data: { type: 'object', properties:
            Object.fromEntries(['tenantId', 'employeeId', 'ticketId', 'status', 'priority', 'updatedAt', 'internalNote']
              .map(name => [name, { type: 'string' }])) } } },
        } } } },
      },
      post: { operationId: 'updateTicket', summary: '更新工单', responses: { '200': { description: '已更新' } } },
    },
  },
}

const listSample = {
  openapi: sample.openapi, info: sample.info,
  paths: { '/tenants/{tenantId}/staff/{employeeId}/tickets': { get: {
    operationId: 'listTickets',
    parameters: [
      ...['tenantId', 'employeeId'].map(name => ({ name, in: 'path', required: true, schema: { type: 'string' } })),
      ...['page', 'size'].map(name => ({ name, in: 'query', required: true, schema: { type: 'integer' } })),
      { name: 'status', in: 'query', required: false, schema: { type: 'string' } },
    ],
    responses: { '200': { description: '我的工单', content: { 'application/json': { schema: {
      type: 'object', properties: { data: { type: 'object', properties: { records: {
        type: 'array', items: { type: 'object', properties: {
          ...Object.fromEntries(['tenantId', 'employeeId', 'ticketId', 'status', 'priority', 'updatedAt']
            .map(name => [name, { type: 'string' }])),
          customer: { type: 'object', properties: { name: { type: 'string' } } },
        } },
      } } } },
    } } } } },
  } } },
}

// A template is an unbound request layout. No service origin, access policy,
// application ID, credential source or business literal crosses this boundary.
const portable = z.strictObject({
  format: z.literal('dsh.http-template/1'),
  name: z.string().trim().min(1).max(60).regex(/^[^\p{C}]+$/u),
  revision: z.string().regex(/^[0-9a-f]{24}$/),
  plan: httpPlan,
})

function httpTemplate(input: unknown) {
  const { document } = z.object({ document: text }).parse(input)
  if (Buffer.byteLength(document) > 256 * 1024) throw new AppError('QUOTA_EXCEEDED')
  // Substitute only explicit empty slots during validation. '1' is valid
  // for every scalar type, including path IDs and numeric comparisons.
  const template = portable.parse(JSON.parse(document, (_, item) => {
    if (item && typeof item === 'object' && (item.from === 'constant' || Object.hasOwn(item, 'op'))) {
      if (item.value !== '') throw new AppError('INVALID_INPUT')
      item.value = '1'
    }
    return item
  }))
  if (template.plan.review) template.plan.review = { label: '业务结果审批' }
  const paths = [template.plan.receiptPath]
  for (const step of httpSteps(template.plan)) {
    paths.push(step.path, step.when?.otherwise)
    if (step.when) for (const rule of [step.when, ...step.when.extra ?? []]) rule.value = ''
    for (const param of step.params) if (param.from === 'constant') param.value = ''
  }
  if (/:\/\/|(?:^|\s)(?:basic|bearer)\s/i.test(template.name) ||
      paths.some(path => path?.split('/').some(segment => sensitiveMappingKey(segment))))
    throw new AppError('INVALID_INPUT')
  return { template }
}

/** Offline by construction. No external endpoint, credentials or URL import. */
export function designConnector(method: string, input: unknown) {
  try {
    if (method === 'httpSandbox') return httpSandbox(input)
    if (method === 'httpTemplate') return httpTemplate(input)
    if (method === 'dshMarket') {
      const { document } = z.object({ document: text.optional() }).parse(input)
      const catalog = searchPlugins()
      if (!document) return { plugins: catalog.map(p => ({ name: p.package, version: p.version,
        summary: p.summary || p.tools.join('、'), catalogId: p.id })) }
      // Reuse DSH format 1, never fetch a supplied URL or trust a bundle's self-asserted identity.
      const { parseMarketIndex } = loadDshPluginMarketIndex()
      const index = parseMarketIndex(JSON.parse(document), 'https://example.invalid/index.json')
      if (index.plugins.length > 2000) throw new AppError('QUOTA_EXCEEDED')
      const plugins = index.plugins.map(p => {
        const { version, source } = p.versions[0]
        const summary = typeof p.description === 'string' ? p.description : p.description?.zh ?? p.description?.en
        const entry = source.type === 'npm' && !source.registry &&
          catalog.find(item => item.package === p.name && item.version === version)
        return { name: p.name, version, summary: summary?.slice(0, 240), catalogId: entry ? entry.id : null }
      })
      return { plugins }
    }
    if (method === 'listSample') return { text: JSON.stringify(listSample) }
    if (method === 'sample') return { text: JSON.stringify(sample, null, 2) }
    if (method === 'openapi') {
      const raw = z.object({ text }).parse(input).text
      const spec: unknown = parse(raw, {
        maxAliasCount: 0, stringKeys: true, schema: 'core', merge: false,
        resolveKnownTags: false, prettyErrors: false, logLevel: 'silent', strict: true, uniqueKeys: true,
      })
      const operations = inspectConnectorApi(spec)
      if (operations.length > 500 || Buffer.byteLength(JSON.stringify(operations)) > 3 * 1024 * 1024)
        throw new AppError('QUOTA_EXCEEDED')
      return { operations }
    }
    if (method === 'preview') {
      const { tenant, user, id, mapping, response } = z.object({
        tenant: subject, user: subject, id: z.string().min(1).max(2000),
        mapping: z.record(z.string(), z.unknown()), response: text.max(256 * 1024),
      }).parse(input)
      return { result: previewMappedRecord(mapping, JSON.parse(response), { tenant, user, id }) }
    }
  } catch (error) {
    if (error instanceof AppError) throw error
  }
  throw new AppError('INVALID_INPUT')
}
