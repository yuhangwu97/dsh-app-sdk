import { isBuiltin } from 'node:module'
import { z } from 'zod'
import { AppError } from './errors.js'

export interface Plugin {
  id: string
  /** Use import.meta.resolve() in the consuming application. Single-entry plugins only. */
  entry: string
  /** Native DSH bundle mounted in this worker's temporary SDK profile. */
  bundle?: { package: string; version: string }
  tools: readonly string[]
  contextIncludes?: string
  config?: Record<string, unknown>
}

const id = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/)
export const manifest = z
  .array(
    z.strictObject({
      id,
      package: z.string().regex(/^(@[a-z0-9._~-]+\/)?[a-z0-9_-][a-z0-9._~-]*$/),
      version: z.string().regex(/^\d+\.\d+\.\d+(-[\w.-]+)?(\+[\w.-]+)?$/),
      community: z.string().min(1).max(1024).optional(),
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

export type Entry = z.infer<typeof manifest>[number]

export function validateEntries(entries: Entry[]) {
  const ids = new Set(['business-tools', 'app-llm-pi-ai'])
  const tools = new Set<string>()
  for (const { package: pkg, probe, ...p } of entries) {
    if (ids.has(p.id) || (!p.tools.length && !p.contextIncludes))
      throw new AppError('INVALID_INPUT', p.id + ' · duplicate ID or missing capability')
    ids.add(p.id)
    for (const name of p.tools) {
      if (tools.has(name)) throw new AppError('INVALID_INPUT', 'Duplicate tool name')
      tools.add(name)
    }
    if (probe && !p.tools.includes(probe.tool))
      throw new AppError('INVALID_INPUT', p.id + ' · undeclared probe')
    if (isBuiltin(pkg)) throw new AppError('INVALID_INPUT', p.id + ' · expected a plugin package')
  }
}

/** Match the upstream format-1 package grammar, excluding builtin and reserved names. */
export function isCommunityPackage(name: string): boolean {
  return (
    typeof name === 'string' &&
    name.length <= 214 &&
    /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/.test(name) &&
    !isBuiltin(name) &&
    !['node_modules', 'favicon.ico', 'constructor', 'prototype'].includes(name)
  )
}

const shaPattern = /^[0-9a-f]{40}$/i
const ignored = new Set([
  '.git',
  '.npmrc',
  'node_modules',
  'package-lock.json',
  'npm-shrinkwrap.json',
])

function safePart(part: string) {
  return (
    part.length > 0 &&
    part.length <= 255 &&
    !/[. ]$/.test(part) &&
    !/[\\:*?"<>|\p{Cc}\p{Cf}\uFFFD]/u.test(part) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
  )
}

export function parseGithubSelector(input: string) {
  const bad = () =>
    new AppError('INVALID_INPUT', 'Use github:owner/repo[/subdirectory][#40-hex-commit]')
  if (typeof input !== 'string' || input.length > 1024 || !input.startsWith('github:')) throw bad()
  const [path, hash, ...extra] = input.slice(7).split('#')
  const [owner, repo, ...dirs] = path.split('/')
  if (
    path.length + 48 > 1024 ||
    !owner ||
    !repo ||
    extra.length ||
    (hash !== undefined && !shaPattern.test(hash)) ||
    !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(owner) ||
    !/^[\w.-]{1,100}$/.test(repo) ||
    !safePart(repo) ||
    /\.git$/i.test(repo) ||
    dirs.some(
      (p) =>
        !safePart(p) || !/^(?:[@\w.+-]|\p{L}|\p{N})+$/u.test(p) || ignored.has(p.toLowerCase()),
    )
  )
    throw bad()
  return { path, owner, repo, dirs, hash: hash?.toLowerCase() }
}
