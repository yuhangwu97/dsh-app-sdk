import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMap, isScalar, parseDocument } from 'yaml'
import { AppError } from '../contracts/errors.js'

/** Host-side discovery result. Never send the local path to a model. */
export type SkillInfo = Readonly<{ name: string; description: string; path: string }>
export type Skill = Readonly<{
  name: string
  description: string
  instructions: string
  license?: string
  compatibility?: string
  metadata?: Readonly<Record<string, string>>
  /** Descriptive only. The host retains all tool authorization decisions. */
  'allowed-tools'?: string
}>

const loaded = new WeakSet<Skill>()
const maxHeader = 8 * 1024
const maxFile = 32 * 1024
const fields = new Set(['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools'])
const invalid = () => new AppError('INVALID_INPUT', 'Check SKILL.md frontmatter and instructions')
const inaccessible = () => new AppError('INVALID_INPUT', 'Expected a local, regular SKILL.md up to 32 KiB')

/** Only an immutable skill loaded by this instance of the SDK can be activated. */
export function isSkill(value: unknown): value is Skill {
  return typeof value === 'object' && value !== null && loaded.has(value as Skill)
}

/**
 * Register a host-defined frozen skill (for example from defineSkill in the
 * runtime subpath) so createAgent() can activate it. Loaded SKILL.md skills are
 * already registered by loadSkill(); this is for reviewed, code-defined skills.
 */
export function markSkill(skill: Skill): Skill {
  if (
    typeof skill !== 'object' || skill === null || !Object.isFrozen(skill) ||
    typeof skill.name !== 'string' || typeof skill.description !== 'string' || typeof skill.instructions !== 'string'
  ) throw new AppError('INVALID_INPUT', 'Expected a frozen skill')
  loaded.add(skill)
  return skill
}

function resolveLocal(location: string | URL) {
  if (typeof location === 'string') {
    if (!location.trim() || /(?:^|[\\/])(?:\.|%2e){2}(?=[\\/]|$)/i.test(location)) throw inaccessible()
    if (/^file:/i.test(location)) location = new URL(location)
    else if (!isAbsolute(location) && /^[\w+.-]+:/.test(location)) throw inaccessible()
  }
  if (location instanceof URL) {
    if (location.protocol !== 'file:' || location.host || location.search || location.hash) throw inaccessible()
    location = fileURLToPath(location)
  }
  if (typeof location !== 'string' || /^[\\/]{2}/.test(location)) throw inaccessible()
  return resolve(location)
}

async function localPath(location: string | URL) {
  const resolved = resolveLocal(location)
  const file = basename(resolved) === 'SKILL.md' ? resolved : join(resolved, 'SKILL.md')
  // macOS commonly exposes the system temporary directory through /var.
  // Canonicalize that trusted prefix only. Reject symlinks further down.
  const temp = resolve(tmpdir())
  const expected = file.startsWith(temp + sep) ? join(await realpath(temp), relative(temp, file)) : file
  if ((await realpath(expected)) !== expected) throw inaccessible()
  return expected
}

async function read(location: string | URL, metadataOnly: boolean) {
  try {
    const path = await localPath(location)
    const entry = await lstat(path)
    if (!entry.isFile() || entry.nlink !== 1 || entry.size > maxFile) throw inaccessible()
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await file.stat()
      if (
        !info.isFile() || info.nlink !== 1 || info.size > maxFile ||
        info.dev !== entry.dev || info.ino !== entry.ino || (await realpath(path)) !== path
      ) throw inaccessible()
      const bytes = Buffer.alloc(metadataOnly ? maxHeader : maxFile + 1)
      let n = 0
      while (n < bytes.length) {
        const { bytesRead } = await file.read(bytes, n, bytes.length - n)
        if (!bytesRead) break
        n += bytesRead
      }
      if (n > maxFile) throw inaccessible()
      return { path, bytes: bytes.subarray(0, n) }
    } finally {
      await file.close()
    }
  } catch {
    throw inaccessible()
  }
}

// Inspect the YAML tree without materializing tags, aliases, merges or arbitrary objects.
function scalar(node: unknown): string {
  if (!isScalar(node) || node.anchor || node.tag || typeof node.value !== 'string' ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Surrogate}]/u.test(node.value)) throw invalid()
  return node.value
}

function mapping(node: unknown) {
  if (!isMap(node) || node.anchor || node.tag) throw invalid()
  const entries = new Map<string, unknown>()
  for (const pair of node.items) {
    const key = scalar(pair.key)
    if (!key.trim() || entries.has(key) || ['__proto__', 'prototype', 'constructor', '<<'].includes(key))
      throw invalid()
    entries.set(key, pair.value)
  }
  return entries
}

