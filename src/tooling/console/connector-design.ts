import { parse } from 'yaml'
import { z } from 'zod'
import { AppError } from '../../contracts/errors.js'
import { inspectConnectorApi, previewMappedRecord } from '../../connectors/index.js'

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

/** Offline by construction. No endpoint, credentials, URL import or tool execution. */
export function designConnector(method: string, input: unknown) {
  try {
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
