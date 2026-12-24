#!/usr/bin/env node
/**
 * Check that the release docs state the DSH version and Node.js ranges actually
 * pinned by this checkout. Offline and deterministic: no network, no install.
 *
 * Expected values come from:
 * - dsh-runtime/package.json dependencies `@deepseek-ai/*` (one shared exact version)
 * - src/tooling/plugins/verify.ts `NODE_MINIMUM` and `DSH_NODE_MINIMUM`
 *
 * Checked documents: README.md, README.en.md, README.zh-CN.md, llms.txt.
 * Every document must mention the pinned DSH version, the pinned DSH Node range
 * and the Node 22+ host/core requirement. Other DSH version mentions or stale
 * Node floor mentions (for example the historical 0.12.0 + 0.2.2-rc.5 sentence)
 * are allowed only when the same line qualifies them as historical.
 *
 * Usage: node scripts/check-docs-versions.mjs [--root <directory>]
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REQUIRED_DOCS = ['README.md', 'README.en.md', 'README.zh-CN.md', 'llms.txt']
/** Older release versions whose DSH pins may be quoted as history. */
const HISTORICAL_RELEASE = /(?:0\.12\.0|0\.11\.0|0\.1\.0-dev\.11)/
const HISTORICAL_WORDS = /(?:\bhistorical\b|\bhistory\b|\bprevious(?:ly)?\b|\bearlier\b|\bold(?:er)?\b|历史|此前|之前|以前|早期|旧版|旧版本|曾)/i
const DSH_PRERELEASE = /\b\d+\.\d+\.\d+-(?:rc|alpha|beta|dev)\.\d+\b/g
const STABLE_DSH_CONTEXT = /(?:\bDSH(?:\s+[A-Za-z][A-Za-z-]*){0,4}\s*(?:(?:at|is|are|to|from|version)\s+)?[`'"]?|@deepseek-ai\/[a-z0-9-]+@)(\d+\.\d+\.\d+)(?!-(?:rc|alpha|beta|dev)\.\d+)(?!\.\d)\b/g
const STALE_NODE_FLOOR = /\b24\.9(?:\.\d+)?\b|(?:>=|≥)\s*24(?!\.22\.3\b)\b/g

export function readExpectedVersions(root) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  // DSH runtime dependencies live in the runtime package (older trees kept them
  // as optionalDependencies on the SDK); fall back for compatibility.
  let dshPins = {}
  const runtimePath = join(root, 'dsh-runtime/package.json')
  if (existsSync(runtimePath)) {
    const runtime = JSON.parse(readFileSync(runtimePath, 'utf8'))
    dshPins = runtime.dependencies ?? {}
  }
  if (Object.keys(dshPins).length === 0) dshPins = pkg.optionalDependencies ?? {}
  if (Object.keys(dshPins).length === 0) dshPins = pkg.devDependencies ?? {}
  const pins = Object.entries(dshPins).filter(([name]) => name.startsWith('@deepseek-ai/'))
  if (pins.length === 0) throw new Error('no @deepseek-ai/* DSH package pins found (expected in dsh-runtime/package.json dependencies)')
  const versions = new Set(pins.map(([, version]) => version))
  if (versions.size !== 1) {
    throw new Error('optional @deepseek-ai/* packages must share one version: ' +
      pins.map(([name, version]) => `${name}@${version}`).join(', '))
  }
  const dshVersion = [...versions][0]
  if (typeof dshVersion !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(dshVersion))
    throw new Error('invalid @deepseek-ai/* DSH version: ' + String(dshVersion))
  const verifyPath = join(root, 'src/tooling/plugins/verify.ts')
  const verify = readFileSync(verifyPath, 'utf8')
  const hostNodeMinimum = /export const NODE_MINIMUM = '([^']+)'/.exec(verify)?.[1]
  const dshNodeMinimum = /export const DSH_NODE_MINIMUM = '([^']+)'/.exec(verify)?.[1]
  if (!hostNodeMinimum || !dshNodeMinimum)
    throw new Error('could not read NODE_MINIMUM / DSH_NODE_MINIMUM from ' + verifyPath)
  return {
    packageName: pkg.name,
    version: pkg.version,
    dshVersion,
    dshPackages: pins.map(([name]) => name),
    hostNodeMinimum,
    dshNodeMinimum,
  }
}

const normalize = (value) => String(value).replace(/\\\|/g, '|').replace(/[`*]/g, '').replace(/\s+/g, ' ')
const normalizeRange = (value) => String(value).replace(/\s+/g, ' ').trim()
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function checkDocsVersions(root, docs = REQUIRED_DOCS) {
  const expected = readExpectedVersions(root)
  const errors = []
  const checked = []
  const pinned = new RegExp('(?<![0-9A-Za-z.-])' + escapeRegExp(expected.dshVersion) + '(?![0-9A-Za-z.-])')
  const range = normalizeRange(expected.dshNodeMinimum)
  const hostRange = normalizeRange(expected.hostNodeMinimum)
  for (const name of docs) {
    const path = join(root, name)
    if (!existsSync(path)) {
      errors.push(`${name}: missing required document`)
      continue
    }
    checked.push(name)
    const raw = readFileSync(path, 'utf8')
    const text = normalize(raw)
    if (!pinned.test(text)) {
      errors.push(`${name}: does not mention the pinned DSH version ${expected.dshVersion} ` +
        '(from package.json optionalDependencies @deepseek-ai/*)')
    }
    if (!text.includes(range)) {
      errors.push(`${name}: does not state the pinned DSH Node range ${expected.dshNodeMinimum} ` +
        '(from src/tooling/plugins/verify.ts DSH_NODE_MINIMUM)')
    }
    if (!/(?:>=\s*22\b|22\+)/.test(text)) {
      errors.push(`${name}: does not state the Node 22+ host/core requirement (${expected.hostNodeMinimum})`)
    }
    raw.split(/\r?\n/).forEach((line, index) => {
      const normalized = normalize(line)
      const historical = HISTORICAL_RELEASE.test(normalized) || HISTORICAL_WORDS.test(normalized)
      const mentioned = new Set()
      for (const match of line.matchAll(DSH_PRERELEASE)) mentioned.add(match[0])
      for (const match of line.matchAll(STABLE_DSH_CONTEXT)) mentioned.add(match[1])
      for (const token of mentioned) {
        if (token === expected.dshVersion || historical) continue
        errors.push(`${name}:${index + 1}: non-historical DSH version mention ${token} ` +
          `(pinned is ${expected.dshVersion}; qualify historical pins with 0.12.0 or a historical word)`)
      }
      for (const match of line.matchAll(STALE_NODE_FLOOR)) {
        if (historical) continue
        errors.push(`${name}:${index + 1}: non-historical stale Node range mention "${match[0]}" ` +
          `(expected DSH range ${expected.dshNodeMinimum}, host ${expected.hostNodeMinimum})`)
      }
    })
  }
  return { ok: errors.length === 0, errors, docs: checked, expected }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  let root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--root') {
      const value = args[++index]
      if (!value) {
        console.error('docs-version check failed: --root requires a directory')
        process.exit(2)
      }
      root = resolve(value)
    } else if (args[index] === '--help' || args[index] === '-h') {
      console.log('Usage: node scripts/check-docs-versions.mjs [--root <directory>]')
      process.exit(0)
    } else {
      console.error('docs-version check failed: unknown argument ' + args[index])
      process.exit(2)
    }
  }
  try {
    const result = checkDocsVersions(root)
    if (!result.ok) {
      for (const error of result.errors) console.error('docs-version check: ' + error)
      process.exit(1)
    }
    console.log(
      `docs-version check passed: ${result.expected.packageName}@${result.expected.version} pins DSH ` +
      `${result.expected.dshVersion}; DSH Node ${result.expected.dshNodeMinimum}; host Node ` +
      `${result.expected.hostNodeMinimum}; checked ${result.docs.join(', ')}`,
    )
  } catch (error) {
    console.error('docs-version check failed: ' + (error instanceof Error ? error.message : String(error)))
    process.exit(1)
  }
}
