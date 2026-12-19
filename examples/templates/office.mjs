// Replace the local demo with your authenticated business gateway and model.
import { createApp, memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/app'
import { startOfficeDemo } from './office-demo.mjs'

const demo = await startOfficeDemo()
let app
try {
  app = await createApp({
    preset: 'office', name: 'travel', tenant: 'shop',
    authenticate: demo.authenticate, model: demo.model,
    business: demo.business, storage: memoryCheckpointStore(),
  })
  await demo.run(app)
} finally {
  await app?.close()
  await demo.close()
}
