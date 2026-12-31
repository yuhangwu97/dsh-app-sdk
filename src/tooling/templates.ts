import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { create as tar } from 'tar'
import { enterprisePilots, pilotFixture } from './pilots.js'
import { AppError } from '../contracts/errors.js'

const require = createRequire(import.meta.url)
const STUDIO_PACKAGE = '@yuhangwu97/dsh-app-studio'
const STUDIO_INSTALL_HINT = `Install the Studio package: npm install ${STUDIO_PACKAGE}`
const DSH_RUNTIME_PACKAGE = '@yuhangwu97/dsh-app-runtime-dsh'
const DSH_RUNTIME_VERSION = '0.16.0'
/** Generated templates that exercise the optional DSH runtime (plugins/skills/DSH mode). */
const DSH_TEMPLATES = new Set(['general', 'enterprise'])

const templates = ['knowledge', 'general', 'support', 'approval', 'returns', 'web', 'enterprise', 'office', 'replenishment', 'procurement-feishu']
const domains = ['hr', 'finance', 'inventory', 'procurement', 'sales', 'service']

/** P1 convergence: these three templates are the recommended primary scenarios. */
export const PRIMARY_TEMPLATES = Object.freeze(['replenishment', 'procurement-feishu', 'returns'])
export const TEMPLATE_STATUS = Object.freeze({ primary: 'primary', secondary: 'secondary' })
/** Deprecated/renamed template names that map to a current canonical template. */
export const TEMPLATE_ALIASES: Readonly<Record<string, string>> = Object.freeze({ approval: 'procurement-feishu' })
const domainFiles = ['domain-app.mjs', 'domain-demo.mjs', 'domain-fixtures.json', 'domain-guide.md']
// Studio's console HTTP handler serves these shared config examples from the core
// package (`@core/examples/templates/...`). Generated enterprise projects install
// the snapshotted core archive, so it must carry them for the Studio console demo.
const enterpriseCoreAssets = [
  'examples/templates/config-examples/benefits-api.md',
  'examples/templates/config-examples/crm-api.md',
  'examples/templates/config-examples/cross-system.md',
  'examples/templates/config-examples/task-writes.json',
  'examples/templates/config-examples/ticket-writes.json',
  'examples/templates/config-examples/tickets-api-brief.md',
  'examples/templates/config-examples/tickets-api.md',
  'examples/templates/configure/designer.css',
  'examples/templates/configure/designer.js',
  'examples/templates/configure/manual-api.js',
  'examples/templates/configure/preview.js',
]
const enterpriseFiles = [
  'extensions.mjs', 'studio-access.mjs', 'setup.mjs', 'serve-studio.mjs', 'compose.yaml', 'Dockerfile', 'Dockerfile.dockerignore',
  'provision.mjs', 'knowledge-access.mjs', 'configure/server.mjs', 'configure/index.html', 'configure/main.js', 'configure/style.css',
  'configure/models.js', 'configure/knowledge.js', 'configure/designer.js', 'configure/designer.css',
  'configure/preview.js', 'configure/manage.js', 'configure/manage.mjs', 'configure/manual-api.js',
  'config-examples/create-ticket.openapi.yaml', 'config-examples/ticket-writes.json', 'config-examples/task-writes.json',
  'config-examples/tickets.postman_collection.json', 'config-examples/tickets-api.md',
  'config-examples/crm-api.md', 'config-examples/benefits-api.md', 'config-examples/tickets-api-brief.md',
  'config-examples/cross-system.md', 'config-examples/cross-system.pdf', 'config-examples/cross-system.docx',
  'config-examples/oauth-tickets.openapi.json', 'config-examples/ticket-details.template.json',
  'config-examples/dify.json', 'config-examples/ragflow.json', 'config-examples/custom-rag.json', 'config-examples/claims.json', 'config-examples/access-cases.json',
  'enterprise.md', 'business.mjs', 'handbook.md', 'studio-host.mjs', 'onboarding.mjs',
  '.dsh/skills/policy-review/SKILL.md', '.dsh/skills/case-handoff/SKILL.md',
  '.dsh/skills/review-plan/SKILL.md',
]

