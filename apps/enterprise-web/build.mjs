import { build } from 'esbuild'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

await build({
  absWorkingDir: fileURLToPath(new URL('.', import.meta.url)),
  entryPoints: ['workbench.jsx'],
  outfile: 'workbench.js',
  bundle: true,
  minify: true,
  format: 'esm',
  jsx: 'automatic',
  target: 'es2022',
  define: {
    'process.env.NODE_ENV': '"production"',
    'process.env.DSH_CLIENT_TITLE': '"DSH · 企业工作台"',
  },
})

// The standalone workbench scaffold has no admin console. In an SDK build,
// ship a lazy browser parser so YAML and JSON follow the same local-only path.
const yaml = fileURLToPath(new URL('../console/http-yaml.js', import.meta.url))
if (existsSync(yaml)) await build({
  entryPoints: [yaml], outfile: fileURLToPath(new URL('../../dist/http-yaml.js', import.meta.url)),
  bundle: true, minify: true, format: 'esm', target: 'es2022',
})
