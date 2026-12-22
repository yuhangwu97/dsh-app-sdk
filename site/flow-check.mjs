import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { execFileSync, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { sampleFlow, runFlow, exportCode, plan } from './assets/flow-core.js'
import { targets, workflowProject } from './assets/flow-export.js'

export async function checkFlow(out) {
  // esbuild must keep the import relative to the deployed asset directory.
  const ui = await readFile(join(out, 'assets/flow.js'), 'utf8')
  assert(ui.includes('./flow-core.js?v=3'), 'Expected relative workflow core import')
  const bundle = pathToFileURL(join(out, 'assets/demo.js')).href
  const sdk = await import(bundle)
  const t = (zh, en) => en
  const graph = sampleFlow(t)
  assert.deepEqual(plan(graph).levels, [[0], [1, 2], [3]])
  const { results } = await runFlow(graph, sdk)
  assert.match(results.brief, /7 days/)
  assert.match(results.brief, /Send to returns/)
  graph.input = 'exchange'
  graph.nodes[3].value = 'Ticket "title" \n\` \${example} </script>'
  graph.nodes.push({ name: 'summary', kind: 'merge', value: '人工复核', deps: [3, 0] })
  graph.concurrency = 1
  const other = await runFlow(graph, sdk)
  assert.match(other.results.brief, /Send to support/)
  assert.match(other.results.brief, /order number/)
  const input = 'Return 售后 "quoted" $(sample) & graph'
  const changed = await runFlow({ ...graph, input }, sdk)
  assert.match(changed.results.summary, /Send to returns/)
  assert(changed.results.summary.endsWith(input))
  const dir = await mkdtemp(join(tmpdir(), 'dsh-flow-'))
  const checked = []
  try {
    for (const [target, spec] of Object.entries(targets)) {
      const { files, scripts, name } = workflowProject(graph, target, exportCode, t)
      assert.equal(scripts.start, spec.command)
      assert.equal(scripts.quickstart, spec.command)
      assert(files[spec.file] && files['README.md'].includes(spec.command))
      assert.deepEqual(JSON.parse(files['workflow.json']), graph)
      assert.equal(files['app.mjs'], exportCode(graph))
      const [cmd, ...args] = scripts.start.split(' ')
      const cwd = join(dir, name)
      await mkdir(cwd)
      const options = {
        cwd,
        encoding: 'utf8',
        timeout: 120000,
        env: { ...process.env, GOCACHE: join(dir, 'go-cache'), GOWORK: 'off', TMPDIR: dir },
      }
      const check = spawnSync(cmd, [cmd === 'go' ? 'version' : '--version'], options)
      if (check.error?.code === 'ENOENT' && process.env.DSH_FLOW_REQUIRE_CLIENTS !== '1') {
        console.warn('Skipped workflow execution for missing runtime: ' + cmd)
        continue
      }
      assert.equal(check.status, 0, 'Expected ' + spec.requires)
      // Use a fixed graph and the very SDK bundled for preview. Never execute uploaded files.
      files['app.mjs'] = files['app.mjs'].replaceAll(/'@yuhangwu97\/dsh-app-sdk(?:\/[^']+)?'/g, JSON.stringify(bundle))
      for (const [path, data] of Object.entries(files)) await writeFile(join(cwd, path), data)
      for (const [extra, reference] of [
        [[], other],
        [[input], changed],
      ]) {
        const actual = JSON.parse(execFileSync(cmd, [...args, ...extra], options))
        assert.deepEqual(actual.results, reference.results, target + ' results')
        assert.deepEqual(
          actual.trace.map((s) => [s.name, s.status]),
          reference.trace.map((s) => [s.name, s.status]),
          target + ' trace',
        )
      }
      assert.notEqual(spawnSync(cmd, [...args, 'a\nb'], options).status, 0)
      checked.push(spec.label)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  assert.throws(() => workflowProject(graph, '../', exportCode, t), /target/)
  for (const deps of [[3], [1, 1], [4]]) {
    graph.nodes[0].deps = deps
    assert.throws(() => exportCode(graph))
    for (const target of Object.keys(targets))
      assert.throws(() => workflowProject(graph, target, exportCode, t))
  }
  graph.nodes[0].deps = []
  graph.nodes[0].name = 'route'
  assert.throws(() => plan(graph), /name/)
  console.log('Checked workflow preview, invalid graphs and exported clients: ' + checked.join(', '))
}