/** Resolve a legacy template alias to its canonical template name (unknown names pass through). */
export function templateAlias(name: string): string {
  return (Object.hasOwn(TEMPLATE_ALIASES, name) ? TEMPLATE_ALIASES[name] : undefined) ?? name
}

/** Template tier metadata for convergence: primary scenarios vs retained secondary templates. */
export function templateTier(name: string): 'primary' | 'secondary' {
  const known = templates.includes(name) || domains.includes(name) ||
    enterprisePilots.some((pilot) => 'pilot-' + pilot.id === name)
  if (!known) throw new AppError('INVALID_INPUT', 'Unknown template')
  return PRIMARY_TEMPLATES.includes(name) ? 'primary' : 'secondary'
}

/** Stable template catalog for docs/reporting; all existing templates remain available. */
export function templateCatalog(): Array<{ name: string; tier: 'primary' | 'secondary' }> {
  const names = [
    ...templates,
    ...domains,
    ...enterprisePilots.map((pilot) => 'pilot-' + pilot.id),
  ]
  const primary = PRIMARY_TEMPLATES.filter((name) => names.includes(name))
  const secondary = names.filter((name) => !PRIMARY_TEMPLATES.includes(name))
  return [...primary, ...secondary].map((name) => ({
    name,
    tier: PRIMARY_TEMPLATES.includes(name) ? 'primary' : 'secondary',
  }))
}

const secondaryTemplateNames = [
  ...templates.filter((name) => !PRIMARY_TEMPLATES.includes(name) && !Object.hasOwn(TEMPLATE_ALIASES, name)),
  ...domains,
  ...enterprisePilots.map((pilot) => 'pilot-' + pilot.id),
]

/** Fixed usage text for `dsh-app init --help` and generated CLI help. */
export const TEMPLATE_INIT_USAGE = [
  'Usage: dsh-app init <template> <dir>',
  'Primary templates (no warning): ' + PRIMARY_TEMPLATES.join(', '),
  'Aliases (emit a deprecated-alias warning): ' +
    Object.entries(TEMPLATE_ALIASES).map(([from, to]) => `${from} -> ${to}`).join(', '),
  'Secondary templates (still generate; emit a secondary-template warning): ' +
    secondaryTemplateNames.join(', '),
  'Use `dsh-app init <template> --help` or `dsh-app init --help` to print this message.',
].join('\n')

/**
 * A checkout may be ahead of the public registry. Ship its compiled core runtime
 * with the scaffold: only what a generated app needs to run (package metadata,
 * license, compiled dist, and the plugin catalog used by profiles). Never include
 * docs, apps, Studio assets or other examples in the core archive.
 */
async function snapshotRuntime(file: string, extra: readonly string[] = []) {
  const cwd = fileURLToPath(new URL('../../', import.meta.url))
  const dist = await readdir(resolve(cwd, 'dist'), { recursive: true, withFileTypes: true })
  const files = [
    'package.json',
    'LICENSE',
    // dist/tooling/plugins/catalog.js loads all three manifests at module load.
    'examples/plugins.json',
    'examples/community-plugins.json',
    'examples/dsh-plugins.json',
    'examples/dsh-connectors.json',
    'examples/mcp-presets.json',
    ...extra,
    ...dist
      .filter((entry) => entry.isFile())
      .map((entry) => relative(cwd, resolve(entry.parentPath, entry.name)).split(sep).join('/'))
      .filter((entry) => /^dist\/[a-z0-9-]+(?:\/[a-z0-9-]+)*\.(?:js|d\.ts)$/.test(entry)),
  ]
  await tar(
    { cwd, file, prefix: 'package', gzip: true, portable: true, noMtime: true },
    files.sort(),
  )
}

