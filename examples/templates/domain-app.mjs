// This file is the generated app.mjs. Only serve mode accesses your host adapter.
import { createApp, defineConnector, hr, finance, inventory, procurement, sales, service } from '@yuhangwu97/dsh-app-sdk/app'
import settings from './agent.config.json' with { type: 'json' }

const feature = { hr, finance, inventory, procurement, sales, service }[settings.domain]
const serve = process.argv.includes('--serve')
const demo = serve ? undefined : (await import('./domain-demo.mjs')).createDemo()
const host = demo ?? (await import('./host.mjs')).default
const connector = host.connector ?? defineConnector({ ...host.gateway, operations: settings.operations })

const app = await createApp({
  ...host.app, preset: 'office', name: settings.name,
  features: [feature({ connector, operations: Object.keys(settings.operations) })],
})

if (serve) {
  const server = await app.listen(Number(process.env.PORT ?? 4321))
  console.log('http://127.0.0.1:' + server.address().port)
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => app.close())
} else {
  try { await demo.run(app) }
  finally { await app.close() }
}
