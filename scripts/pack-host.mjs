import { execFileSync } from 'node:child_process'
import { constants } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: { 'pack-destination': { type: 'string' } } })
const destination = values['pack-destination'] ?? process.cwd()
if (!isAbsolute(destination)) throw new Error('--pack-destination requires an absolute directory')

const npm = process.env.npm_execpath
if (!npm) throw new Error('Use npm run pack:host')
const require = createRequire(import.meta.url)
const root = fileURLToPath(new URL('../', import.meta.url))
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const archive = join(destination, `${pkg.name.replace(/^@/, '').replace('/', '-')}-host-${pkg.version}.tgz`)

const assets = [
  'LICENSE',
  'docs/host-runtime.md',
  'examples/plugins.json',
  'examples/community-plugins.json',
  'examples/dsh-plugins.json',
]
const exports = Object.fromEntries(
  Object.entries(pkg.exports).filter(([key]) => key !== './native' && key !== './testing'),
)
const host = {
  name: pkg.name,
  version: pkg.version,
  private: true,
  type: pkg.type,
  engines: pkg.engines,
  license: pkg.license,
  files: ['dist', ...assets],
  exports: {
    ...exports,
    './model-gateway': {
      types: './dist/tooling/console/model-gateway.d.ts',
      import: './dist/tooling/console/model-gateway.js',
    },
  },
  dependencies: pkg.dependencies,
  peerDependencies: pkg.peerDependencies,
  peerDependenciesMeta: pkg.peerDependenciesMeta,
}

const temp = await mkdtemp(join(tmpdir(), 'dsh-app-sdk-host-'))
const stage = join(temp, 'package')
const dist = join(stage, 'dist')
try {
  await mkdir(stage)
  execFileSync(process.execPath, [
    require.resolve('typescript/bin/tsc'), '-p', join(root, 'tsconfig.json'), '--outDir', dist,
  ], { cwd: root, stdio: 'inherit' })

  for (const module of [
    'cli', 'native', 'testing', 'tooling/cli', 'tooling/templates', 'tooling/plugins/cli',
    'tooling/plugins/scaffold', 'tooling/plugins/market-view', 'tooling/plugins/market-page',
  ]) {
    await rm(join(dist, `${module}.js`), { force: true })
    await rm(join(dist, `${module}.d.ts`), { force: true })
  }
  for (const asset of assets) {
    const target = join(stage, asset)
    await mkdir(dirname(target), { recursive: true })
    await copyFile(join(root, asset), target)
  }
  await writeFile(join(stage, 'package.json'), JSON.stringify(host, null, 2) + '\n')

  const output = execFileSync(process.execPath, [
    npm, 'pack', '--ignore-scripts', '--offline', '--json', '--cache', join(temp, 'npm-cache'),
    '--pack-destination', temp,
  ], { cwd: stage, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  const [{ filename }] = JSON.parse(output)
  await mkdir(destination, { recursive: true })
  try {
    await copyFile(join(temp, filename), archive, constants.COPYFILE_EXCL)
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`Host archive already exists at ${archive}`)
    throw error
  }
  console.log(archive)
} finally {
  await rm(temp, { recursive: true, force: true })
}
