import { createAgent, workflow, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'
const toolSpec = tool({
  name: 'read_course',
  description: 'Return lesson count',
  input: z.object({ id: z.string() }),
  output: z.number(),
  authorize: (p, args) => p.user === args.id,
  execute: ({ id }) => id.length,
})
const bot = createAgent({ tools: [toolSpec], model: { script: scripted('ok') } })
const flow = workflow<string>()
  .step((s) => s.length)
  .step((n) => n.toFixed(0))
const p: Promise<string> = flow.run('123', { tenant: 'one', user: 'user' })
void bot
void p
// @ts-expect-error A numeric input must not be accepted.
flow.run(13, { tenant: 'one', user: 'user' })
