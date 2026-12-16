import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { create as tar } from 'tar'
import { AppError } from './core.js'

const templates = ['knowledge', 'general', 'support', 'approval']

// A preview checkout may be ahead of the public release. Ship its compiled
// runtime with the scaffold, excluding customer data and unrelated examples.
async function snapshotPreview(file: string) {
  const cwd = fileURLToPath(new URL('../', import.meta.url))
  const dist = await readdir(resolve(cwd, 'dist'), { withFileTypes: true })
  const files = [
    'package.json',
    'LICENSE',
    'examples/course.mjs',
    'examples/plugins.json',
    'examples/community-plugins.json',
    'examples/dsh-plugins.json',
    'examples/templates/README.md',
    ...templates.map((name) => 'examples/templates/' + name + '.mjs'),
    ...dist
      .filter((entry) => entry.isFile() && /^[a-z0-9-]+\.(js|d\.ts)$/.test(entry.name))
      .map((entry) => 'dist/' + entry.name),
  ]
  await tar({ cwd, file, prefix: 'package', gzip: true, portable: true, noMtime: true }, files.sort())
}

/** Create a standalone example under a new directory. Never modify an existing project. */
export async function scaffoldApp(name: string, dir: string) {
  if (!templates.includes(name) || !dir?.trim()) throw new AppError('INVALID_INPUT')
  const directory = resolve(dir)
  const source = new URL('../examples/templates/' + name + '.mjs', import.meta.url)
  const { name: sdk, version } = JSON.parse(
    await readFile(new URL('../package.json', import.meta.url), 'utf8'),
  )
  const archive = version.includes('-dev.') ? 'dsh-app-sdk-' + version + '.tgz' : undefined
  const pkg = {
    name: 'dsh-' + name,
    private: true,
    type: 'module',
    scripts: { start: 'node app.mjs' },
    dependencies: { [sdk]: archive ? 'file:./' + archive : version },
  }
  const files = [
    ['app.mjs', await readFile(source, 'utf8')],
    ['package.json', JSON.stringify(pkg, null, 2) + '\n'],
    ['.gitignore', 'node_modules/\n.env*\n'],
    ['README.md', await readFile(new URL('./README.md', source), 'utf8')],
  ]
  await mkdir(directory, { mode: 0o700 })
  try {
    if (archive) await snapshotPreview(resolve(directory, archive))
    for (const [file, data] of files)
      await writeFile(resolve(directory, file), data, { flag: 'wx' })
  } catch (error) {
    await rm(directory, { recursive: true, force: true })
    throw error
  }
  return { directory }
}
