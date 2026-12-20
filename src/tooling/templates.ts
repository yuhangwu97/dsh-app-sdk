import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { create as tar } from 'tar'
import { enterprisePilots, pilotFixture } from './pilots.js'
import { AppError } from '../contracts/errors.js'

const templates = ['knowledge', 'general', 'support', 'approval', 'returns', 'web', 'enterprise', 'office', 'replenishment']
const domains = ['hr', 'finance', 'inventory', 'procurement', 'sales', 'service']
const domainFiles = ['domain-app.mjs', 'domain-demo.mjs', 'domain-fixtures.json', 'domain-guide.md']
const enterpriseFiles = [
  'extensions.mjs', 'studio-access.mjs', 'setup.mjs', 'serve-studio.mjs', 'compose.yaml', 'Dockerfile', 'Dockerfile.dockerignore',
  'provision.mjs', 'configure/server.mjs', 'configure/index.html', 'configure/main.js', 'configure/style.css',
  'configure/models.js', 'configure/knowledge.js', 'configure/designer.js', 'configure/designer.css',
  'configure/preview.js', 'configure/manage.js', 'configure/manage.mjs', 'configure/manual-api.js',
  'config-examples/create-ticket.openapi.yaml', 'config-examples/ticket-writes.json', 'config-examples/task-writes.json',
  'config-examples/tickets.postman_collection.json', 'config-examples/tickets-api.md',
  'config-examples/crm-api.md', 'config-examples/benefits-api.md', 'config-examples/tickets-api-brief.md',
  'config-examples/cross-system.md', 'config-examples/cross-system.pdf', 'config-examples/cross-system.docx',
  'config-examples/oauth-tickets.openapi.json', 'config-examples/ticket-details.template.json',
  'config-examples/dify.json', 'config-examples/ragflow.json', 'config-examples/claims.json', 'config-examples/access-cases.json',
  'enterprise.md', 'business.mjs', 'handbook.md', 'studio-host.mjs', 'onboarding.mjs',
  '.dsh/skills/policy-review/SKILL.md', '.dsh/skills/case-handoff/SKILL.md',
  '.dsh/skills/review-plan/SKILL.md',
]
const workbench = ['index.html', 'workbench.js', 'workbench.css', 'NOTICE.txt', 'workbench.jsx', 'workspace.jsx', 'theme.css', 'build.mjs', 'package.json']

