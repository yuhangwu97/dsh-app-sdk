import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, open, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { promisify, isDeepStrictEqual } from 'node:util'
import { AppError } from '../../contracts/errors.js'
import { manifest, validateEntries, type Entry } from '../../contracts/plugin.js'
import { resolvePlugins } from '../../runtime/plugin-loader.js'
import { catalogEntry } from './catalog.js'

const execute = promisify(execFile)
const conflict = () =>
  new AppError('PLUGIN_CONFLICT', 'Check plugins.json, dependency versions and concurrent edits')

export async function contents(path: string) {
  try {
    if (!(await lstat(path)).isFile()) throw conflict()
    return await readFile(path, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}
export function parseEntries(raw: string | null) {
  if (raw === null) return []
  const entries = manifest.parse(JSON.parse(raw))
  validateEntries(entries)
  return entries
}
export async function pluginList() {
  const file = resolve('plugins.json')
  const entries = parseEntries(await contents(file))
  return Promise.all(
    entries.map(async (entry) => {
      let resolved = false
      try {
        await resolvePlugins(file, [entry])
        resolved = true
      } catch {
        /* Display only the declared version. */
      }
      return {
        id: entry.id,
        package: entry.package,
        version: entry.version,
        tools: entry.tools,
        selector: entry.community ?? entry.package + '@' + entry.version,
        resolved,
      }
    }),
  )
}

async function change(items: Entry[], dryRun: boolean) {
  const file = resolve('plugins.json')
  const before = await contents(file)
  const entries = parseEntries(before)
  const raw = await contents(resolve('package.json'))
  if (!raw) throw new AppError('INVALID_INPUT', 'Run plugins install from an npm package directory')
  const pkg = JSON.parse(raw)
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) throw new AppError('INVALID_INPUT')
  const additions: Entry[] = []
  const toInstall: string[] = []
  const selected: Entry[] = []
  for (const item of items) {
    if (selected.some((e) => e.id === item.id)) continue
    selected.push(item)
    const current = entries.find((e) => e.id === item.id || e.package === item.package)
    if (current) {
      // Keep host-specific configuration and probe inputs on repeated installs.
      if (
        current.community !== undefined ||
        current.package !== item.package ||
        current.version !== item.version ||
        current.id !== item.id ||
        !isDeepStrictEqual([...current.tools].sort(), [...item.tools].sort()) ||
        current.contextIncludes !== item.contextIncludes
      )
        throw conflict()
    } else additions.push(item)
    const specs = [
      'dependencies',
      'devDependencies',
      'peerDependencies',
      'optionalDependencies',
    ].flatMap((field) =>
      Object.hasOwn(pkg[field] ?? {}, item.package) ? [pkg[field][item.package]] : [],
    )
    if (specs.some((v) => v !== item.version)) throw conflict()
    if (specs.length) {
      try {
        await resolvePlugins(file, [item])
        continue
      } catch {
        /* Let npm repair the missing entry. */
      }
    }
    toInstall.push(item.package + '@' + item.version)
  }

  const merged = [...entries, ...additions]
  validateEntries(merged)
  const result = {
    dryRun,
    manifest: 'plugins.json',
    packages: toInstall,
    added: additions.map((p) => p.id),
    plugins: selected.map(({ id, package: pkg, version }) => ({ id, package: pkg, version })),
  }
  if (dryRun) return result
  if (toInstall.length) {
    try {
      await execute(
        'npm',
        [
          'install',
          '--prefix',
          process.cwd(),
          '--workspaces=false',
          '--save-exact',
          '--ignore-scripts',
          '--no-audit',
          '--no-fund',
          '--prefer-offline',
          ...toInstall,
        ],
        { timeout: 180000, maxBuffer: 1024 * 1024, windowsHide: true },
      )
    } catch {
      throw new AppError(
        'INSTALL_FAILED',
        'npm install failed. Check the registry and project dependencies',
      )
    }
  }
  // No plugin or probe executes here. Only check installed package metadata and resolution.
  await resolvePlugins(file, selected)
  if (additions.length) {
    const temp = file + '.' + randomUUID() + '.tmp'
    try {
      await writeFile(temp, JSON.stringify(merged, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
      if ((await contents(file)) !== before) throw conflict()
      await rename(temp, file)
    } finally {
      await unlink(temp).catch(() => {})
    }
  }
  return result
}

export async function installPlugins(keys: string[], dryRun: boolean) {
  if (!keys.length) throw new AppError('INVALID_INPUT', 'Specify at least one catalog id')
  return install(keys.map(catalogEntry), dryRun)
}

/** The host supplies a reviewed SDK manifest, never a market index or npm spec. */
export async function installManifest(file: string, dryRun: boolean) {
  const raw = await contents(resolve(file))
  const entries = parseEntries(raw)
  const names = new Set<string>()
  for (const entry of entries) {
    if (entry.community)
      throw new AppError('INVALID_INPUT', 'Use community installation for a community pin')
    const pkg = entry.package
    if (
      !/^(@[a-z0-9][a-z0-9_-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(pkg) ||
      ['node_modules', 'favicon.ico', 'constructor', 'prototype'].includes(pkg) ||
      names.has(pkg) ||
      pkg.length > 214
    )
      throw new AppError('INVALID_INPUT', 'Expected distinct npm package names')
    names.add(pkg)
  }
  if (!entries.length) throw new AppError('INVALID_INPUT', 'Provide a reviewed SDK plugin manifest')
  return install(entries, dryRun)
}

async function install(items: Entry[], dryRun: boolean) {
  if (dryRun) return change(items, true)
  const lock = resolve('.dsh-app-install.lock')
  const handle = await open(lock, 'wx', 0o600).catch(() => {
    throw conflict()
  })
  try {
    return await change(items, false)
  } finally {
    await handle.close()
    await unlink(lock)
  }
}
