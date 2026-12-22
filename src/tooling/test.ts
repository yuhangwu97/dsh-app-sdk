/**
 * `dsh-app test [pattern] [--json]` — discover agent tests under the working
 * directory and run them with Node's built-in test runner.
 *
 * Discovery looks for `**\/*.agent.test.{mjs,js,ts}` while skipping
 * `node_modules`, `dist`, `.git` and hidden entries. An optional pattern is a
 * plain substring of the relative path, or a simple glob (`*`, `**`, `?`)
 * matched against the relative POSIX path or the file name.
 *
 * The child runner's output is streamed to stderr so stdout always carries
 * exactly one JSON result, matching the rest of the CLI. The child inherits
 * the environment (no model keys are needed for offline tests).
 */
import { spawn } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { AppError } from '../contracts/errors.js'

export const TEST_USAGE = 'Usage: dsh-app test [pattern] [--json]'

const SUFFIXES = ['.agent.test.mjs', '.agent.test.js', '.agent.test.ts']
const SKIP_DIRECTORIES = new Set(['node_modules', 'dist', '.git'])
const MAX_FILES = 500
const MAX_DEPTH = 32

function globSource(pattern: string): string {
  let source = ''
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index]
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        if (pattern[index + 2] === '/') {
          source += '(?:.*/)?'
          index += 2
        } else {
          source += '.*'
          index += 1
        }
      } else source += '[^/]*'
    } else if (char === '?') source += '[^/]'
    else source += char.replace(/[|\\{}()[\]^$+*?.-]/g, '\\$&')
  }
  return source
}

function matcher(pattern: string): (relativePath: string, name: string) => boolean {
  if (!/[*?[]/.test(pattern)) return relativePath => relativePath.includes(pattern)
  const regex = new RegExp('^' + globSource(pattern) + '$')
  return (relativePath, name) => regex.test(relativePath) || regex.test(name)
}

async function discover(root: string, pattern: string | undefined): Promise<string[]> {
  const matches: string[] = []
  const accept = pattern === undefined ? () => true : matcher(pattern)
  let overflow = false
  async function walk(directory: string, depth: number) {
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      if (overflow) return
      if (entry.name.startsWith('.')) continue
      const full = join(directory, entry.name)
      if (entry.isDirectory()) {
        if (!SKIP_DIRECTORIES.has(entry.name) && depth < MAX_DEPTH) await walk(full, depth + 1)
        continue
      }
      if (!entry.isFile() || !SUFFIXES.some(suffix => entry.name.endsWith(suffix))) continue
      const relativePath = relative(root, full).split(sep).join('/')
      if (!accept(relativePath, entry.name)) continue
      if (matches.length >= MAX_FILES) {
        overflow = true
        return
      }
      matches.push(full)
    }
  }
  await walk(root, 0)
  if (overflow) return invalid(moreThan())
  return matches.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

function moreThan(): string {
  return 'More than ' + MAX_FILES + ' agent test files matched; narrow the pattern'
}

function invalid(detail: string): never {
  throw new AppError('INVALID_INPUT', detail)
}

export async function testCommand(args: string[]): Promise<object | undefined> {
  if (args.length > 1 || args.some(arg => !arg.trim() || arg.startsWith('-'))) invalid(TEST_USAGE)
  const pattern = args[0]
  const root = process.cwd()
  const files = await discover(root, pattern)
  if (!files.length) {
    const suffix = '*.agent.test.{mjs,js,ts}'
    if (pattern !== undefined) {
      process.stderr.write('No ' + suffix + ' files matched ' + JSON.stringify(pattern) + '.\n')
      process.exitCode = 1
      return {
        files: 0,
        ok: false,
        pattern,
        hint: 'Name tests <name>.agent.test.mjs or pass a broader pattern',
      }
    }
    process.stderr.write('No ' + suffix + ' files found under ' + root + '.\n')
    return {
      files: 0,
      ok: true,
      hint: 'Name agent tests <name>.agent.test.mjs to run them with dsh-app test',
    }
  }
  process.stderr.write('Running ' + files.length + ' agent test file(s) with node --test\n')
  // A test runner that invoked this command exports its own context; the inner
  // runner must start fresh or Node treats it as a test child instead of a runner.
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  delete env.NODE_TEST_WORKER_ID
  const child = spawn(process.execPath, ['--test', '--test-reporter=spec', ...files], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', chunk => process.stderr.write(chunk))
  child.stderr.on('data', chunk => process.stderr.write(chunk))
  const { code, signal } = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolveClose, reject) => {
      child.once('error', () => reject(new AppError('RUNTIME_FAILED', 'Could not start the Node test runner')))
      child.once('close', (code, signal) => resolveClose({ code, signal }))
    },
  )
  const ok = code === 0 && signal === null
  if (!ok) process.exitCode = code && code > 0 ? code : 1
  process.stderr.write(
    'Agent tests ' + (ok ? 'passed' : 'failed') + ': ' + files.length + ' file(s)' +
    (signal ? ' (terminated by ' + signal + ')' : '') + '\n',
  )
  return {
    files: files.length,
    ok,
    ...(pattern !== undefined && { pattern }),
    ...(!ok && {
      hint: 'Read the test output above, fix the failing agent test(s) and run dsh-app test again',
    }),
  }
}
