// Copy this file beside the installed client tarball. Start examples/app-server.mjs first.
import { createClient } from '@yuhangwu97/dsh-app-client'

const client = createClient({
  mode: 'app',
  baseURL: 'http://127.0.0.1:4319',
  token: () => 'demo', // Synthetic loopback session only.
})

const question = '签收后几天可以申请退货？'
if (process.argv.includes('--json')) {
  console.log(await client.run(question))
} else {
  for await (const event of client.stream(question)) {
    if (event.type === 'run.error') {
      console.error(event.code)
      process.exitCode = 1
    } else if (event.type === 'approval.required') {
      console.log(event.type, event.result.runId)
    } else if (event.type === 'run.finish') {
      console.log(event.type, event.result.text)
    } else {
      console.log(event.type)
    }
  }
}
