import { build } from 'esbuild'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('.', import.meta.url)))
const read = (name) => readFile(name, 'utf8')
const core = process.argv.includes('--core')
await mkdir('dist', { recursive: true })
const license = (await Promise.all([read('../../LICENSE'), read('node_modules/zod/LICENSE')])).join(
  '\n',
)
const options = {
  bundle: true,
  minify: true,
  charset: 'utf8',
  legalComments: 'none',
  nodePaths: [resolve('node_modules')],
  alias: { zod: resolve('node_modules/zod') },
  banner: { js: '/*!\n' + license + '\n*/' },
}
for (const [name, out] of [
  ['engine', 'engine'],
  ['cli', 'check'],
]) {
  if (core && !existsSync(name + '.ts')) continue
  await build({
    ...options,
    entryPoints: [name + '.ts'],
    outfile: 'dist/' + out + '.mjs',
    platform: 'node',
    format: 'esm',
    target: 'node22',
  })
}
if (!core) {
  const bundle = await build({
    ...options,
    entryPoints: ['ui.js'],
    write: false,
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
  })
  const js = bundle.outputFiles[0].text.replace(/\r\n?/g, '\n')
  const css = (await read('style.css')).replace(/\r\n?/g, '\n')
  const digest = (s) => createHash('sha256').update(s).digest('base64')
  if (/<\/script/i.test(js) || /<\/style/i.test(css)) throw Error('Unexpected closing tag')
  // Strip template indentation so hashes match the exact inline content on disk.
  const page = (await read('index.html'))
    .replace('JS_HASH', digest(js))
    .replace('CSS_HASH', digest(css))
    .replace(/<style>\s*\/\*STYLE\*\/\s*<\/style>/, () => '<style>' + css + '</style>')
    .replace(/<script>\s*\/\*SCRIPT\*\/\s*<\/script>/, () => '<script>' + js + '</script>')
  await writeFile('dist/knowledge-check.html', page)
}
