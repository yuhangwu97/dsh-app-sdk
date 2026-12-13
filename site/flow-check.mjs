import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { sampleFlow, runFlow, exportCode, plan } from './assets/flow-core.js'

export async function checkFlow(out) {
  const bundle = pathToFileURL(join(out, 'assets/demo.js')).href
  const sdk = await import(bundle)
  const graph = sampleFlow((zh, en) => en)
  assert.deepEqual(plan(graph).levels, [[0], [1, 2], [3]])
  const { results } = await runFlow(graph, sdk)
  assert.match(results.brief, /7 days/)
  assert.match(results.brief, /Send to returns/)
  graph.input = 'exchange'
  graph.nodes[3].value = 'Ticket "title" \n\` \${example} </script>'
  const other = await runFlow(graph, sdk)
  assert.match(other.results.brief, /Send to support/)
  assert.match(other.results.brief, /order number/)
  const dir = await mkdtemp(join(tmpdir(), 'dsh-flow-'))
  try {
    // Use only this fixed fixture and the SDK already bundled for the browser.
    await writeFile(
      join(dir, 'app.mjs'),
      exportCode(graph).replace("'@yuhangwu97/dsh-app-sdk'", JSON.stringify(bundle)),
    )
    const output = execFileSync(process.execPath, ['app.mjs'], { cwd: dir, encoding: 'utf8' })
    assert.deepEqual(JSON.parse(output).results, other.results)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  for (const deps of [[3], [1, 1], [4]]) {
    graph.nodes[0].deps = deps
    assert.throws(() => exportCode(graph))
  }
  graph.nodes[0].deps = []
  graph.nodes[0].name = 'route'
  assert.throws(() => plan(graph), /name/)
  console.log('Checked workflow preview, SDK export and invalid graphs')
}
