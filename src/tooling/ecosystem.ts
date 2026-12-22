import { lstat } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AppError } from '../contracts/errors.js'
import { loadSkill } from '../runtime/skills.js'
import { loadRawExtensionConfig, saveRawExtensionConfig } from './extensions-file.js'

const USAGE = 'add skill <path> [--config file]'
const MAX_SKILLS = 8
const allowedKeys = new Set(['version', 'skills', 'plugins', 'manifests', 'mcp'])
const invalid = (detail?: string) => new AppError('INVALID_INPUT', detail ?? USAGE)

function parseArgs(args: string[]) {
  if (!Array.isArray(args)) throw invalid()
  let config: string | undefined
  let location: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--json') continue
    if (arg === '--config' || arg.startsWith('--config=')) {
      const value = arg === '--config' ? args[++i] : arg.slice('--config='.length)
      if (config !== undefined || value === undefined || !value.trim() || value.startsWith('-'))
        throw invalid()
      config = value
      continue
    }
    if (typeof arg !== 'string' || !arg.trim() || arg.startsWith('-')) throw invalid()
    if (location !== undefined) throw invalid()
    location = arg
  }
  if (location === undefined) throw invalid()
  return { location, config: config ?? 'dsh.extensions.json' }
}

function posix(path: string) {
  return path.split(sep).join('/')
}

function displayPath(file: string) {
  const rel = relative(process.cwd(), file)
  if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return posix(rel)
  return file
}

function absoluteLocation(location: string): string {
  if (/^file:/i.test(location)) {
    try {
      const url = new URL(location)
      if (url.protocol !== 'file:' || url.host || url.search || url.hash) throw Error()
      return fileURLToPath(url)
    } catch {
      throw invalid('Expected a readable local skill directory or SKILL.md')
    }
  }
  return resolve(location)
}

/** Interpret one stored config entry relative to the config file directory. */
function configuredLocation(entry: string, configDir: string): string {
  if (/^file:/i.test(entry)) {
    try {
      const url = new URL(entry)
      if (url.protocol !== 'file:' || url.host || url.search || url.hash) throw Error()
      return fileURLToPath(url)
    } catch {
      throw invalid('Check configured skills')
    }
  }
  if (isAbsolute(entry) || /^[\w+.-]+:/.test(entry) || /^[\\/]{2}/.test(entry)) return entry
  return resolve(configDir, entry)
}

function storedLocation(location: string, configDir: string): string {
  const rel = relative(configDir, location)
  if (rel === '') return '.'
  if (!rel.startsWith('..') && !isAbsolute(rel)) return posix(rel)
  return location
}

function validateConfig(data: Record<string, unknown>) {
  for (const key of Object.keys(data))
    if (!allowedKeys.has(key)) throw invalid('Unknown key in dsh.extensions.json')
  if (data.version !== undefined && data.version !== 1)
    throw invalid('Unsupported dsh.extensions.json version')
  if (data.plugins !== undefined && !Array.isArray(data.plugins))
    throw invalid('Check dsh.extensions.json plugins')
  if (data.manifests !== undefined && !Array.isArray(data.manifests))
    throw invalid('Check dsh.extensions.json manifests')
  if (data.mcp !== undefined && !Array.isArray(data.mcp))
    throw invalid('Check dsh.extensions.json mcp')
  const skills = data.skills ?? []
  if (
    !Array.isArray(skills) ||
    skills.length > MAX_SKILLS ||
    skills.some((entry) => typeof entry !== 'string' || !entry.trim())
  )
    throw invalid('Check dsh.extensions.json skills')
  return skills as string[]
}

async function readConfig(file: string): Promise<Record<string, unknown> | undefined> {
  try {
    await lstat(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw invalid('Expected a readable dsh.extensions.json up to 1 MiB')
  }
  return loadRawExtensionConfig(file)
}

/**
 * `dsh-app add skill <path> [--config file]`: validate one reviewed local skill and
 * record it in the extension config. Existing keys and order are preserved.
 */
export async function addSkillCommand(args: string[]): Promise<object> {
  const { location, config } = parseArgs(args)
  const rawLocation = location.trim()
  const skill = await loadSkill(rawLocation).catch(() => {
    throw invalid('Expected a readable local skill directory or SKILL.md')
  })
  const target = absoluteLocation(rawLocation)
  const configFile = resolve(config)
  const configDir = dirname(configFile)

  const existing = (await readConfig(configFile)) ?? {}
  const skills = validateConfig(existing)
  if (skills.length >= MAX_SKILLS) throw invalid('At most eight active skills are allowed')
  const configured = skills.map((entry) => configuredLocation(entry.trim(), configDir))
  if (new Set(configured).size !== configured.length)
    throw invalid('Duplicate skill in dsh.extensions.json')
  if (configured.includes(target)) throw invalid('Skill is already configured')
  const names = await Promise.all(
    configured.map((entry) =>
      loadSkill(entry).then(
        (loaded) => loaded.name,
        () => {
          throw invalid('Check configured skills')
        },
      ),
    ),
  )
  if (new Set(names).size !== names.length)
    throw invalid('Duplicate skill name in dsh.extensions.json')
  if (names.includes(skill.name)) throw invalid('Skill name is already configured')

  const next = {
    version: 1,
    ...existing,
    skills: [...skills, storedLocation(target, configDir)],
  }
  await saveRawExtensionConfig(configFile, next)

  const shown = displayPath(configFile)
  const hint = posix(shown.startsWith('.') || isAbsolute(shown) ? shown : './' + shown)
  return {
    skill: { name: skill.name, description: skill.description },
    config: shown,
    added: true,
    next: "createAgent({ extensions: '" + hint.replace(/'/g, "\\'") + "' })",
  }
}
