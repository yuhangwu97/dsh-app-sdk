import { AppError } from '../contracts/errors.js'
import { manifest } from '../contracts/plugin.js'
import {
  dshPluginOptionsSchema,
  loadDshPlugin,
  resolveSource,
  type DshPluginOptions,
} from './plugin-source.js'
import { probeRuntime } from './probe.js'

export { loadDshPlugin, resolveSource, type DshPluginOptions }

const fields = manifest.element.shape

/** Starts a real sdk-minimal child with the trusted plugin. Sends no requests to a remote model. */
export async function inspectDshPlugin(source: string | URL, options: DshPluginOptions = {}) {
  const parsed = dshPluginOptionsSchema.safeParse(options)
  if (!parsed.success) throw new AppError('INVALID_INPUT')
  const { plugin, name, version } = await resolveSource(source, parsed.data)
  const { observed, messages } = await probeRuntime(
    {
      model: { apiKey: '' },
      plugins: [{ ...plugin, tools: [] }],
      tools: [],
      timeoutMs: 30_000,
      maxModelCalls: 1,
    },
    new AbortController().signal,
  )
  if (!fields.tools.safeParse(observed).success || new Set(observed).size !== observed.length)
    throw new AppError('UNEXPECTED_TOOL')
  if (!observed.length && !plugin.contextIncludes)
    throw new AppError(
      'PLUGIN_CAPABILITY_MISSING',
      'No tools observed. Check config or supply contextIncludes',
    )
  if (plugin.contextIncludes && !messages.includes(plugin.contextIncludes))
    throw new AppError('PLUGIN_CAPABILITY_MISSING', 'Missing context marker')
  return {
    profile: 'sdk-minimal' as const,
    id: plugin.id,
    package: name,
    version,
    tools: observed,
    contextChecked: !!plugin.contextIncludes,
  }
}
