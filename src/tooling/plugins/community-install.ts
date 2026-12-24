import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rename,
  rm,
  rmdir,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { promisify, isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { AppError } from '../../contracts/errors.js'
import {
  isCommunityPackage,
  manifest,
  parseGithubSelector,
  validateEntries,
  type Entry,
} from '../../contracts/plugin.js'
import { resolveCommunityModule, storePath } from '../../runtime/community-module.js'
import { probeRuntime } from '../../runtime/probe.js'
import { resolvePlugins } from '../../runtime/plugin-loader.js'
import { contents, parseEntries } from './install.js'
import { searchCommunityPlugins } from './community-search.js'
import { pinGithubSource, stageGithubSource } from './github-source.js'
import {
  discardSnapshot,
  prepareSnapshot,
  readRegistry,
  recordInstalls,
  type PreparedSnapshot,
} from './registry.js'

const semver = createRequire(import.meta.url)('semver') as { valid(input: string): string | null }
const execute = promisify(execFile)
const fields = manifest.element.shape
const settings = z.strictObject({
  directory: z.string().trim().min(1).optional(),
  index: z.union([z.string().min(1), z.instanceof(URL)]).optional(),
  dryRun: z.boolean().optional(),
  trust: z.boolean().optional(),
  id: fields.id.optional(),
  config: fields.config,
  contextIncludes: fields.contextIncludes,
})
export type CommunityInstallOptions = z.input<typeof settings>

async function pin(input: string, index?: string | URL) {
  if (typeof input !== 'string' || !input || input.length > 1024 || input.trim() !== input)
    throw new AppError('INVALID_INPUT')
  if (input.startsWith('github:')) {
    if (index) throw new AppError('INVALID_INPUT', 'Use a GitHub selector without --index')
    const selector = await pinGithubSource(input)
    return { selector, github: true as const }
  }
  const at = input.lastIndexOf('@')
  const name = at > 0 ? input.slice(0, at) : input
  let version = at > 0 ? input.slice(at + 1) : undefined
  if (
    !isCommunityPackage(name) ||
    (version !== undefined &&
      (!fields.version.safeParse(version).success || !semver.valid(version)))
  )
    throw new AppError(
      'INVALID_INPUT',
      'Use an npm package name, exact package@version or GitHub selector',
    )
  if (!version || index) {
    const page = await searchCommunityPlugins(name, { index, version, exact: true, limit: 1 })
    const match = page.matches[0]
    if (!match?.selector || match.package !== name || (version && version !== match.version))
      throw new AppError('INVALID_INPUT', 'No matching compatible npm release in this index')
    version = match.version
  }
  return { selector: name + '@' + version, github: false as const, name, version }
}

async function exists(file: string) {
  try {
    await lstat(file)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

async function download(stage: string, spec: Awaited<ReturnType<typeof pin>>, replacing = false) {
  const { name, version } = spec.github
    ? await stageGithubSource(spec.selector, join(stage, 'source'))
    : spec
  if (
    !isCommunityPackage(name) ||
    !fields.version.safeParse(version).success ||
    !semver.valid(version)
  )
    throw new AppError('INVALID_INPUT', 'Expected a versioned npm package')
  // One private dependency tree per pin. The application's lockfile, npm scripts,
  // workspaces and unrelated community plugins never participate in this install.
  const source = join(stage, 'source')
  const github = spec.github
    ? JSON.parse(await readFile(join(source, 'package.json'), 'utf8'))
    : undefined
  // GitHub tarballs already contain the module. Resolve only its reviewed
  // registry requirements. No lifecycle, dev install or local npm link.
  const metadata = {
    name: 'dsh-app-extension',
    private: true,
    dependencies: github?.dependencies ?? (spec.github ? {} : { [name]: version }),
    optionalDependencies: github?.optionalDependencies,
  }

  await writeFile(join(stage, 'package.json'), JSON.stringify(metadata) + '\n', { flag: 'wx' })
  try {
    await execute(
      'npm',
      [
        'install',
        '--prefix',
        stage,
        '--workspaces=false',
        '--legacy-peer-deps',
        '--ignore-scripts',
        '--no-fund',
        '--no-audit',
        '--prefer-offline',
        '--omit=dev',
        '--fetch-retries=1',
      ],
      {
        cwd: stage,
        timeout: 180000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      },
    )
  } catch (error) {
    const detail = [
      (error as { stderr?: string }).stderr ?? '',
      (error as { stdout?: string }).stdout ?? '',
      error instanceof Error ? error.message : '',
    ].join('\n')
    // Replacing an installed package with a version the registry cannot resolve
    // stays a conflict with the existing pin instead of a generic install error.
    if (replacing && /ETARGET|E404|No matching version|404 Not Found/i.test(detail))
      throw conflict()
    throw new AppError(
      'INSTALL_FAILED',
      'Check package availability, npm registry and dependency versions',
    )
  }
  if (spec.github) {
    const target = join(stage, 'node_modules', name)
    await mkdir(dirname(target), { recursive: true })
    if (await exists(target)) throw conflict()
    await rename(source, target)
  }
  return { name, version }
}

const conflict = () =>
  new AppError(
    'PLUGIN_CONFLICT',
    'Check the pinned package, tools, active manifest and project install lock',
  )
function defaultId(name: string) {
  const slug = name.replace(/^@/, '').replace(/[^a-z0-9_-]/g, '-')
  return (slug.match(/^[a-z]/) ? slug : 'dsh-' + slug).slice(0, 64)
}

async function discover(store: string, row: Entry) {
  const plugin = await resolveCommunityModule(store, row)
  const { observed, messages } = await probeRuntime(
    {
      tools: [],
      plugins: [plugin],
      model: { apiKey: '' },
      maxModelCalls: 1,
      timeoutMs: 30_000,
    },
    new AbortController().signal,
  )
  if (!fields.tools.safeParse(observed).success || observed.length !== new Set(observed).size)
    throw new AppError('UNEXPECTED_TOOL')
  if (
    (!observed.length && !row.contextIncludes) ||
    (row.contextIncludes && !messages.includes(row.contextIncludes))
  )
    throw new AppError(
      'PLUGIN_CAPABILITY_MISSING',
      'No matching tools or context. Check configuration and sdk-minimal support',
    )
  return observed
}

/** Pin one reviewed community extension. Only trust:true starts third-party code. */
export async function installCommunityPlugin(input: string, options: CommunityInstallOptions = {}) {
  const parsed = settings.safeParse(options)
  if (!parsed.success) throw new AppError('INVALID_INPUT')
  const opts = parsed.data
  if (!opts.dryRun && !opts.trust)
    throw new AppError(
      'DENIED',
      'Review the source before running plugin code with --trust. Use --dry-run for a preview',
    )
  const spec = await pin(input, opts.index)
  const { selector } = spec
  const project = resolve(opts.directory ?? '.')
  const file = join(project, 'plugins.json')
  if (opts.dryRun) {
    // Preview still fails closed on a corrupt registry, but never writes.
    await readRegistry(project)
    return { dryRun: true as const, selector, manifest: 'plugins.json', executesPlugin: false }
  }
  const lock = join(project, '.dsh-app-install.lock')
  const handle = await open(lock, 'wx', 0o600).catch(() => {
    throw conflict()
  })
  const temp = file + '.' + randomUUID() + '.tmp'
  const folder = join(project, '.dsh-plugins')
  const destination = storePath(project, selector)
  const ignore = join(folder, '.gitignore')
  let stage: string | undefined,
    promoted = false,
    committed = false,
    createdFolder = false,
    createdIgnore = false
  let snapshot: PreparedSnapshot | undefined
  try {
    const registryState = await readRegistry(project)
    const before = await contents(file)
    const entries = parseEntries(before)
    const bySelector = entries.find((e) => e.community === selector)
    const replacing =
      !spec.github && entries.some((e) => e.community !== selector && e.package === spec.name)
    createdFolder = (await mkdir(folder, { recursive: true, mode: 0o700 })) !== undefined
    if (!(await lstat(folder)).isDirectory()) throw conflict()
    if (!(await exists(ignore))) {
      await writeFile(ignore, '*\n', { flag: 'wx' })
      createdIgnore = true
    }
    let name: string, version: string
    if (await exists(destination)) {
      if (!bySelector || !(await lstat(destination)).isDirectory()) throw conflict()
      name = bySelector.package
      version = bySelector.version
    } else {
      stage = await mkdtemp(join(folder, '.install-'))
      const result = await download(stage, spec, replacing)
      name = result.name
      version = result.version
    }
    const same =
      bySelector && bySelector.package === name && bySelector.version === version
        ? bySelector
        : undefined
    if (bySelector && !same) throw conflict()
    let id = opts.id ?? bySelector?.id ?? defaultId(name)
    let previous: Entry | undefined
    if (!same) {
      const byId = entries.find((e) => e.id === id)
      const byPackage = entries.find((e) => e.package === name && e !== bySelector)
      if (byId && byPackage && byId !== byPackage) throw conflict()
      previous = byId ?? byPackage
      if (previous) {
        if (entries.some((e) => e !== previous && (e.id === id || e.package === name)))
          throw conflict()
        // The previous pin must be a real local install so the snapshot
        // describes restorable contents; otherwise fail closed as a conflict.
        try {
          if (previous.community)
            await resolveCommunityModule(storePath(project, previous.community), previous)
          else await resolvePlugins(file, [previous])
        } catch {
          throw conflict()
        }
      }
      id = previous?.id ?? id
    }
    const inherited = same ?? previous
    const config = opts.config ?? inherited?.config
    const contextIncludes = opts.contextIncludes ?? inherited?.contextIncludes
    const row: Entry = {
      id,
      package: name,
      version,
      community: selector,
      tools: same ? same.tools : [],
      ...(config && { config }),
      ...(contextIncludes && { contextIncludes }),
      ...(inherited?.probe && { probe: inherited.probe }),
    }
    if (same && !isDeepStrictEqual(same, row)) throw conflict()
    const tools = await discover(stage ?? destination, row)
    if (same && !isDeepStrictEqual([...same.tools].sort(), tools))
      throw new AppError('UNEXPECTED_TOOL', 'Installed plugin inventory changed')
    row.tools = tools
    if (row.probe && !tools.includes(row.probe.tool)) delete row.probe
    const next = previous
      ? entries.map((e) => (e === previous ? row : e))
      : same
        ? entries
        : [...entries, row]
    validateEntries(manifest.parse(next))
    if ((await contents(file)) !== before) throw conflict()
    if (previous) {
      const record = registryState.registry.plugins.find(
        (entry) =>
          entry.id === previous.id &&
          entry.package === previous.package &&
          entry.version === previous.version,
      )
      snapshot = await prepareSnapshot(project, {
        row: previous,
        ...(record && { record }),
        kind: 'community',
      })
    }
    if (stage) {
      if (await exists(destination)) throw conflict()
      await rename(stage, destination)
      promoted = true
    }
    if (!same) {
      await writeFile(temp, JSON.stringify(next, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
      if ((await contents(file)) !== before) throw conflict()
      await rename(temp, file)
    }
    committed = true
    try {
      await recordInstalls(project, registryState, [
        {
          entry: row,
          kind: 'community',
          selector,
          ...(snapshot &&
            previous && {
              previous: { row: previous, record: snapshot.record, ref: snapshot.ref },
            }),
        },
      ])
    } catch (error) {
      if (snapshot) await discardSnapshot(project, snapshot.ref)
      throw error
    }
    return {
      dryRun: false as const,
      selector,
      manifest: 'plugins.json',
      added: !same && !previous,
      ...(previous && { updated: true }),
      id,
      package: name,
      version,
      tools,
      contextChecked: !!contextIncludes,
    }
  } finally {
    try {
      if (stage && !promoted) await rm(stage, { recursive: true, force: true })
      if (promoted && !committed) await rm(destination, { recursive: true, force: true })
      await rm(temp, { force: true })
      if (!committed && snapshot) await discardSnapshot(project, snapshot.ref)
      if (!committed && createdIgnore && (await contents(ignore)) === '*\n')
        await rm(ignore, { force: true })
      if (!committed && createdFolder) await rmdir(folder).catch(() => {})
    } finally {
      await handle.close()
      await rm(lock, { force: true })
    }
  }
}

/** Reinstall pinned community rows one at a time, never guessing updates or granting new tools. */
export async function restoreCommunityPlugins(
  options: Pick<CommunityInstallOptions, 'directory' | 'trust' | 'dryRun'> = {},
) {
  const parsed = settings
    .pick({ directory: true, trust: true, dryRun: true })
    .strict()
    .safeParse(options)
  if (!parsed.success) throw new AppError('INVALID_INPUT')
  const { directory = '.', dryRun, trust } = parsed.data
  if (!dryRun && !trust)
    throw new AppError('DENIED', 'Review plugins.json before restoring with --trust')
  const file = join(resolve(directory), 'plugins.json')
  const before = await contents(file)
  if (!before) throw new AppError('INVALID_INPUT', 'Expected a project plugins.json')
  const entries = parseEntries(before).filter((p) => p.community)
  for (const row of entries) {
    const pin = row.community!
    if (
      pin.startsWith('github:')
        ? !parseGithubSelector(pin).hash
        : pin !== row.package + '@' + row.version
    )
      throw new AppError('INVALID_INPUT', 'Expected an exact source for each community entry')
  }
  const plugins = []
  for (const row of entries) {
    if ((await contents(file)) !== before) throw conflict()
    plugins.push(await installCommunityPlugin(row.community!, { directory, trust, dryRun }))
  }
  return { plugins }
}
