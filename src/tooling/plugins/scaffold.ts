import { createRequire } from 'node:module'
import { mkdir, writeFile, unlink, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { AppError } from '../../contracts/errors.js'
import { DSH_TOOLS_PACKAGE, dshNotConfigured } from '../../runtime/dsh-adapter/index.js'
import { searchPlugins } from './catalog.js'

const json = (input: unknown) => JSON.stringify(input, null, 2) + '\n'
/** A local single-entry plugin. Node package self-reference lets its own probe resolve it. */
export async function scaffoldPlugin(id: string) {
  if (
    !/^[a-z][a-z0-9-]{0,39}$/.test(id) ||
    ['app-llm-pi-ai', 'business-tools'].includes(id) ||
    searchPlugins().some((p) => p.id === id)
  )
    throw new AppError('INVALID_INPUT', 'Choose a new lowercase plugin ID')
  const name = 'dsh-plugin-' + id
  const version = '0.1.0'
  const tool = id.replaceAll('-', '_') + '_reference'
  const { optionalDependencies, dependencies } = createRequire(import.meta.url)(
    '../../../package.json',
  ) as { optionalDependencies?: Record<string, string>; dependencies?: Record<string, string> }
  const toolsVersion =
    optionalDependencies?.[DSH_TOOLS_PACKAGE] ??
    dependencies?.[DSH_TOOLS_PACKAGE]
  if (!toolsVersion) throw dshNotConfigured()
  const entry = [
    "import { defineTool } from '" + DSH_TOOLS_PACKAGE + "'",
    "export const name = '" + id + "'",
    "export const inject = ['tools']",
    '',
    'export function apply(ctx) {',
    '  ctx.effect(() => ctx.tools.register(defineTool({',
    "    name: '" + tool + "',",
    "    description: 'Format a positive ticket number as a support reference.',",
    "    parameters: { number: { type: 'integer', required: true } },",
    '    output: {',
    "      schema: { type: 'string' },",
    "      render: (_, value) => [{ type: 'text', text: value }],",
    '    },',
    '    async execute({ number }) {',
    "      if (!Number.isSafeInteger(number) || number < 1) throw Error('Invalid ticket number')",
    "      return 'T-' + String(number).padStart(6, '0')",
    '    },',
    '  })))',
    '}',
    '',
  ].join('\n')
  const files = {
    'package.json': json({
      name,
      version,
      private: true,
      type: 'module',
      exports: { '.': './index.js', './package.json': './package.json' },
      dependencies: { [DSH_TOOLS_PACKAGE]: toolsVersion },
    }),
    'index.js': entry,
    'plugins.json': json([
      {
        id,
        package: name,
        version,
        tools: [tool],
        probe: { tool, args: { number: 42 }, expectedText: 'T-000042' },
      },
    ]),
  }
  try {
    await mkdir(name)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw new AppError('PLUGIN_CONFLICT', 'Plugin directory already exists')
    throw error
  }
  const created: string[] = []
  try {
    for (const [file, content] of Object.entries(files)) {
      const target = join(name, file)
      await writeFile(target, content, { flag: 'wx' })
      created.push(target)
    }
  } catch (error) {
    await Promise.allSettled(created.map((file) => unlink(file)))
    await rmdir(name).catch(() => {})
    throw error
  }
  return { directory: name, tool, next: 'dsh-app plugins verify ' + name + '/plugins.json' }
}
