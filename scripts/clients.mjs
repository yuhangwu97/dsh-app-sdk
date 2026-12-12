// Run this from a checkout with the Go and Python toolchains on PATH.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { startDemoServer } from '../examples/server.mjs'

const env = {
  ...process.env,
  PYTHONDONTWRITEBYTECODE: '1',
  PYTHONPATH: resolve('clients/python'),
  GOWORK: 'off',
}
async function run(bin, args, cwd) {
  const proc = spawn(bin, args, { cwd, env, stdio: 'inherit' })
  const [code] = await once(proc, 'close')
  if (code !== 0) throw Error(bin + ' ' + args.join(' ') + ' failed')
}
await run('go', ['test', './...'], 'clients/go')
await run('python3', ['-m', 'unittest', 'discover', '-s', 'tests'], 'clients/python')
const server = await startDemoServer({ port: 0, plugins: true, editing: true })
try {
  env.DSH_APP_URL = 'http://127.0.0.1:' + server.address().port
  env.DSH_APP_SESSION = 'demo-session'
  await run('go', ['run', './examples/support'], 'clients/go')
  await run('python3', ['examples/support.py'], 'clients/python')
  env.DSH_APP_SESSION = 'demo-editor'
  await run('go', ['run', './examples/workflow'], 'clients/go')
  await run('python3', ['examples/workflow.py'], 'clients/python')
} finally {
  server.close()
  server.closeAllConnections()
}
