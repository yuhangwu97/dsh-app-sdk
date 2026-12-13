import { createHash } from 'node:crypto'
import { readFile, realpath, lstat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { AppError } from './core.js'
import type { Entry } from './plugins.js'
import type { Plugin } from './runtime.js'

export function storePath(project: string, selector: string) {
  return join(project, '.dsh-plugins', createHash('sha256').update(selector).digest('hex'))
}

export async function resolveCommunityModule(store: string, row: Entry): Promise<Plugin> {
  try {
    const { assertBundlePlatform, evaluatePluginCompatibility, bundlePatchPaths } =
      await import('@deepseek-ai/dsh-app-boot')
    const { isCommunityPackage } = await import('./community-search.js')
    if (!isCommunityPackage(row.package)) throw Error()
    const base = join(store, 'node_modules', row.package)
    const root = await realpath(base)
    if (root !== join(await realpath(store), 'node_modules', row.package)) throw Error()
    const info = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    if (info.name !== row.package || info.version !== row.version) throw Error()
    if (evaluatePluginCompatibility(info))
      throw new AppError(
        'PLUGIN_CAPABILITY_MISSING',
        'Package is incompatible with this DSH runtime',
      )
    const { id, tools, contextIncludes, config } = row
    const fields = { id, tools, ...(contextIncludes && { contextIncludes }) }
    if (info.dsh?.bundle !== undefined) {
      assertBundlePlatform(info.dsh.bundle.platforms, process.platform)
      const patches = bundlePatchPaths(root, info.dsh.bundle)
      if (!patches.length) throw Error()
      for (const path of patches) {
        const rel = relative(root, await realpath(path))
        if (isAbsolute(rel) || /^\.\.(?:[/\\]|$)/.test(rel) || !(await lstat(path)).isFile())
          throw Error()
      }
      // Preserve the complete overlay and any internal services. Let DSH parse
      // it in its own worker. Never import the downloaded module in the host.
      if (!config)
        return {
          ...fields,
          entry: pathToFileURL(root).href,
          bundle: { package: info.name, version: info.version },
        }
    }
    const { resolveSource } = await import('./dsh-plugin.js')
    const { plugin } = await resolveSource(resolve(root), {
      id,
      config,
      version: row.version,
      contextIncludes,
    })
    return { ...plugin, tools }
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError(
      'PLUGIN_CAPABILITY_MISSING',
      'Check the installed package, platform and DSH bundle paths',
    )
  }
}
