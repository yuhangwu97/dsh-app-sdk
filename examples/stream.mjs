// Offline by default. USE_DEEPSEEK=1 sends the fixed public prompt to a paid provider.
import { createApp } from '@yuhangwu97/dsh-app-sdk/app'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const live = process.env.USE_DEEPSEEK === '1'
const apiKey = process.env.DEEPSEEK_API_KEY ?? ''
if (live && !apiKey?.trim()) throw Error('Set DEEPSEEK_API_KEY on the server')

const app = await createApp({
  tenant: 'demo',
  authenticate: session => session === 'local-demo' ? { tenant: 'demo', user: 'reader' } : null,
  model: live ? { apiKey } : { script: scripted('春风推开窗，桃花落在书页上。') },
  publicText: true, // Only for prompts whose unverified output can be displayed immediately.
  maxTokens: 512,
  maxModelCalls: 1,
})

const prompt = '请写两句关于春天的短诗。'
if (process.argv.includes('--text')) {
  for await (const text of app.streamText('local-demo', prompt)) {
    process.stdout.write(text)
  }
  process.stdout.write('\n')
} else {
  for await (const event of app.stream('local-demo', prompt)) {
    console.log(JSON.stringify(event))
    if (event.type === 'run.error') process.exitCode = 1
  }
}
