import { constants } from 'node:fs'
import { open, writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { inspectOpenApi, openapi } from '../connectors/openapi.js'
import { businessCatalog } from '../connectors/business-catalog.js'
import type { BusinessOperation } from '../connectors/business.js'
import { defineConnector, type ConnectorMapping, type ConnectorMappings } from '../connectors/define-connector.js'

function fail(detail = 'add business <spec.json> --select name=operationId[:receiptId] ... [--mapping aliases.json] --output operations.json'): never {
  throw new AppError('INVALID_INPUT', detail)
}

async function local(file: string): Promise<object> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > 16 * 1024 * 1024) fail('Expected a local JSON file up to 16 MiB')
    const data = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(await handle.readFile()))
    if (!data || typeof data !== 'object' || Array.isArray(data)) fail()
    return data
  } finally {
    await handle.close()
  }
}

const sandbox = { baseURL: 'https://example.invalid', authorize: () => false }
const writePolicy = { authorize: () => false, reviewer: () => false, message: 'preview', readReceipt: () => null }

/** Offline generation. Only explicit operation IDs are considered. Never copy credentials or servers. */
export async function addBusinessOpenApi([file, ...args]: string[]) {
  if (!file || file.startsWith('-')) fail()
  let output: string | undefined
  let mapping: string | undefined
  const choices: string[] = []
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]
    if (!args[i + 1]?.trim() || args[i + 1].startsWith('-')) fail()
    if (flag === '--select') {
      while (args[i + 1] && !args[i + 1].startsWith('-')) choices.push(args[++i])
    } else if (flag === '--output' && !output) output = args[++i]
    else if (flag === '--mapping' && !mapping) mapping = args[++i]
    else fail()
  }
  if (!choices.length || choices.length > Object.keys(businessCatalog).length || !output?.endsWith('.json')) fail()
  const spec = await local(file)
  const aliases = mapping ? await local(mapping) : {}
  const operations: ConnectorMappings = {}
  const catalog = inspectOpenApi(spec)
  const ids = new Set<string>()

  for (const choice of choices) {
    const match = /^([A-Za-z]\w*)=([A-Za-z]\w*)(?::([A-Za-z]\w*))?$/.exec(choice)
    if (!match) fail()
    const [, key, id, receiptId] = match
    if (!Object.hasOwn(businessCatalog, key) || Object.hasOwn(operations, key) || ids.has(id)) fail()
    ids.add(id)
    const name = key as BusinessOperation
    const business = businessCatalog[name]
    const write = 'message' in business
    const route = catalog.find(op => op.id === id)
    if (!route || route.method !== (write ? 'POST' : 'GET') || write !== Boolean(receiptId))
      fail('Choose a GET for queries or an explicit POST:receiptGet pair for writes')
    const overrides = Object.hasOwn(aliases, name) ? Reflect.get(aliases, name) : {}
    if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides) ||
        'path' in overrides || 'receiptPath' in overrides) fail()
    const operation: ConnectorMapping = { path: route.path, ...overrides }
    const fields = Object.keys(business.output.shape).map(k => operation.fields?.[k] ?? k)
    if (!write && 'fields' in route && operation.responsePath === undefined) {
      if (!fields.every(k => route.fields.includes(k))) fail('Map missing response columns with --mapping')
      if (route.responsePath.length) operation.responsePath = route.responsePath.join('.')
    }
    // Reuse the original compiler to reject duplicate IDs, unsupported request bodies and HTTP methods.
    const [tool, receipt] = await openapi({
      ...sandbox, spec, tenant: 'preview',
      include: receiptId ? [id, receiptId] : [id],
      fields: { [id]: fields, ...(receiptId && { [receiptId]: ['status'] }) },
      writes: write ? { [id]: writePolicy } : undefined,
    })
    const expected = z.toJSONSchema(business.input, { io: 'input' }).properties ?? {}
    const inputs = Object.entries(expected)
    if (inputs.length !== Object.keys(tool.parameters).length || inputs.some(([k, schema]) => {
      const wire = operation.params?.[k] ?? k
      if (!Object.hasOwn(tool.parameters, wire) || typeof schema !== 'object') return true
      const type = (tool.parameters[wire] as { type: string }).type
      return type !== schema.type && !(schema.type === 'integer' && type === 'number')
    })) fail('Map all request parameters and check their scalar types')
    if (receiptId) {
      const receiptPath = catalog.find(op => op.id === receiptId)?.path
      const [param] = Object.keys(receipt.parameters)
      if (!receiptPath || Object.keys(receipt.parameters).length !== 1 ||
          (receipt.parameters[param] as { type: string }).type !== 'string' ||
          !receiptPath.includes('{' + param + '}')) fail('Expected a receipt GET with one string path parameter')
      operation.receiptPath = receiptPath.replace('{' + param + '}', '{idempotencyKey}')
    }
    operations[name] = operation
  }
  if (Object.keys(aliases).some(key => !Object.hasOwn(operations, key))) fail('Remove mappings for unselected operations')
  defineConnector({ ...sandbox, operations, token: () => '', reviewer: () => false })
  await writeFile(output, JSON.stringify(operations, null, 2) + '\n', { flag: 'wx' })
  return { output, operations: Object.keys(operations), defaultAccess: 'denied' }
}