interface StudioInstall {
  dir: string
  name: string
  version: string
}

async function resolveStudio(command: string): Promise<StudioInstall> {
  let manifestPath: string
  try {
    manifestPath = require.resolve(STUDIO_PACKAGE + '/package.json')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (
      (code === 'MODULE_NOT_FOUND' ||
        code === 'ERR_MODULE_NOT_FOUND' ||
        code === 'ERR_PACKAGE_PATH_NOT_EXPORTED') &&
      String((error as Error)?.message ?? '').includes(STUDIO_PACKAGE)
    ) {
      throw new AppError(
        'NOT_CONFIGURED',
        `${command} requires ${STUDIO_PACKAGE}. ${STUDIO_INSTALL_HINT}`,
      )
    }
    throw error
  }
  const dir = dirname(manifestPath)
  let manifest: { name?: unknown; version?: unknown }
  try {
    manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  } catch {
    manifest = {}
  }
  if (
    manifest.name !== STUDIO_PACKAGE ||
    typeof manifest.version !== 'string' ||
    !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(manifest.version)
  )
    throw new AppError(
      'NOT_CONFIGURED',
      `${command} requires ${STUDIO_PACKAGE}@0.12.0 or newer. ${STUDIO_INSTALL_HINT}`,
    )
  return { dir, name: manifest.name, version: manifest.version }
}

async function studioEnterpriseWeb(dir: string, command: string): Promise<Array<[string, Buffer]>> {
  let entries
  try {
    entries = await readdir(join(dir, 'enterprise-web'), { withFileTypes: true })
  } catch {
    throw new AppError(
      'NOT_CONFIGURED',
      `${command} requires a complete ${STUDIO_PACKAGE} installation with enterprise-web assets. ${STUDIO_INSTALL_HINT}`,
    )
  }
  const assets = entries.filter((entry) => entry.isFile()).map((entry) => entry.name).sort()
  if (!assets.includes('index.html') || !assets.includes('workbench.js'))
    throw new AppError(
      'NOT_CONFIGURED',
      `${command} requires a complete ${STUDIO_PACKAGE} installation with enterprise-web assets. ${STUDIO_INSTALL_HINT}`,
    )
  return Promise.all(
    assets.map(async (name): Promise<[string, Buffer]> => [name, await readFile(join(dir, 'enterprise-web', name))]),
  )
}

/** Archive the installed Studio package for generated enterprise projects. */
async function snapshotStudio(file: string, studio: StudioInstall, command: string) {
  const incomplete = () =>
    new AppError(
      'NOT_CONFIGURED',
      `${command} requires a complete ${STUDIO_PACKAGE} installation. ${STUDIO_INSTALL_HINT}`,
    )
  for (const required of ['package.json', 'LICENSE', 'README.md']) {
    const ok = await readFile(join(studio.dir, required)).then(() => true, () => false)
    if (!ok) throw incomplete()
  }
  for (const required of ['dist', 'console', 'enterprise-web']) {
    const entries = await readdir(join(studio.dir, required), { withFileTypes: true }).catch(() => null)
    if (!entries || entries.length === 0) throw incomplete()
  }
  await tar(
    {
      cwd: studio.dir,
      file,
      prefix: 'package',
      gzip: true,
      portable: true,
      noMtime: true,
    },
    ['package.json', 'LICENSE', 'README.md', 'console', 'enterprise-web', 'dist'],
  )
}

