import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink } from 'node:fs/promises'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { extract } from 'tar'
import pkg from '../package.json' with { type: 'json' }
import studioPkg from '../studio/package.json' with { type: 'json' }
import { expenseFlow } from '../examples/templates/approval.mjs'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import { PRIMARY_TEMPLATES, TEMPLATE_ALIASES, TEMPLATE_INIT_USAGE, templateAlias, templateCatalog, templateTier } from '../dist/tooling/templates.js'

const run = promisify(execFile)
const cli = resolve('dist/cli.js')
const coreArchive = 'dsh-app-sdk-' + pkg.version + '.tgz'
const studioArchive = 'dsh-app-studio-' + studioPkg.version + '.tgz'
const nonEnterpriseTemplates = [
  'knowledge', 'general', 'support', 'returns', 'web', 'office', 'replenishment', 'procurement-feishu',
  'hr', 'finance', 'inventory', 'procurement', 'sales', 'service',
  'pilot-office', 'pilot-hr', 'pilot-finance', 'pilot-education', 'pilot-engineering',
  'pilot-sales', 'pilot-support', 'pilot-manufacturing', 'pilot-government',
]
const domains = ['hr', 'finance', 'inventory', 'procurement', 'sales', 'service']
const templateSource = (name) =>
  'examples/templates/' + (name.startsWith('pilot-') ? 'pilot' : domains.includes(name) ? 'domain-app' : name) + '.mjs'

async function tree(root) {
  return (await readdir(root, { recursive: true })).sort()
}

async function extractArchive(file, into) {
  await mkdir(into, { recursive: true })
  await extract({ cwd: into, file })
  return join(into, 'package')
}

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

async function assertSlimCoreArchive(extracted, label, { enterprise = false } = {}) {
  assert.deepEqual((await readdir(extracted)).sort(), ['LICENSE', 'dist', 'examples', 'package.json'], label + ' top level')
  assert.deepEqual(
    (await readdir(join(extracted, 'examples'))).sort(),
    enterprise
      ? ['community-plugins.json', 'dsh-connectors.json', 'dsh-plugins.json', 'mcp-presets.json', 'plugins.json', 'templates']
      : ['community-plugins.json', 'dsh-connectors.json', 'dsh-plugins.json', 'mcp-presets.json', 'plugins.json'],
    label + ' examples',
  )
  // Only the compiled core runtime is archived; Studio, docs, apps, sources and other examples stay out.
  for (const absent of ['apps', 'docs', 'studio', 'src', 'tests', 'node_modules'])
    assert.equal(existsSync(join(extracted, absent)), false, `${label} must not contain ${absent}`)
  if (enterprise) {
    const archivedTemplates = []
    for (const entry of await tree(join(extracted, 'examples', 'templates'))) {
      if (statSync(join(extracted, 'examples', 'templates', entry)).isFile()) archivedTemplates.push(entry)
    }
    assert.deepEqual(archivedTemplates.sort(), enterpriseCoreAssets.map((entry) => entry.split('/').slice(2).join('/')).sort())
    for (const asset of enterpriseCoreAssets)
      assert.ok((await readFile(join(extracted, asset))).equals(await readFile(asset)), `${label}/${asset}`)
  } else {
    assert.equal(existsSync(join(extracted, 'examples', 'templates')), false, `${label} must not contain examples/templates`)
  }
  assert.equal(existsSync(join(extracted, 'examples', 'course.mjs')), false, `${label} must not contain examples/course.mjs`)
  assert.deepEqual(await tree(join(extracted, 'dist')), await tree('dist'), label + ' dist tree')
  for (const path of [
    'package.json', 'LICENSE', 'examples/plugins.json',
    'examples/community-plugins.json', 'examples/dsh-plugins.json', 'examples/dsh-connectors.json', 'examples/mcp-presets.json',
    'dist/index.js', 'dist/index.d.ts', 'dist/gateway/tenant.js', 'dist/cli.js',
  ]) {
    assert.ok((await readFile(join(extracted, path))).equals(await readFile(path)), `${label}/${path}`)
  }
  assert.deepEqual(JSON.parse(await readFile(join(extracted, 'package.json'), 'utf8')), pkg)
}

