import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const checkRelease = resolve('scripts/check-release.py')
const python = spawnSync('python3', ['--version'], { encoding: 'utf8' })

const verifyScript = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location('check_release', sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
results = []
for name, package, expected in json.loads(sys.stdin.read()):
    try:
        mod.verify_exports(package, {key: None for key in expected}, 'TEST')
        results.append([name, 'PASS', ''])
    except SystemExit as error:
        results.append([name, 'FAIL', str(error)])
print(json.dumps(results))
`

function runVerifyExports(cases) {
  const proc = spawnSync('python3', ['-c', verifyScript, checkRelease], {
    input: JSON.stringify(cases),
    encoding: 'utf8',
  })
  assert.equal(proc.status, 0, proc.stderr)
  return Object.fromEntries(JSON.parse(proc.stdout).map(([name, status, message]) => [name, { status, message }]))
}

const wildcard = {
  './internal/*.js': { import: './dist/*.js', types: './dist/*.d.ts' },
}
const wildcardPayload = [
  'package/dist/a.js',
  'package/dist/a.d.ts',
  'package/dist/sub/b.js',
  'package/dist/sub/b.d.ts',
  'package/package.json',
]

test('check-release wildcard exports validate concrete targets and import/types mapping', { skip: python.status !== 0 && 'python3 not available' }, () => {
  const results = runVerifyExports([
    ['valid-wildcard', { exports: wildcard }, wildcardPayload],
    [
      'valid-explicit',
      {
        exports: {
          '.': { import: './dist/index.js', types: './dist/index.d.ts' },
          './package.json': './package.json',
        },
      },
      ['package/dist/index.js', 'package/dist/index.d.ts', 'package/package.json'],
    ],
    ['missing-suffix', { exports: wildcard }, ['package/dist/a.d.ts', 'package/dist/sub/b.d.ts']],
    ['missing-types', { exports: wildcard }, ['package/dist/a.js', 'package/dist/sub/b.js', 'package/dist/a.d.ts']],
    ['missing-import', { exports: wildcard }, ['package/dist/a.js', 'package/dist/a.d.ts', 'package/dist/sub/b.d.ts']],
    [
      'multiple-stars',
      { exports: { './internal/*.js': { import: './dist/*/*.js', types: './dist/*/*.d.ts' } } },
      wildcardPayload,
    ],
    [
      'specifier-without-star',
      { exports: { './internal/x.js': { import: './dist/*.js', types: './dist/*.d.ts' } } },
      wildcardPayload,
    ],
    [
      'no-matching-files',
      { exports: { './internal/*.js': { import: './dist/*.mjs', types: './dist/*.d.mts' } } },
      wildcardPayload,
    ],
  ])
  assert.equal(results['valid-wildcard'].status, 'PASS')
  assert.equal(results['valid-explicit'].status, 'PASS')
  assert.match(results['missing-suffix'].message, /Missing import files for wildcard export TEST \.\/internal\/\*\.js: \.\/dist\/\*\.js/)
  assert.match(results['missing-types'].message, /Missing types target for wildcard export TEST .*concrete dist\/sub\/b\.d\.ts/)
  assert.match(results['missing-import'].message, /Missing import target for wildcard export TEST .*concrete dist\/sub\/b\.js/)
  assert.match(results['multiple-stars'].message, /Invalid wildcard types export for TEST/)
  assert.match(results['specifier-without-star'].message, /Invalid wildcard types export for TEST/)
  assert.match(results['no-matching-files'].message, /Missing types files for wildcard export TEST/)
})

test('check-release accepts the current explicit package exports', { skip: python.status !== 0 && 'python3 not available' }, () => {
  const packed = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    encoding: 'utf8',
  })
  assert.equal(packed.status, 0, packed.stderr)
  const start = packed.stdout.indexOf('[')
  const end = packed.stdout.lastIndexOf(']')
  const expected = JSON.parse(packed.stdout.slice(start, end + 1))[0].files.map((entry) => 'package/' + entry.path)
  const packageJson = JSON.parse(readFileSync('package.json', 'utf8'))
  assert.equal(Object.keys(packageJson.exports).filter((key) => key.includes('*')).length, 0)
  const results = runVerifyExports([['current-package', { exports: packageJson.exports }, expected]])
  assert.equal(results['current-package'].status, 'PASS', results['current-package'].message)
})