/** Create a standalone example under a new directory. Never modify an existing project. */
export async function scaffoldApp(requested: string, dir: string) {
  const alias = templateAlias(requested)
  const name = alias
  const pilot = enterprisePilots.find((item) => name === 'pilot-' + item.id)
  const domain = domains.includes(name)
  if ((!pilot && !domain && !templates.includes(name)) || !dir?.trim()) throw new AppError('INVALID_INPUT')
  if (alias !== requested)
    process.stderr.write(
      `Template "${requested}" is a deprecated alias for "${alias}". Primary templates: ${PRIMARY_TEMPLATES.join(', ')}.\n`,
    )
  else if (!PRIMARY_TEMPLATES.includes(name))
    process.stderr.write(
      `Template "${name}" is a secondary template; it still generates, but new projects should use a primary template: ${PRIMARY_TEMPLATES.join(', ')}.\n`,
    )
  const directory = resolve(dir)
  const source = new URL(
    '../../examples/templates/' + (pilot ? 'pilot' : domain ? 'domain-app' : name) + '.mjs',
    import.meta.url,
  )
  const { name: sdk, version } = JSON.parse(
    await readFile(new URL('../../package.json', import.meta.url), 'utf8'),
  )
  const archive = 'dsh-app-sdk-' + version + '.tgz'
  // Studio-only inputs are resolved before the directory is created so a missing
  // Studio package fails closed without leaving a partial project behind.
  const studioCommand = 'init enterprise'
  const studio = name === 'enterprise' ? await resolveStudio(studioCommand) : undefined
  const studioArchive = studio ? 'dsh-app-studio-' + studio.version + '.tgz' : undefined
  const enterpriseWeb =
    name === 'enterprise' && studio ? await studioEnterpriseWeb(studio.dir, studioCommand) : []
  const pkg = {
    name: 'dsh-' + name,
    private: true,
    type: 'module',
    scripts: {
      start: 'node app.mjs',
      ...(name === 'procurement-feishu' ? { demo: 'node app.mjs --memory' } : {}),
      ...(name === 'enterprise' ? {
        studio: 'dsh-app console --studio',
        configure: 'node configure/server.mjs',
        connectors: 'node configure/server.mjs --connectors',
        setup: 'node setup.mjs',
        deploy: 'node setup.mjs --deploy',
        stop: 'docker compose --env-file .studio/config.env down',
      } : {}),
      ...(pilot ? { test: 'node app.mjs --test' } : {}),
    },
    dependencies: {
      ...(name === 'enterprise' ? {
        pg: '8.23.1',
        'pdfjs-dist': '6.5.438',
        fflate: '0.8.4',
        saxes: '6.0.0',
        [studio!.name]: 'file:./' + studioArchive,
      } : name === 'procurement-feishu' ? { pg: '8.23.1' } : {}),
      [sdk]: 'file:./' + archive,
    },
    // DSH mode is optional: keep the runtime package optional until it is published,
    // so host/no-DSH installs still work and DSH mode fails closed with its install hint.
    ...(DSH_TEMPLATES.has(name)
      ? { optionalDependencies: { [DSH_RUNTIME_PACKAGE]: DSH_RUNTIME_VERSION } }
      : {}),
  }
  const files: Array<[string, string | Buffer]> = [
    ['app.mjs', await readFile(source, 'utf8')],
    ['package.json', JSON.stringify(pkg, null, 2) + '\n'],
    ['.gitignore', 'node_modules/\n.env*\n.studio/\n' + (name === 'procurement-feishu' ? '!.env.example\n' : '')],
  ]
  if (name === 'office' || name === 'replenishment' || domain) {
    const module = (domain ? 'domain' : name) + '-demo.mjs'
    files.push([module, await readFile(new URL(module, source), 'utf8')])
  }
  if (name === 'web') files.push(['web.html', await readFile(new URL('web.html', source), 'utf8')])
  if (name === 'enterprise') {
    for (const file of enterpriseFiles) {
      const target = file === 'enterprise.md' ? 'README.md' : file
      files.push([target, await readFile(new URL(file, source))])
    }
    for (const [asset, data] of enterpriseWeb) {
      files.push(['web/' + asset, data])
    }
  } else if (domain) {
    const fixtures = JSON.parse(await readFile(new URL('domain-fixtures.json', source), 'utf8'))
    const fixture = fixtures[name]
    const { query, action } = fixture
    const path = '/' + name + '/' + action
    const operations = {
      [query]: { path: '/' + name + '/' + query },
      [action]: { path, receiptPath: path + '/receipts/{idempotencyKey}' },
    }
    files.push(
      ['agent.config.json', JSON.stringify({ name: name + '-agent', domain: name, operations }, null, 2) + '\n'],
      ['fixture.json', JSON.stringify(fixture, null, 2) + '\n'],
      ['README.md', '# ' + name + ' · ' + fixture.title + '\n\n' + await readFile(new URL('domain-guide.md', source), 'utf8')],
    )
  } else if (pilot) {
    files.push(
      [
        'fixture.json',
        JSON.stringify({ pilot: pilot.id, fields: pilotFixture(pilot.id) }, null, 2) + '\n',
      ],
      [
        'README.md',
        [
          '# ' + pilot.title + ' · ' + pilot.titleEn,
          '',
          'Node.js 22+ host (DSH ^24.22.3 || >=26.13.1) · npm install --ignore-scripts · npm test · npm start',
          '',
          '修改 fixture.json 的 fields 后执行 npm start。npm test 运行内置合成用例。',
          '',
          'Edit fields in fixture.json and run npm start. Tests use independent synthetic inputs.',
          '',
          '替换示例身份和读取回调后再接业务系统。仅给出建议，不执行审批或写入。',
          'Replace the demo identity and read callback before integration. Read-only suggestions.',
          '',
          'docker build -t dsh-pilot . && docker run --rm --network none dsh-pilot',
          '',
        ].join('\n'),
      ],
      ['.dockerignore', '*\n!package.json\n!app.mjs\n!fixture.json\n!dsh-app-sdk-*.tgz\n'],
      [
        'Dockerfile',
        [
          'FROM node:24-bookworm-slim',
          'WORKDIR /app',
          'COPY . .',
          'RUN npm install --ignore-scripts --no-audit --no-fund',
          'USER node',
          'CMD ["node","app.mjs"]',
          '',
        ].join('\n'),
      ],
    )
  } else {
    if (name === 'procurement-feishu') {
      files.push(
        ['compose.yaml', await readFile(new URL('procurement-feishu.compose.yaml', source), 'utf8')],
        ['db/init.sh', await readFile(new URL('procurement-feishu.init.sh', source), 'utf8')],
        ['.env.example', await readFile(new URL('procurement-feishu.env.example', source), 'utf8')],
      )
    }
    const guide =
      name === 'office' || name === 'replenishment' || name === 'procurement-feishu'
        ? name + '.md'
        : 'README.md'
    files.push(['README.md', await readFile(new URL(guide, source), 'utf8')])
  }
  await mkdir(directory, { mode: 0o700 })
  try {
    if (name === 'enterprise') await mkdir(resolve(directory, 'web'), { mode: 0o700 })
    await snapshotRuntime(
      resolve(directory, archive),
      name === 'enterprise' ? enterpriseCoreAssets : [],
    )
    if (name === 'enterprise' && studio && studioArchive)
      await snapshotStudio(resolve(directory, studioArchive), studio, studioCommand)
    for (const [file, data] of files) {
      if (file.includes('/'))
        await mkdir(dirname(resolve(directory, file)), { mode: 0o700, recursive: true })
      await writeFile(resolve(directory, file), data, {
        flag: 'wx',
        ...(file === 'db/init.sh' && { mode: 0o755 }),
      })
    }
  } catch (error) {
    await rm(directory, { recursive: true, force: true })
    throw error
  }
  if (name === 'enterprise')
    return {
      directory,
      next: 'Run npm install --ignore-scripts, then npm run configure to connect your resources or npm run studio for the local demo. See README.md.',
    }
  return { directory }
}