test('init produces runnable standalone projects with a slim core archive and never overwrites', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-templates-'))
  try {
    for (const name of nonEnterpriseTemplates) {
      const target = join(root, name)
      const args = [cli, 'init', name, target]
      const result = JSON.parse((await run(process.execPath, args)).stdout)
      assert.equal(result.directory, target)
      const metadata = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'))
      assert.equal(metadata.private, true)
      assert.equal(metadata.dependencies[pkg.name], 'file:./' + coreArchive)
      assert.equal(metadata.dependencies[studioPkg.name], undefined, `${name} must not depend on Studio`)
      assert.equal(metadata.scripts.start, 'node app.mjs')
      const runtime = '@yuhangwu97/dsh-app-runtime-dsh'
      if (name === 'general') {
        assert.equal(metadata.optionalDependencies?.[runtime], '0.15.0-dev.1')
        assert.equal(metadata.dependencies[runtime], undefined)
      } else {
        assert.equal(metadata.optionalDependencies?.[runtime], undefined, `${name} must not declare the DSH runtime package`)
        assert.equal(metadata.dependencies[runtime], undefined)
      }
      const extracted = await extractArchive(join(target, coreArchive), join(target, 'extracted'))
      await assertSlimCoreArchive(extracted, name)
      const app = await readFile(join(target, 'app.mjs'), 'utf8')
      assert.equal(app, await readFile(templateSource(name), 'utf8'))
      await assert.rejects(run(process.execPath, args))
      assert.equal(await readFile(join(target, 'app.mjs'), 'utf8'), app)
      assert.equal(existsSync(join(target, 'dsh-app-studio-' + studioPkg.version + '.tgz')), false)
    }
    await assert.rejects(run(process.execPath, [cli, 'init', 'unknown', root]))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('init enterprise archives core and Studio, copies Studio assets, and depends on both packages', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-templates-enterprise-'))
  try {
    const target = join(root, 'enterprise')
    const args = [cli, 'init', 'enterprise', target]
    const result = JSON.parse((await run(process.execPath, args)).stdout)
    assert.equal(result.directory, target)
    assert.match(result.next, /npm install --ignore-scripts/)
    const metadata = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'))
    assert.equal(metadata.private, true)
    assert.equal(metadata.dependencies[pkg.name], 'file:./' + coreArchive)
    assert.equal(metadata.dependencies[studioPkg.name], 'file:./' + studioArchive)
  assert.equal(metadata.optionalDependencies?.['@yuhangwu97/dsh-app-runtime-dsh'], '0.15.0-dev.1')
  assert.equal(metadata.dependencies['@yuhangwu97/dsh-app-runtime-dsh'], undefined)
    for (const script of ['studio', 'configure', 'connectors', 'setup', 'deploy', 'stop'])
      assert.ok(metadata.scripts[script], 'enterprise script ' + script)
    assert.match(metadata.scripts.studio, /dsh-app console --studio/)

    // Both local archives are present and self-contained.
    assert.ok(existsSync(join(target, coreArchive)), 'core archive')
    assert.ok(existsSync(join(target, studioArchive)), 'studio archive')
    const core = await extractArchive(join(target, coreArchive), join(target, 'core'))
    await assertSlimCoreArchive(core, 'enterprise core', { enterprise: true })
    const studio = await extractArchive(join(target, studioArchive), join(target, 'studio'))
    assert.deepEqual(
      (await readdir(studio)).sort(),
      ['LICENSE', 'README.md', 'console', 'dist', 'enterprise-web', 'package.json'],
    )
    assert.deepEqual(JSON.parse(await readFile(join(studio, 'package.json'), 'utf8')), studioPkg)
    for (const treeName of ['dist', 'console', 'enterprise-web'])
      assert.deepEqual(await tree(join(studio, treeName)), await tree(join('studio', treeName)), 'studio ' + treeName)
    for (const file of ['README.md', 'LICENSE'])
      assert.ok((await readFile(join(studio, file))).equals(await readFile(join('studio', file))), 'studio ' + file)
    assert.equal(existsSync(join(studio, 'src')), false, 'studio archive must not ship src')
    assert.equal(existsSync(join(studio, 'node_modules')), false, 'studio archive must not ship node_modules')

    // Template files come from core examples/templates; Studio web assets come from the Studio package.
    for (const asset of await readdir(join('studio', 'enterprise-web'))) {
      assert.ok(
        (await readFile(join(target, 'web', asset))).equals(await readFile(join('studio', 'enterprise-web', asset))),
        'web/' + asset,
      )
    }
    assert.ok((await readFile(join(target, 'README.md'))).equals(await readFile('examples/templates/enterprise.md')))
    assert.ok(
      (await readFile(join(target, 'configure', 'server.mjs'))).equals(
        await readFile('examples/templates/configure/server.mjs'),
      ),
    )
    assert.ok(existsSync(join(target, 'config-examples', 'create-ticket.openapi.yaml')))
    assert.ok(existsSync(join(target, '.dsh', 'skills', 'policy-review', 'SKILL.md')))

    await assert.rejects(run(process.execPath, args))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Studio commands fail closed with an install hint when Studio is not installed', async (t) => {
  // Simulate an installed core package without the optional Studio package beside it.
  const core = await mkdtemp(join(tmpdir(), 'dsh-core-no-studio-'))
  t.after(() => rm(core, { recursive: true, force: true }))
  await cp(resolve('dist'), join(core, 'dist'), { recursive: true })
  for (const file of ['package.json', 'LICENSE']) await cp(resolve(file), join(core, file))
  await mkdir(join(core, 'examples'), { recursive: true })
  for (const file of ['plugins.json', 'community-plugins.json', 'dsh-plugins.json', 'dsh-connectors.json', 'mcp-presets.json'])
    await cp(resolve('examples', file), join(core, 'examples', file))
  await mkdir(join(core, 'node_modules', '@yuhangwu97'), { recursive: true })
  for (const entry of await readdir(resolve('node_modules'))) {
    if (entry === '@yuhangwu97') continue
    await symlink(resolve('node_modules', entry), join(core, 'node_modules', entry))
  }
  const installedCli = join(core, 'dist', 'cli.js')
  const hint = /Install the Studio package: npm install @yuhangwu97\/dsh-app-studio/
  const failure = async (args) => {
    try {
      await run(process.execPath, [installedCli, ...args], { cwd: core })
      assert.fail('expected CLI to fail')
    } catch (error) {
      assert.ok(error.stderr, 'expected JSON error on stderr')
      return JSON.parse(String(error.stderr).trim().split('\n').at(-1))
    }
  }

  const enterprise = await failure(['init', 'enterprise', join(core, 'enterprise')])
  assert.equal(enterprise.ok, false)
  assert.equal(enterprise.code, 'NOT_CONFIGURED')
  assert.match(enterprise.message, /init enterprise requires @yuhangwu97\/dsh-app-studio/)
  assert.match(enterprise.message, hint)
  assert.equal(existsSync(join(core, 'enterprise')), false, 'failed init must not leave a directory')

  for (const [args, command] of [
    [['console', '--demo'], /console requires @yuhangwu97\/dsh-app-studio/],
    [['diagnose', 'knowledge', '--config', 'missing.json'], /diagnose knowledge requires @yuhangwu97\/dsh-app-studio/],
  ]) {
    const result = await failure(args)
    assert.equal(result.code, 'NOT_CONFIGURED')
    assert.match(result.message, command)
    assert.match(result.message, hint)
  }
})

test('init emits fixed warnings for secondary templates and aliases approval to procurement-feishu', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-template-warning-'))
  try {
    for (const name of ['returns', 'replenishment', 'procurement-feishu']) {
      const target = join(root, name)
      const { stderr } = await run(process.execPath, [cli, 'init', name, target])
      assert.equal(stderr, '', `${name} must not emit a warning`)
      assert.ok(existsSync(join(target, 'app.mjs')))
    }
    const officeTarget = join(root, 'office')
    const office = await run(process.execPath, [cli, 'init', 'office', officeTarget])
    assert.match(office.stderr, /Template "office" is a secondary template/)
    assert.match(office.stderr, /replenishment/)
    assert.match(office.stderr, /procurement-feishu/)
    assert.match(office.stderr, /returns/)
    assert.ok(existsSync(join(officeTarget, 'app.mjs')))

    const aliasTarget = join(root, 'approval-aliased')
    const aliased = await run(process.execPath, [cli, 'init', 'approval', aliasTarget])
    assert.match(aliased.stderr, /Template "approval" is a deprecated alias for "procurement-feishu"/)
    assert.match(aliased.stderr, /replenishment/)
    assert.ok(existsSync(join(aliasTarget, 'app.mjs')))
    assert.equal(
      await readFile(join(aliasTarget, 'app.mjs'), 'utf8'),
      await readFile('examples/templates/procurement-feishu.mjs', 'utf8'),
    )
    const metadata = JSON.parse(await readFile(join(aliasTarget, 'package.json'), 'utf8'))
    assert.equal(metadata.name, 'dsh-procurement-feishu')
    assert.ok(existsSync(join(aliasTarget, 'compose.yaml')))
    assert.ok(existsSync(join(aliasTarget, 'db/init.sh')))

    assert.equal(TEMPLATE_ALIASES.approval, 'procurement-feishu')
    assert.equal(templateAlias('approval'), 'procurement-feishu')
    assert.equal(templateAlias('returns'), 'returns')
    assert.ok(TEMPLATE_INIT_USAGE.includes('approval -> procurement-feishu'))
    assert.ok(TEMPLATE_INIT_USAGE.includes('replenishment, procurement-feishu, returns'))

    const help = JSON.parse((await run(process.execPath, [cli, 'init', '--help'])).stdout)
    assert.equal(help.ok, true)
    assert.match(help.usage, /Primary templates \(no warning\): replenishment, procurement-feishu, returns/)
    assert.match(help.usage, /Aliases .*approval -> procurement-feishu/)
    const aliasHelp = JSON.parse((await run(process.execPath, [cli, 'init', 'approval', '--help'])).stdout)
    assert.equal(aliasHelp.usage, help.usage)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('template convergence metadata keeps three primary scenarios and preserves secondary templates', () => {
  assert.deepEqual(PRIMARY_TEMPLATES, ['replenishment', 'procurement-feishu', 'returns'])
  const catalog = templateCatalog()
  assert.deepEqual(catalog.filter((row) => row.tier === 'primary').map((row) => row.name), [...PRIMARY_TEMPLATES])
  for (const name of ['approval', 'office', 'enterprise', 'knowledge', 'general', 'support', 'web', 'hr', 'finance', 'inventory', 'procurement', 'sales', 'service', 'pilot-office'])
    assert.equal(templateTier(name), 'secondary', name)
  for (const name of PRIMARY_TEMPLATES) assert.equal(templateTier(name), 'primary')
  assert.throws(() => templateTier('not-a-template'), { code: 'INVALID_INPUT' })
})

test('approvals default to pending and record only on explicit approval', async () => {
  for (const [decision, status, recorded] of [
    ['pending', 'pending', 0],
    ['approve', 'completed', 1],
    ['reject', 'rejected', 0],
  ]) {
    const { stdout } = await run(process.execPath, ['examples/templates/approval.mjs', decision])
    assert.deepEqual(JSON.parse(stdout), { status, recorded })
  }
})

test('finance can reject over-limit expenses without granting authority to approve them', async () => {
  const owner = { tenant: 'demo', user: 'staff' }
  const reviewer = { tenant: 'demo', user: 'finance' }
  const accept = { step: 'finance', reviewer, decision: 'approve' }
  const reject = { ...accept, decision: 'reject' }
  const recorded = []
  const flow = expenseFlow(memoryCheckpointStore(), (draft) => recorded.push(draft.cents))
  for (const cents of [99999, 100000, 100001]) {
    const id = String(cents)
    await flow.start(id, { cents }, owner)
    if (cents <= 100000) {
      assert.equal((await flow.review(id, owner, accept)).status, 'completed')
      continue
    }
    await assert.rejects(flow.review(id, owner, accept), { code: 'DENIED' })
    await assert.rejects(flow.review(id, owner, { ...reject, reviewer: owner }), { code: 'DENIED' })
    assert.equal((await flow.review(id, owner, reject)).status, 'rejected')
  }
  assert.deepEqual(recorded, [99999, 100000])
})

test('general template checks reviewed capabilities without any model or implicit API key', async () => {
  const env = {
    ...process.env,
    USE_DEEPSEEK: '0',
    DSH_APP_BASE_URL: '',
    DEEPSEEK_API_KEY: 'unused',
    DSH_PLUGIN_MANIFEST: './examples/plugins.json',
    DSH_SKILL: './examples/skills/returns',
  }
  const args = ['examples/templates/general.mjs']
  const { stdout } = await run(process.execPath, args, { env })
  const report = JSON.parse(stdout)
  assert.deepEqual(report.skills, ['returns'])
  assert.deepEqual(report.plugins, ['calculator', 'clock'])
  assert.ok(report.tools.includes('evaluate_expression'))
  await assert.rejects(run(process.execPath, [...args, 'a task'], { env }), /Set USE_DEEPSEEK/)
})
