#!/usr/bin/env node
import { copyFile, readFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { AppError, createAgent, z } from './index.js'
import type { Step } from './testing.js'

const require = createRequire(import.meta.url)
const flags = process.argv.slice(2)
const json = flags.includes('--json')
const args = flags.filter((f) => f !== '--json')
const usage = 'dsh-app doctor | init | plugins verify <manifest.json> [--json]'
const id = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/)
const manifest = z
  .array(
    z.strictObject({
      id,
      package: z.string().regex(/^(@[a-z0-9_-]+\/)?[a-z0-9_-][a-z0-9._-]*$/),
      version: z.string().regex(/^\d+\.\d+\.\d+([-+][\w.-]+)?$/),
      tools: z.array(id),
      config: z.record(z.string(), z.unknown()).optional(),
      contextIncludes: z.string().trim().min(1).optional(),
      probe: z
        .strictObject({
          tool: id,
          args: z.record(z.string(), z.unknown()),
          expectedText: z.string().min(1),
        })
        .optional(),
    }),
  )
  .min(1)

function versions() {
  const client = '@deepseek-ai/dsh-sdk-client/package.json'
  const runtime = createRequire(require.resolve(client))('@deepseek-ai/dsh/package.json')
  return {
    sdk: require('../package.json').version,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    client: require(client).version,
    runtime: runtime.version,
  }
}

async function verify(path: string) {
  const file = resolve(path)
  const fromProject = createRequire(file)
  const entries = manifest.parse(JSON.parse(await readFile(file, 'utf8')))
  const plugins = entries.map(({ package: pkg, version, probe, ...p }) => {
    if (probe && !p.tools.includes(probe.tool))
      throw new AppError('INVALID_INPUT', p.id + ' · undeclared probe')
    try {
      const installed = fromProject(pkg + '/package.json').version
      if (installed !== version)
        throw new AppError(
          'PLUGIN_CAPABILITY_MISSING',
          p.id + ' · expected ' + version + ', found ' + installed,
        )
      return { ...p, entry: pathToFileURL(fromProject.resolve(pkg)).href }
    } catch (error) {
      if (error instanceof AppError) throw error
      throw new AppError(
        'PLUGIN_CAPABILITY_MISSING',
        p.id + ' · check package entry and package.json exports',
      )
    }
  })
  const probes = entries.flatMap((p) => (p.probe ? [p.probe] : []))
  const verified = new Set<string>()
  const agent = createAgent({
    plugins,
    model: {
      script: (request, index): Step => {
        const previous = probes[index - 1]
        if (previous) {
          const hits = request.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []))
          const ok = hits.some(
            (r) =>
              r?.type === 'tool_result' &&
              r.tool_use_id === 'call_' + (index - 1) &&
              !r.is_error &&
              Array.isArray(r.content) &&
              r.content.some((c: { text?: string }) => c.text === previous.expectedText),
          )
          if (ok) verified.add(previous.tool)
        }
        const next = probes[index]
        return next ? { tool: next.tool, args: next.args } : 'checked'
      },
    },
  })
  const report = await agent.ready()
  if (probes.length) {
    await agent.run('Run the configured plugin checks.', { tenant: 'probe', user: 'probe' })
    for (const probe of probes)
      if (!verified.has(probe.tool)) throw new AppError('MISSING_RECEIPT', probe.tool)
  }
  return {
    ...report,
    checks: entries.map((p) => ({
      id: p.id,
      package: p.package,
      version: p.version,
      contextChecked: !!p.contextIncludes,
      verifiedTool: p.probe?.tool ?? null,
    })),
  }
}

async function main() {
  if (!args.length || args[0] === '--help') return { usage }
  if (args.length === 1 && args[0] === 'init') {
    await copyFile(
      new URL('../examples/course.mjs', import.meta.url),
      'dsh-example.mjs',
      constants.COPYFILE_EXCL,
    )
    return { created: 'dsh-example.mjs', next: 'node dsh-example.mjs' }
  }
  const environment = versions()
  if (environment.client !== environment.runtime)
    throw new AppError('RUNTIME_FAILED', 'DSH version mismatch')
  if (args.length === 1 && args[0] === 'doctor')
    return { ...environment, ...(await createAgent().ready()) }
  if (args.length === 3 && args[0] === 'plugins' && args[1] === 'verify')
    return { ...environment, ...(await verify(args[2])) }
  throw new AppError('INVALID_INPUT', usage)
}
try {
  console.log(JSON.stringify({ ok: true, ...(await main()) }, null, json ? 0 : 2))
} catch (error) {
  const code =
    error instanceof AppError
      ? error.code
      : error instanceof z.ZodError || error instanceof SyntaxError
        ? 'INVALID_MANIFEST'
        : ((error as NodeJS.ErrnoException).code ?? 'CHECK_FAILED')
  const message =
    error instanceof AppError
      ? error.message
      : code === 'EEXIST'
        ? 'dsh-example.mjs exists. No files changed.'
        : 'Check the command, manifest and installed packages.'
  console.error(JSON.stringify({ ok: false, code, message }))
  process.exitCode = 1
}
