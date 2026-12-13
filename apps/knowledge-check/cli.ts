import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { evaluate, evaluateTrace } from './engine.ts'

const maxBytes = 4 * 1024 * 1024
const help = `Usage: node check.mjs [--json] [--trace <trace.json>] <workspace.json>
       node check.mjs --help

Check a local workspace without sending data. Use UTF-8 JSON, up to 4 MiB per file.
By default the built-in search runs against the workspace documents.
--trace scores an existing ranking instead. A missing or invalid trace is an error.
A trace with one case looks like this
{"version":1,"k":2,"rows":[{"id":"case-1","hits":["doc-1"]}]}
Match the workspace k and provide exactly one row per case with at most k hits.
Only totals and failing case numbers are printed, starting at case 1.
Use --json for machine-readable output, including input errors.

Exit codes
  0  All cases passed, or help requested
  1  At least one case failed
  2  Invalid arguments, unreadable or invalid input, or no cases`

async function readJson(path: string): Promise<unknown> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > maxBytes) throw new Error()
    // Also bound bytes read if the file grows between stat and read.
    const bytes = Buffer.alloc(maxBytes + 1)
    let n = 0
    while (n <= maxBytes) {
      const { bytesRead } = await file.read(bytes, n, bytes.length - n, null)
      if (!bytesRead) break
      n += bytesRead
    }
    if (n > maxBytes) throw new Error()
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, n)))
  } finally {
    await file.close()
  }
}

function parse(args: string[]) {
  let workspace: string | undefined
  let trace: string | undefined
  let json = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--json' && !json) json = true
    else if (arg === '--trace' && trace === undefined) {
      trace = args[++i]
      if (!trace || trace.startsWith('-')) return
    } else if (arg && !arg.startsWith('-') && !workspace) workspace = arg
    else return
  }
  if (workspace) return { workspace, trace }
}

async function main(args: string[]) {
  if (args.length === 1 && ['-h', '--help'].includes(args[0])) {
    console.log(help)
    return 0
  }
  const json = args.includes('--json')
  const fail = (error: string, message: string) => {
    if (json) console.log(JSON.stringify({ error }))
    else console.error(message)
    return 2
  }
  const paths = parse(args)
  if (!paths) return fail('INVALID_ARGUMENTS', 'Invalid arguments. Run with --help for usage.')

  try {
    const workspace = await readJson(paths.workspace)
    const { passed, total, missed, unexpected, leaks, rows } =
      paths.trace !== undefined
        ? await evaluateTrace(workspace, await readJson(paths.trace))
        : await evaluate(workspace)
    if (total === 0) return fail('NO_CASES', 'Add at least one case to the workspace.')

    // Do not serialize engine rows, identifiers, hit text or exception messages in CI.
    const failures = rows.flatMap(({ status }, index) =>
      status === 'pass' ? [] : [{ caseNumber: index + 1, status }],
    )
    if (json) {
      console.log(JSON.stringify({ passed, total, missed, unexpected, leaks, failures }))
    } else {
      console.log(
        `Passed ${passed}/${total} | Missed ${missed} | Unexpected ${unexpected} | Leaks ${leaks}`,
      )
      for (const { caseNumber, status } of failures) console.log(`Case ${caseNumber} ${status}`)
    }
    return passed === total ? 0 : 1
  } catch {
    if (paths.trace !== undefined) {
      return fail('INVALID_WORKSPACE_OR_TRACE', 'Cannot read or validate workspace or trace.')
    }
    return fail(
      'INVALID_WORKSPACE',
      'Cannot read or validate workspace. Run with --help for requirements.',
    )
  }
}

process.exitCode = await main(process.argv.slice(2))
