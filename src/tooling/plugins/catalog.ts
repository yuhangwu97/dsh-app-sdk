import { createRequire } from 'node:module'
import { readFile, access } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AppError } from '../../contracts/errors.js'
import { manifest, type Entry } from '../../contracts/plugin.js'
import { SDK_MINIMAL_BUNDLE } from '../../runtime/dsh-adapter/index.js'
import { resolvePlugins } from '../../runtime/plugin-loader.js'

const descriptions: Record<string, string> = {
  decimal: 'Exact decimals, batch and matrix calculations · 精确小数、批量计算和矩阵',
  noatmark: 'Text cleanup and CSV sanitizing · 文本清理与表格格式',
  calculator: 'Arithmetic, units and expressions · 数学计算、单位换算与表达式',
  clock: 'Turn timestamp and timezone context · 每轮对话的时间和时区',
  todo: 'Update a task list for this run · 当前会话的任务清单和进度',
  'time-context': 'DSH time and elapsed time context · 时间上下文和间隔',
  'tool-jobs': 'Background jobs: list, read output and cancel · 后台任务：列表、输出与取消',
  timeline: 'Task trees, progress and timed reports · 任务树、进度与定时报告',
  'tool-present': 'Present existing files as deliverables · 将已有文件作为交付物呈现',
}

// Only import manifests shipped alongside the SDK. Never search npm or load plugin code here.
const require = createRequire(import.meta.url)
const profiles = manifest.parse(require('../../../examples/plugins.json'))
const catalog = [
  ...profiles,
  ...manifest.parse(require('../../../examples/community-plugins.json')),
  ...manifest.parse(require('../../../examples/dsh-plugins.json')),
]

export function searchPlugins(query = '') {
  const term = query.trim().toLowerCase()
  return catalog
    .map(({ id, package: pkg, version, tools }) => ({
      id,
      package: pkg,
      version,
      tools: [...tools],
      summary: descriptions[id],
      profile: 'sdk-minimal' as const,
    }))
    .filter((p) => [p.id, p.package, p.summary, ...p.tools].join(' ').toLowerCase().includes(term))
}

export function catalogEntry(key: string): Entry {
  const match = catalog.find(
    (p) => p.id === key || p.package === key || p.package + '@' + p.version === key,
  )
  if (!match) throw new AppError('INVALID_INPUT', 'Choose an exact plugin from plugins search')
  return structuredClone(match)
}

// This is deliberately narrower than the DSH profile loader. A custom patch can
// disable a capability or change its scope, so never silently discard overrides.
export async function profileEntries(directory: string | URL) {
  try {
    const dir = directory instanceof URL ? fileURLToPath(directory) : resolve(directory)
    const file = join(dir, 'package.json')
    const metadata = JSON.parse(await readFile(file, 'utf8'))
    const bundles = metadata.dsh?.profile?.bundles
    if (
      !Array.isArray(bundles) ||
      bundles[0] !== SDK_MINIMAL_BUNDLE ||
      bundles.length < 2
    )
      throw Error()
    for (const name of ['cordis.yml', 'cordis.patch.yml']) {
      const yaml = await readFile(join(dir, name), 'utf8')
      if (yaml.replace(/^\s*#.*$/gm, '').trim() !== '[]') throw Error()
    }
    const entries: Entry[] = []
    for (const pkg of bundles.slice(1)) {
      const item = profiles.find((row) => row.package === pkg)
      if (!item || metadata.dependencies?.[pkg] !== item.version) throw Error()
      // No accidental fallback to the SDK's own dependencies or a parent project.
      await access(join(dir, 'node_modules', pkg, 'package.json'))
      const entry = structuredClone(item)
      // Native bundle defaults should take precedence over example settings.
      delete entry.config
      entries.push(entry)
    }
    return { file, entries }
  } catch {
    throw new AppError(
      'INVALID_INPUT',
      'Expected an unmodified sdk-minimal profile with supported pinned bundles',
    )
  }
}

export async function loadProfilePlugins(directory: string | URL) {
  const { file, entries } = await profileEntries(directory)
  return resolvePlugins(file, entries)
}
