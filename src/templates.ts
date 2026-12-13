import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { AppError } from './core.js'

const templates = ['knowledge', 'general', 'support', 'approval']

/** Create a standalone example under a new directory. Never modify an existing project. */
export async function scaffoldApp(name: string, dir: string) {
  if (!templates.includes(name) || !dir?.trim()) throw new AppError('INVALID_INPUT')
  const directory = resolve(dir)
  const source = new URL('../examples/templates/' + name + '.mjs', import.meta.url)
  const { name: sdk, version } = JSON.parse(
    await readFile(new URL('../package.json', import.meta.url), 'utf8'),
  )
  const pkg = {
    name: 'dsh-' + name,
    private: true,
    type: 'module',
    scripts: { start: 'node app.mjs' },
    // Preview archives are installable even before the first registry publication.
    dependencies: {
      [sdk]: version.includes('-dev.')
        ? 'https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v' +
          version +
          '/yuhangwu97-dsh-app-sdk-' +
          version +
          '.tgz'
        : version,
    },
  }
  const files = [
    ['app.mjs', await readFile(source, 'utf8')],
    ['package.json', JSON.stringify(pkg, null, 2) + '\n'],
    ['.gitignore', 'node_modules/\n.env*\n'],
    ['README.md', await readFile(new URL('./README.md', source), 'utf8')],
  ]
  await mkdir(directory, { mode: 0o700 })
  try {
    for (const [file, data] of files)
      await writeFile(resolve(directory, file), data, { flag: 'wx' })
  } catch (error) {
    await rm(directory, { recursive: true, force: true })
    throw error
  }
  return { directory }
}
