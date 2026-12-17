import { AppError } from '../../contracts/errors.js'
import { manifest } from '../../contracts/plugin.js'
import { loadPlugins, readPluginManifest, resolvePlugins } from '../../runtime/plugin-loader.js'
import { searchPlugins } from './catalog.js'
import { dshWorksIndex } from './community-search.js'
import { searchPluginDirectory } from './directory.js'
import { callPluginTool, describePluginTools } from './call.js'
import { installCommunityPlugin } from './community-install.js'
import { localJson } from './market.js'

function parse(input: string[], switches: string[], values: string[]) {
  const flags = new Map<string, string>()
  const args: string[] = []
  const invalid = () => new AppError('INVALID_INPUT', 'Check plugin command options')
  for (let i = 0; i < input.length; i++) {
    const key = input[i]
    if (!key.startsWith('-')) {
      args.push(key)
      continue
    }
    if (flags.has(key)) throw invalid()
    if (switches.includes(key)) flags.set(key, '1')
    else if (values.includes(key) && input[i + 1] && !input[i + 1].startsWith('-'))
      flags.set(key, input[++i])
    else throw invalid()
  }
  return { args, flags }
}

export async function search(input: string[], json: boolean) {
  const { args, flags } = parse(
    input,
    ['--community', '--local', '--github', '--dshworks'],
    ['--limit', '--offset', '--index'],
  )
  const query = args.join(' ')
  const dshWorks = flags.has('--dshworks')
  if (dshWorks && ['--community', '--local', '--github', '--index'].some((key) => flags.has(key)))
    throw new AppError('INVALID_INPUT', 'Use --dshworks without other plugin sources')
  if (flags.has('--local') || (!query && !flags.size)) {
    if (flags.size > 1) throw new AppError('INVALID_INPUT')
    const plugins = searchPlugins(query)
    if (json) return { plugins }
    console.log(
      plugins.map((p) => [p.id, p.package + '@' + p.version, p.summary].join('  ')).join('\n') ||
        'No matching plugins',
    )
    return
  }
  const index = dshWorks ? dshWorksIndex : flags.get('--index')
  const github = flags.has('--github')
  const { defaultGithubIndex } = await import('./github-search.js')
  const results = await searchPluginDirectory(query, {
    ...(github ? { githubIndex: index ?? defaultGithubIndex } : { index }),
    limit: Number(flags.get('--limit') ?? 20),
    offset: Number(flags.get('--offset') ?? 0),
  })
  if (json) return results
  if (results.unavailable.length)
    console.error('Unavailable sources: ' + results.unavailable.join(', '))
  console.log(results.total + ' matches / ' + results.indexed + ' indexed')
  for (const item of results.matches) {
    const hint = item.selector ?? item.package + ' [browse only]'
    const stars = dshWorks && 'stars' in item && item.stars !== undefined ? '  ★ ' + item.stars : ''
    console.log(hint + stars + '  ' + item.title + '  ' + item.summary.slice(0, 135))
  }
  if (results.matches.some((m) => m.selector))
    console.log('Preview: dsh-app plugins install <selector> --dry-run' + (dshWorks ? ' --index ' + dshWorksIndex : ''))
}

export async function communityInstall(input: string[]) {
  const { args, flags } = parse(
    input,
    ['--trust', '--dry-run', '--community'],
    ['--options', '--index'],
  )
  if (args.length !== 1)
    throw new AppError('INVALID_INPUT', 'Specify one community plugin per install')
  let options = {}
  if (flags.has('--options')) {
    try {
      const { data } = await localJson(flags.get('--options')!, 64_000)
      options = manifest.element
        .pick({ id: true, config: true, contextIncludes: true })
        .partial()
        .strict()
        .parse(data)
    } catch {
      throw new AppError(
        'INVALID_INPUT',
        'Expected options JSON with id, config or contextIncludes',
      )
    }
  }
  return installCommunityPlugin(args[0], {
    ...options,
    index: flags.get('--index'),
    dryRun: flags.has('--dry-run'),
    trust: flags.has('--trust'),
  })
}

export async function useTools(command: string, input: string[]) {
  const { args, flags } = parse(input, [], ['--manifest', '--file', '--timeout'])
  const timeoutMs = Number(flags.get('--timeout') ?? 30000)
  const file = flags.get('--manifest') ?? 'plugins.json'
  if (command === 'tools' && !args.length && !flags.has('--file'))
    return { tools: await describePluginTools(await loadPlugins(file), { timeoutMs }) }
  if (
    command !== 'call' ||
    !args.length ||
    args.length > 2 ||
    (args.length === 2 && flags.has('--file'))
  )
    throw new AppError('INVALID_INPUT')
  let data
  try {
    data = flags.has('--file')
      ? (await localJson(flags.get('--file')!, 64000)).data
      : JSON.parse(args[1] ?? '{}')
  } catch {
    throw new AppError('INVALID_INPUT', 'Expected a JSON argument object or --file args.json')
  }
  const { path, entries } = await readPluginManifest(file)
  const selected = await resolvePlugins(path, entries, args[0])
  if (selected.length !== 1)
    throw new AppError('DENIED', 'Tool is not installed. Use plugins tools')
  return callPluginTool(selected, args[0], data as Record<string, unknown>, { timeoutMs })
}

export async function batch(input: string[]) {
  const { args, flags } = parse(input, ['--trust', '--call', '--dry-run'], ['--concurrency'])
  if (
    args.length !== 1 ||
    (flags.has('--dry-run') && (flags.has('--trust') || flags.has('--call'))) ||
    !/^[1-4]$/.test(flags.get('--concurrency') ?? '2')
  ) {
    throw new AppError('INVALID_INPUT', 'Expected one batch file and concurrency 1–4')
  }
  let data: unknown
  try {
    data = (await localJson(args[0], 4 * 1024 * 1024)).data
  } catch {
    throw new AppError('INVALID_INPUT', 'Expected a local JSON batch file up to 4 MiB')
  }
  if (!Array.isArray(data)) throw new AppError('INVALID_INPUT')
  const { checkPluginBatch } = await import('./batch.js')
  const result = await checkPluginBatch(data, {
    trust: flags.has('--trust'),
    call: flags.has('--call'),
    concurrency: Number(flags.get('--concurrency') ?? 2),
  })
  if (!result.ok) process.exitCode = 1
  return result
}
