// Rewrite core type references that TypeScript emits as relative paths from the
// studio build output into the core package's explicit Studio bridge entries.
// Without this, `studio/dist/**/*.d.ts` would point at `../../../dist/*.js`,
// which does not exist once the studio package is installed from npm.
//
// The bridge is an explicit whitelist in the core package.json exports
// (`./internal/<path>.js`). A rewrite target that is not whitelisted fails the
// build instead of silently emitting an unimportable specifier.
import { existsSync } from 'node:fs'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(root, 'studio', 'dist')
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))

/** Explicit Studio bridge whitelist: `internal/<path>.js` → `./dist/<path>.js|.d.ts`. */
const bridge = new Map()
for (const [specifier, entry] of Object.entries(pkg.exports ?? {})) {
  if (!specifier.startsWith('./internal/')) continue
  if (specifier.includes('*') || typeof entry !== 'object' || entry === null) {
    throw new Error(`Internal exports must be explicit entries, got ${specifier}`)
  }
  const rest = specifier.slice('./internal/'.length)
  if (
    entry.import !== './dist/' + rest ||
    entry.types !== './dist/' + rest.replace(/\.js$/, '.d.ts')
  ) {
    throw new Error(`Unexpected targets for internal export ${specifier}`)
  }
  if (
    !existsSync(join(root, 'dist', rest)) ||
    !existsSync(join(root, 'dist', rest.replace(/\.js$/, '.d.ts')))
  ) {
    throw new Error(`Missing built core target for ${specifier}`)
  }
  bridge.set(rest, specifier)
}

function rewrite(source) {
  return source
    .replaceAll('../../../dist/index.js', '@yuhangwu97/dsh-app-sdk')
    .replace(/\.\.\/\.\.\/\.\.\/dist\/([^'"]+)/g, (_match, rest) => {
      if (!bridge.has(rest)) {
        throw new Error(
          `studio d.ts references ../../../dist/${rest}, but ./internal/${rest} is not in the explicit Studio bridge whitelist (core package.json exports)`,
        )
      }
      return '@yuhangwu97/dsh-app-sdk/internal/' + rest
    })
}

const internalUse = /@yuhangwu97\/dsh-app-sdk\/internal\/([A-Za-z0-9_./-]+\.js)/g
let changed = 0
const unresolved = []
const unlisted = []
async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      await walk(full)
      continue
    }
    if (!entry.name.endsWith('.d.ts') && !entry.name.endsWith('.js')) continue
    let source = await readFile(full, 'utf8')
    if (entry.name.endsWith('.d.ts')) {
      const after = rewrite(source)
      if (after !== source) {
        await writeFile(full, after)
        source = after
        changed += 1
      }
      if (/\.\.\/\.\.\/\.\.\/dist\//.test(source)) unresolved.push(full)
    }
    for (const match of source.matchAll(internalUse)) {
      if (!bridge.has(match[1])) unlisted.push(relative(root, full) + ' → ' + match[0])
    }
  }
}

await walk(dist)
if (unresolved.length) {
  throw new Error(
    'studio d.ts still contains unrewritten core dist references: ' +
      unresolved.map((file) => file.slice(root.length + 1)).join(', '),
  )
}
if (unlisted.length) {
  throw new Error(
    'studio uses core internals that are not in the explicit Studio bridge whitelist: ' +
      unlisted.join(', '),
  )
}
if (changed > 0) console.log('studio:dts rewrite', changed)
console.log(`studio:dts bridge ${bridge.size} entries verified`)
