import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { inspectOpenApi, openapi } from '../connectors/openapi.js'
import { generateUI } from './openapi-ui.js'
import { AppError } from '../contracts/errors.js'

type Catalog = ReturnType<typeof inspectOpenApi>
const usage = 'add openapi <spec.json> [--list | --select id:field,field ...] [--ui] [--output directory] [--json]'

function fail(message = usage): never {
  throw new AppError('INVALID_INPUT', message)
}

async function select(catalog: Catalog) {
  for (const op of catalog) {
    const detail = 'reason' in op ? op.reason : [
      op.id, '→', op.responsePath.join('.') || '(root)', '→', op.fields.join(','),
    ].join(' ')
    // Do not render untrusted paths or descriptions directly in a terminal.
    console.error(op.method, JSON.stringify(op.path).replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '?'), detail)
  }
  const terminal = createInterface({ input: process.stdin, output: process.stderr })
  try {
    process.stderr.write('Select GET fields (e.g. getOrder:id,status listPolicies:title): ')
    for await (const line of terminal) {
      if (!line.trim()) break
      return line.trim().split(/\s+/)
    }
    fail('No operations selected')
  } finally {
    terminal.close()
  }
}

function projection(catalog: Catalog, choices: string[]) {
  const include: string[] = []
  const fields: Record<string, string[]> = Object.create(null)
  const responsePath: Record<string, string[]> = Object.create(null)
  for (const choice of choices) {
    const [id, keys, ...extra] = choice.split(':')
    if (!id || !keys || extra.length) fail()
    const op = catalog.find(entry => entry.id === id)
    if (!op) fail('Unknown operation. Use --list to inspect operation IDs.')
    if ('reason' in op) fail(op.reason)
    const selected = keys.split(',')
    if (include.includes(id) || !selected.every(key => op.fields.includes(key)) ||
      new Set(selected).size !== selected.length)
      fail('Repeated operation or invalid field selection. Use --list to inspect columns.')
    include.push(id)
    fields[id] = selected
    if (op.responsePath.length) responsePath[id] = op.responsePath
  }
  return { include, fields, responsePath }
}

function source(file: string, digest: string, config: ReturnType<typeof projection>) {
  return `import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { openapi } from '@yuhangwu97/dsh-app-sdk/app'

// Review changes to paths, parameters, model-visible descriptions and fields before regenerating.
const file = fileURLToPath(new URL(${JSON.stringify(file)}, import.meta.url))
const selection = ${JSON.stringify(config, null, 2)}

/** @param {Pick<import('@yuhangwu97/dsh-app-sdk/app').OpenApiOptions, 'tenant' | 'baseURL' | 'headers'> &
 *   Partial<Pick<import('@yuhangwu97/dsh-app-sdk/app').OpenApiOptions, 'authorize'>>} host
 */
export async function createTools({ tenant, baseURL, authorize = () => false, headers }) {
  const bytes = await readFile(file)
  if (createHash('sha256').update(bytes).digest('hex') !== '${digest}')
    throw new Error('OpenAPI document changed. Review it and regenerate the integration.')
  return openapi({
    ...selection, spec: JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes)), tenant, baseURL, authorize, headers,
  })
}
`
}

function declarations(include: string[]) {
  return `import type { BusinessTool, OpenApiOptions, Principal } from '@yuhangwu97/dsh-app-sdk/app'

export type OperationId = ${include.map(id => JSON.stringify(id)).join(' | ')}
type Authorize = OpenApiOptions['authorize']
export type Host = Pick<OpenApiOptions, 'tenant' | 'baseURL' | 'headers'> & {
  authorize?: (who: Principal, id: OperationId, args: Parameters<Authorize>[2]) => ReturnType<Authorize>
}
export declare function createTools(host: Host): Promise<BusinessTool[]>
`
}

async function readSpec(file: string) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > 16 * 1024 * 1024) fail('Expected a local JSON file up to 16 MiB')
    return await handle.readFile()
  } finally {
    await handle.close()
  }
}

export async function addOpenApi([file, ...args]: string[], json: boolean) {
  if (!file || file.startsWith('-')) fail()
  let list = false
  let ui = false
  let output: string | undefined
  let choices: string[] = []
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]
    if (flag === '--ui' && !ui) {
      ui = true
      continue
    }
    if (flag === '--list' && !list) {
      list = true
      continue
    }
    const value = args[++i]
    if (!value?.trim() || value.startsWith('-')) fail()
    if (flag === '--select') choices.push(value)
    else if (flag === '--output' && !output) output = value
    else fail()
  }
  if (list && (ui || output || choices.length)) fail()
  const bytes = await readSpec(file)
  const spec = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes))
  const operations = inspectOpenApi(spec)
  if (!choices.length) {
    if (list || json || !process.stdin.isTTY || !operations.some(op => !('reason' in op))) {
      if (ui) fail('Supply --select with --ui when not prompting')
      if (output) fail('Supply --select with --output when not prompting')
      return { operations }
    }
    choices = await select(operations)
  }
  const config = projection(operations, choices)
  await openapi({ spec, tenant: 'preview', baseURL: 'https://example.invalid', authorize: () => false, ...config })

  const stem = basename(file).replace(/\.json$/i, '')
  if (!output && !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(stem)) fail('Supply --output directory')
  const dir = resolve(output ?? join('src', 'integrations', stem))
  const path = relative(dir, resolve(file))
  if (!path || isAbsolute(path)) fail('Keep the spec and generated directory on the same volume')
  const code = source(
    path.split(sep).map(encodeURIComponent).join('/'),
    createHash('sha256').update(bytes).digest('hex'),
    config,
  )
  const views = ui && generateUI(config.fields)
  await mkdir(dirname(dir), { recursive: true })
  await mkdir(dir)
  await writeFile(join(dir, 'tools.d.mts'), declarations(config.include), { flag: 'wx' })
  await writeFile(join(dir, 'tools.mjs'), code, { flag: 'wx' })
  if (views) {
    await writeFile(join(dir, 'ui.d.mts'), views.types, { flag: 'wx' })
    await writeFile(join(dir, 'ui.mjs'), views.code, { flag: 'wx' })
  }
  return {
    output: relative(process.cwd(), join(dir, 'tools.mjs')),
    ...(views && { ui: relative(process.cwd(), join(dir, 'ui.mjs')) }),
    ...config, defaultAccess: 'denied',
  }
}
