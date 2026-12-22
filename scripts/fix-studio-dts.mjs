// Rewrite core type references that TypeScript emits as relative paths from the
// studio build output into the core package's public internal entry points.
// Without this, `studio/dist/**/*.d.ts` would point at `../../../dist/*.js`,
// which does not exist once the studio package is installed from npm.
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(root, 'studio', 'dist')

function rewrite(source) {
  return source
    .replaceAll('../../../dist/index.js', '@yuhangwu97/dsh-app-sdk')
    .replace(/\.\.\/\.\.\/\.\.\/dist\/([^'"]+)/g, '@yuhangwu97/dsh-app-sdk/internal/$1')
}

let changed = 0
async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      await walk(full)
    } else if (entry.name.endsWith('.d.ts')) {
      const before = await readFile(full, 'utf8')
      const after = rewrite(before)
      if (after !== before) {
        await writeFile(full, after)
        changed += 1
      }
    }
  }
}

await walk(dist)
if (changed > 0) console.log('studio:dts rewrite', changed)
