import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import { manifest, type Plugin } from '../contracts/plugin.js'
import type { BusinessTool } from '../contracts/tool.js'
import { loadApprovedPlugins, type ApprovedPluginOptions } from './plugin-loader.js'
import { dshPluginOptionsSchema, loadDshPlugin, type DshPluginOptions } from './plugin-source.js'
import { loadSkill, type Skill } from './skills.js'

type Source = string | URL
export interface ExtensionOptions {
  skills?: readonly Source[]
  plugins?: readonly (DshPluginOptions & {
    source: Source; trust: true; version: string; tools: readonly string[]
  })[]
  manifests?: readonly (ApprovedPluginOptions & { file: Source })[]
  /** Include mcpTool(), tool() and groups returned by openapi(). */
  tools?: readonly (BusinessTool | readonly BusinessTool[])[]
}
export interface AppExtensions {
  skills: Skill[]
  plugins: Plugin[]
  tools: BusinessTool[]
}

const location = z.union([z.string().trim().min(1), z.instanceof(URL).transform(url => new URL(url))])
const fields = manifest.element.shape
const business = z.custom<BusinessTool>(tool => !!tool && typeof tool === 'object' &&
  'invoke' in tool && typeof tool.invoke === 'function' &&
  'name' in tool && fields.id.safeParse(tool.name).success)
const options = z.strictObject({
  skills: z.array(location).max(8).default([]),
  plugins: z.array(dshPluginOptionsSchema.extend({
    source: location, trust: z.literal(true), version: fields.version, tools: fields.tools,
  })).default([]),
  manifests: z.array(z.strictObject({
    file: location, trust: z.literal(true), allow: z.record(z.string(), fields.tools),
  })).default([]),
  tools: z.array(z.union([business, z.array(business)])).default([]),
})

function distinct(names: string[], kind: string) {
  if (new Set(names).size !== names.length) throw new AppError('INVALID_INPUT', 'Duplicate ' + kind)
}

/** Resolve reviewed, already installed extensions at startup, without discovery or installation. */
export async function loadExtensions(input: ExtensionOptions): Promise<AppExtensions> {
  const parsed = options.safeParse(input)
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'Invalid extension configuration')
  const { skills, plugins, manifests, tools } = parsed.data
  const combined = tools.flat()
  const [loadedSkills, direct, groups] = await Promise.all([
    Promise.all(skills.map(loadSkill)),
    Promise.all(plugins.map(({ source, trust: _, ...spec }) =>
      loadDshPlugin(source, { ...spec, config: structuredClone(spec.config) }))),
    Promise.all(manifests.map(({ file, ...policy }) => loadApprovedPlugins(file, policy))),
  ])
  const loadedPlugins = [...direct, ...groups.flat()]
  distinct(loadedSkills.map(skill => skill.name), 'skill')
  distinct(['business-tools', 'app-llm-pi-ai', ...loadedPlugins.map(p => p.id)], 'plugin ID')
  distinct([...combined.map(t => t.name), ...loadedPlugins.flatMap(p => p.tools)], 'tool')
  return { skills: loadedSkills, plugins: loadedPlugins, tools: combined }
}
