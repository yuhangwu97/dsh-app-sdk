// Run from the extracted project. No plugin code runs without explicit consent.
// A result is verified only when the pin, tool, inputs and output match a fixture.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'

const read = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'))
const { selector, tool, contextIncludes } = read('plugin.json')
const { dshClient: client } = read('package.json')
const sdk = read('node_modules/@yuhangwu97/dsh-app-sdk/package.json').version
const [exe, ...prefix] = {
  node: [process.execPath, 'app.mjs'],
  go: ['go', 'run', 'main.go'],
  python: [process.platform === 'win32' ? 'python' : 'python3', 'main.py'],
  java: ['java', 'Main.java'],
}[client]
const flags = process.argv.slice(2)
const invoke = flags.at(-1) === '--call'
if (invoke) flags.pop()
const needsSHA = selector.startsWith('github:') && !selector.includes('#')
if (
  flags[0] !== '--trust' ||
  flags.length !== (needsSHA ? 2 : 1) ||
  (needsSHA && !/^[a-f0-9]{40}$/i.test(flags[1])) ||
  (invoke && !tool)
) {
  throw Error(
    'Review the plugin first. Use --trust, a full SHA for unpinned GitHub, and --call only for a configured tool.',
  )
}

const report = {
  schema: 'dsh-compat/1',
  checkedAt: new Date().toISOString(),
  sdk,
  client,
  node: process.version,
  selector: needsSHA ? selector + '#' + flags[1].toLowerCase() : selector,
  tools: [],
  contextChecked: false,
  tool: invoke ? tool : null,
  stages: { install: 'skip', discovery: 'skip', call: 'skip' },
}
function execute(command, args) {
  return JSON.parse(
    execFileSync(command, args, {
      cwd: import.meta.dirname,
      encoding: 'utf8',
      timeout: 300000,
      maxBuffer: 4194304,
      stdio: ['ignore', 'pipe', 'inherit'],
      shell: false,
    }),
  )
}

let stage = 'install'
try {
  const installed = execute(process.execPath, ['app.mjs', 'setup', ...flags])
  if (
    installed.dryRun !== false ||
    installed.selector !== report.selector ||
    (contextIncludes && !installed.contextChecked)
  )
    throw Error()
  report.contextChecked = installed.contextChecked
  report.stages.install = 'pass'

  stage = 'discovery'
  const tools = execute(exe, [...prefix, 'tools'])
  if (!Array.isArray(tools) || tools.some((t) => !t.inputSchema || !t.name)) throw Error()
  report.tools = tools.map((t) => t.name).sort()
  if (
    !isDeepStrictEqual(report.tools, [...installed.tools].sort()) ||
    (!report.tools.length && !report.contextChecked) ||
    (invoke && !report.tools.includes(tool))
  )
    throw Error()
  report.stages.discovery = 'pass'

  if (invoke) {
    stage = 'call'
    const expected = read('expected.json')
    const input = read('args.json')
    const actual = execute(exe, [...prefix, 'call', tool, 'args.json'])
    if (actual.tool !== tool || typeof actual.text !== 'string') throw Error()
    console.log(actual.text)
    report.stages.call = 'executed'
    if (
      expected &&
      expected.selector === report.selector &&
      expected.tool === tool &&
      isDeepStrictEqual(expected.args, input) &&
      typeof expected.text === 'string'
    ) {
      if (actual.text !== expected.text) throw Error()
      report.stages.call = 'pass'
    }
  }
} catch {
  report.stages[stage] = 'fail'
  console.error('Check failed at ' + stage + '. Inspect the source, dependencies and local inputs.')
  process.exitCode = 1
} finally {
  const summary = JSON.stringify(report, null, 2)
  writeFileSync(new URL('compatibility.json', import.meta.url), summary + '\n')
  console.log(summary)
}
