import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

const local = (file) => fileURLToPath(new URL(file, import.meta.url))

export async function buildDemo(outFile) {
  await build({
    entryPoints: [local('./demo.ts')],
    outfile: outFile,
    platform: 'browser',
    target: 'es2022',
    format: 'esm',
    bundle: true,
    minify: true,
    alias: {
      zod: local('./node_modules/zod/index.js'),
      'node:timers/promises': local('./timers.ts'),
    },
  })
}