// A checkout may be ahead of the public registry. Ship its compiled
// runtime with the scaffold, excluding customer data and unrelated examples.
async function snapshotRuntime(file: string) {
  const cwd = fileURLToPath(new URL('../../', import.meta.url))
  const dist = await readdir(resolve(cwd, 'dist'), { recursive: true, withFileTypes: true })
  const files = [
    'package.json',
    'LICENSE',
    'apps/console/index.html',
    'apps/console/app.js',
    'apps/console/schedules.js',
    'apps/console/schedules.css',
    'apps/console/webhooks.js',
    'apps/console/webhooks.css',
    'apps/console/connectors.js',
    'apps/console/connectors.css',
    'apps/console/connector-review.js',
    'apps/console/http-designer.js',
    'apps/console/http-auth.js',
    'apps/console/http-after.js', 'apps/console/http-repair.js',
    'apps/console/http-intent.js', 'apps/console/http-sources.js', 'apps/console/http-debug.js', 'apps/console/http-dialogue.js',
    'apps/console/http-planner.js', 'apps/console/http-services.js', 'apps/console/http-canvas.js', 'apps/console/http-recognize.js', 'apps/console/http-irregular.js',
    'apps/console/http-document.js',
    'apps/console/http-staging.js', 'apps/console/http-group.js', 'apps/console/http-trial.js', 'apps/console/http-maintenance.js', 'apps/console/http-action-choice.js',
    'apps/console/http-assist.js', 'apps/console/http-discovery.js', 'apps/console/http-bundle.js',
    'apps/console/http-assist.css',
    'apps/console/http-import.js',
    'apps/console/http-templates.js',
    'apps/console/http-market.js',
    'apps/console/http-designer.css',
    'apps/console/http-market.css',
    'apps/console/queue.js',
    'apps/console/queue.css',
    'apps/console/operations.js',
    'apps/console/operations.css',
    'apps/console/keys.js',
    'apps/console/keys.css',
    'apps/console/sso.js',
    'apps/console/style.css',
    'apps/console/exchange.js',
    'apps/console/exchange.css',
    'apps/console/library.js',
    'apps/console/library.css',
    'apps/console/runs.js',
    'apps/console/runs.css',
    'apps/console/directory.js',
    'apps/console/directory.css',
    'apps/console/costs.js',
    'apps/console/costs.css',
    'apps/console/model-evaluation.js',
    'apps/console/model-evaluation.css',
    'apps/console/prompts.js',
    'apps/console/prompts.css',
    'apps/console/regressions.js',
    'apps/console/regressions.css',
    'apps/console/smart-routing.js',
    'apps/console/smart-routing.css',
    'apps/console/model-catalog.js',
    'apps/console/model-health.js',
    'apps/console/model-estimate.js',
    'apps/console/model-estimate.css',
    'apps/console/market.js',
    'apps/console/market.css',
    'apps/console/designer.js',
    'apps/console/designer.css',
    'apps/console/tenancy.js',
    'apps/console/tenancy.css',
    'apps/console/releases.js',
    'apps/console/releases.css',
    'apps/console/published.html',
    'apps/console/published.js',
    'apps/console/published.css',
    ...workbench.map((name) => 'apps/enterprise-web/' + name),
    ...enterpriseFiles.map((name) => 'examples/templates/' + name),
    'examples/course.mjs',
    'examples/plugins.json',
    'examples/community-plugins.json',
    'examples/installed-plugins.json',
    'examples/dsh-plugins.json',
    'examples/templates/README.md',
    'examples/templates/pilot.mjs',
    'examples/templates/office-demo.mjs',
    'examples/templates/office.md',
    'examples/templates/replenishment-demo.mjs',
    'examples/templates/replenishment.md',
    ...domainFiles.map(name => 'examples/templates/' + name),
    'examples/templates/web.html',
    ...templates.map((name) => 'examples/templates/' + name + '.mjs'),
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

/** Create a standalone example under a new directory. Never modify an existing project. */
export async function scaffoldApp(name: string, dir: string) {
  const pilot = enterprisePilots.find((item) => name === 'pilot-' + item.id)
  const domain = domains.includes(name)
  if ((!pilot && !domain && !templates.includes(name)) || !dir?.trim()) throw new AppError('INVALID_INPUT')
  const directory = resolve(dir)
  const source = new URL(
    '../../examples/templates/' + (pilot ? 'pilot' : domain ? 'domain-app' : name) + '.mjs',
    import.meta.url,
  )
  const { name: sdk, version } = JSON.parse(
    await readFile(new URL('../../package.json', import.meta.url), 'utf8'),
  )
  const archive = 'dsh-app-sdk-' + version + '.tgz'
  const pkg = {
    name: 'dsh-' + name,
    private: true,
    type: 'module',
    scripts: {
      start: 'node app.mjs',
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
    dependencies: { ...(name === 'enterprise' ? { pg: '8.23.1', 'pdfjs-dist': '6.5.438', fflate: '0.8.4', saxes: '6.0.0' } : {}), [sdk]: 'file:./' + archive },
  }
  const files: Array<[string, string | Buffer]> = [
    ['app.mjs', await readFile(source, 'utf8')],
    ['package.json', JSON.stringify(pkg, null, 2) + '\n'],
    ['.gitignore', 'node_modules/\n.env*\n.studio/\n'],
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
    for (const file of workbench) {
      const asset = new URL('../../apps/enterprise-web/' + file, source)
      files.push(['web/' + file, await readFile(asset, 'utf8')])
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
          'Node.js 24.9+ · npm install --ignore-scripts · npm test · npm start',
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
    const guide = name === 'office' || name === 'replenishment' ? name + '.md' : 'README.md'
    files.push(['README.md', await readFile(new URL(guide, source), 'utf8')])
  }
  await mkdir(directory, { mode: 0o700 })
  try {
    if (name === 'enterprise') await mkdir(resolve(directory, 'web'), { mode: 0o700 })
    await snapshotRuntime(resolve(directory, archive))
    for (const [file, data] of files) {
      if (file.includes('/'))
        await mkdir(dirname(resolve(directory, file)), { mode: 0o700, recursive: true })
      await writeFile(resolve(directory, file), data, { flag: 'wx' })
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
