import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { searchPlugins } from './catalog.js'
import { AppError } from './core.js'
import { localJson } from './market.js'
import { communitySnapshot, type CommunityPluginMatch } from './community-search.js'
import { githubSnapshot, type GithubPluginMatch } from './github-search.js'
import { renderPage } from './market-page.js'
import { manifest } from './plugins.js'

// Project only the evidence shown in the browser. Strip configuration and unknown fields.
const label = z.string().regex(/^[a-zA-Z0-9._+-]{1,128}$/)
const count = z.int().nonnegative()
const pin = manifest.element.pick({ id: true, package: true, version: true })
const outcome = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    code: z.literal('PASS'),
    toolCount: count,
    verifiedTools: z.array(manifest.element.shape.id),
    contextChecks: count,
  }),
  z.object({ ok: z.literal(false), code: label.refine((v) => v !== 'PASS') }),
])
const row = z.intersection(
  z.object({ index: count }),
  z.union([
    z.intersection(pin.strip(), outcome),
    z.object({ ok: z.literal(false), code: z.literal('INVALID_MANIFEST') }),
  ]),
)
const reportSchema = z
  .object({
    schemaVersion: z.literal(1),
    sdk: label,
    node: label,
    platform: label,
    arch: label,
    client: label,
    runtime: label,
    profile: z.literal('sdk-minimal'),
    ok: z.boolean(),
    plugins: z.array(row).min(1),
    combined: outcome,
  })
  .refine(
    ({ plugins, ok, combined }) =>
      plugins.every((p, i) => p.index === i) && ok === (combined.ok && plugins.every((p) => p.ok)),
  )

export type Evidence = z.infer<typeof row>
export type Listing = {
  package: string
  version: string
  catalog?: ReturnType<typeof searchPlugins>[number]
  market?: CommunityPluginMatch | GithubPluginMatch
  check?: Evidence
}
export interface Directory {
  items: Listing[]
  indexed: number
  report?: z.infer<typeof reportSchema>
}

async function readReport(file: string) {
  try {
    const { data } = await localJson(file, 2 * 1024 * 1024)
    return reportSchema.parse(data)
  } catch {
    throw new AppError('INVALID_INPUT', 'Expected a local plugins report --json up to 2 MiB')
  }
}

async function markets(community: boolean, file?: string) {
  // Supplying --index keeps the original offline contract, even for a string
  // that looks like a remote URL. Only --community contacts online directories.
  if (file) return communitySnapshot(pathToFileURL(file))
  if (!community) return []
  const [packages, repositories] = await Promise.all([communitySnapshot(), githubSnapshot()])
  // GitHub plugin display names are not unique. Keep distinct repository paths.
  const unique = new Map(repositories.map((item) => [item.repository, item]))
  return [...packages, ...unique.values()]
}

async function directory(
  community: boolean,
  indexFile?: string,
  reportFile?: string,
): Promise<Directory> {
  const items: Listing[] = searchPlugins().map((catalog) => ({
    package: catalog.package,
    version: catalog.version,
    catalog,
  }))
  const catalog = new Map(items.map((item) => [item.catalog!.id, item]))
  const report = reportFile ? await readReport(reportFile) : undefined
  const index = await markets(community, indexFile)
  for (const market of index) {
    const entry =
      market.source !== 'github' && market.catalogId ? catalog.get(market.catalogId) : undefined
    if (entry && !entry.market) entry.market = market
    else items.push({ package: market.package, version: market.version, market })
  }
  // A market listing never inherits probe results by name. Only an exact SDK
  // pin and manifest ID can share one row, with the report's source explicit.
  for (const check of report?.plugins ?? []) {
    if (!('id' in check)) continue
    const entry = catalog.get(check.id)
    if (entry && !entry.check && entry.package === check.package && entry.version === check.version)
      entry.check = check
    else items.push({ package: check.package, version: check.version, check })
  }
  return { items, indexed: index.length, report }
}

export async function browsePlugins(args: string[]) {
  const [created, ...flags] = args
  const usage =
    'plugins browse <output.html> [--community | --index index.json] [--report compatibility.json]'
  const options = new Map<string, string>()
  if (!created || created.startsWith('-') || !/\.html$/i.test(created))
    throw new AppError('INVALID_INPUT', usage)
  let community = false
  for (let i = 0; i < flags.length; i++) {
    const key = flags[i]
    if (key === '--community' && !community) {
      community = true
      continue
    }
    const file = flags[++i]
    if (!['--index', '--report'].includes(key) || options.has(key) || !file || file.startsWith('-'))
      throw new AppError('INVALID_INPUT', usage)
    options.set(key, file)
  }
  if (community && options.has('--index')) throw new AppError('INVALID_INPUT', usage)
  const data = await directory(community, options.get('--index'), options.get('--report'))
  const digest = (value: string) => createHash('sha256').update(value).digest('base64')
  await writeFile(created, renderPage(data, digest), { flag: 'wx', mode: 0o600 })
  return {
    created,
    entries: data.items.length,
    indexed: data.indexed,
    reportEntries: data.report?.plugins.length ?? 0,
  }
}
