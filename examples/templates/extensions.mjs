// Server only. The host reviews the dependency tree and pins the entire npm lock.
// Use a dedicated, protected cache. Never read options from an HTTP request.
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { AppError, loadDshPlugin } from '@yuhangwu97/dsh-app-sdk'
import { callPluginTool } from '@yuhangwu97/dsh-app-sdk/tooling'

const run = promisify(execFile)
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

export function npmExtension({
  id, name, version, summary, tools, tool, args,
  cache, lockfile, integrity, trust,
}) {
  if (trust !== true) throw new AppError('DENIED')
  if (!isAbsolute(cache) || !isAbsolute(lockfile) ||
      !/^[a-f0-9]{64}$/.test(integrity) ||
      !/^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/.test(name) ||
      !Array.isArray(tools) || !tools.includes(tool) || typeof args !== 'function')
    throw new AppError('INVALID_INPUT')
  const inventory = [...tools]
  const destination = join(cache, integrity)

  // Resolve by absolute directory so a missing artifact cannot resolve from a parent project.
  async function resolvePlugin(folder) {
    const root = join(folder, 'node_modules', name)
    if (!(await lstat(folder)).isDirectory() || !(await lstat(root)).isDirectory() ||
        digest(await readFile(join(folder, 'package-lock.json'))) !== integrity)
      throw new AppError('PLUGIN_CONFLICT')
    const metadata = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    if (metadata.name !== name || metadata.version !== version)
      throw new AppError('PLUGIN_CONFLICT')
    return loadDshPlugin(root, { id, version, tools: inventory })
  }

  async function prepare() {
    const bytes = await readFile(lockfile)
    if (digest(bytes) !== integrity) throw new AppError('PLUGIN_CONFLICT')
    const lock = JSON.parse(bytes.toString('utf8'))
    const direct = lock.packages?.['']?.dependencies
    if (lock.lockfileVersion !== 3 || !direct || Object.keys(direct).length !== 1 ||
        direct[name] !== version || lock.packages['node_modules/' + name]?.version !== version)
      throw new AppError('INVALID_INPUT')
    for (const [key, entry] of Object.entries(lock.packages)) {
      if (!key) continue
      if (!key.startsWith('node_modules/') || entry.link ||
          !entry.resolved?.startsWith('https://') || !/^sha512-[A-Za-z0-9+/]+=*$/.test(entry.integrity))
        throw new AppError('INVALID_INPUT')
    }
    await mkdir(cache, { recursive: true, mode: 0o700 })
    try {
      await lstat(destination)
      await resolvePlugin(destination)
      return
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    const stage = await mkdtemp(join(cache, '.install-'))
    try {
      const manifest = { private: true, dependencies: { [name]: version } }
      await writeFile(join(stage, 'package.json'), JSON.stringify(manifest), { flag: 'wx' })
      await writeFile(join(stage, 'package-lock.json'), bytes, { flag: 'wx' })
      await run('npm', ['ci', '--prefix', stage, '--workspaces=false', '--ignore-scripts',
        '--no-fund', '--no-audit', '--omit=dev', '--fetch-retries=1'], {
        cwd: stage, timeout: 150000, maxBuffer: 1024 * 1024, windowsHide: true,
      })
      await resolvePlugin(stage)
      try { await rename(stage, destination) }
      catch (error) {
        // Another worker may have populated this immutable slot first.
        if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error
        await resolvePlugin(destination)
      }
    } finally {
      await rm(stage, { recursive: true, force: true })
    }
  }
  return {
    id, name, version, summary, integrity, tools: [...inventory], prepare,
    async execute({ input, signal, checkAccess }) {
      const plugin = await resolvePlugin(destination)
      const params = args(input)
      await checkAccess()
      const result = await callPluginTool([plugin], tool, params, { signal })
      return result.text
    },
  }
}