function validName(name: string) {
  return Array.from(name).length <= 64 && name === name.toLowerCase() &&
    /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u.test(name)
}

function parse(path: string, bytes: Buffer, metadataOnly: boolean) {
  try {
    // Latin-1 preserves byte offsets, including when a UTF-8 character spans
    // the end of the discovery buffer. Decode only the selected UTF-8 regions.
    const header = /^(?:\xef\xbb\xbf)?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n/.exec(
      bytes.subarray(0, maxHeader).toString('latin1'),
    )
    if (!header) throw invalid()
    const utf8 = new TextDecoder('utf-8', { fatal: true })
    const document = parseDocument(utf8.decode(Buffer.from(header[1], 'latin1')), {
      schema: 'core', resolveKnownTags: false, merge: false, uniqueKeys: true,
      strict: true, prettyErrors: false, logLevel: 'silent',
    })
    if (document.errors.length || document.warnings.length) throw invalid()
    const data = mapping(document.contents)
    for (const key of data.keys()) if (!fields.has(key)) throw invalid()
    const name = scalar(data.get('name')).normalize('NFKC')
    const description = scalar(data.get('description'))
    if (
      !validName(name) ||
      name !== basename(dirname(path)).normalize('NFKC') ||
      !description.trim() || Array.from(description).length > 1024
    ) throw invalid()
    const extra: Partial<Record<'license' | 'compatibility' | 'allowed-tools', string>> = {}
    for (const field of ['license', 'compatibility', 'allowed-tools'] as const) {
      if (!data.has(field)) continue
      const value = scalar(data.get(field))
      if (!value.trim() || (field === 'compatibility' && Array.from(value).length > 500)) throw invalid()
      extra[field] = value
    }
    const metadata = data.has('metadata')
      ? Object.freeze(Object.fromEntries(Array.from(mapping(data.get('metadata')), ([key, value]) => [key, scalar(value)])))
      : undefined
    const instructions = metadataOnly ? '' : utf8.decode(bytes.subarray(header[0].length))
    if (!metadataOnly && (!instructions.trim() || instructions.includes('\0'))) throw invalid()
    return { name, description, ...extra, ...(metadata && { metadata }), instructions }
  } catch {
    // YAML diagnostics can contain full source lines and local file paths.
    throw invalid()
  }
}

/** Inspect only the headers of explicitly selected local files, in host order. */
export async function listSkills(paths: readonly (string | URL)[]): Promise<readonly SkillInfo[]> {
  if (!Array.isArray(paths) || paths.length > 100)
    throw new AppError('INVALID_INPUT', 'Expected at most 100 skill locations')
  const result: SkillInfo[] = []
  const names = new Set<string>()
  for (const location of [...paths]) {
    const { path, bytes } = await read(location, true)
    const { name, description } = parse(path, bytes, true)
    if (names.has(name)) throw new AppError('INVALID_INPUT', 'Duplicate skill name')
    names.add(name)
    result.push(Object.freeze({ name, description, path }))
  }
  return Object.freeze(result)
}

/** Read a reviewed skill directory or its SKILL.md. Never follow resource links. */
export async function loadSkill(location: string | URL): Promise<Skill> {
  const { path, bytes } = await read(location, false)
  const skill = Object.freeze(parse(path, bytes, false))
  loaded.add(skill)
  return skill
}

/** Load only the named direct children of a reviewed local root, in host order. */
export async function loadSkillSet(root: string | URL, names: readonly string[]): Promise<readonly Skill[]> {
  const count = Array.isArray(names) ? names.length : 0
  if (count < 1 || count > 8)
    throw new AppError('INVALID_INPUT', 'Expected one to eight skill names')
  const selected = new Set<string>()
  for (let i = 0; i < count; i++) {
    const name = names[i]
    if (
      typeof name !== 'string' || name.length > 128 ||
      name !== name.normalize('NFKC') || !validName(name) || selected.has(name)
    )
      throw new AppError('INVALID_INPUT', 'Expected distinct canonical skill names')
    selected.add(name)
  }

  // Validate before joining so normalization cannot hide traversal or a remote URL.
  let directory: string
  try {
    // URL parsing can strip controls and trailing spaces before resolving "..".
    if (typeof root === 'string' && /^file:/i.test(root) && /[\u0000-\u001f?#]| $/.test(root))
      throw inaccessible()
    directory = resolveLocal(root)
  } catch {
    throw inaccessible()
  }
  const skills: Skill[] = []
  for (const name of selected) {
    const skill = await loadSkill(join(directory, name, 'SKILL.md'))
    if (skill.name !== name) throw invalid()
    skills.push(skill)
  }
  return Object.freeze(skills)
}
