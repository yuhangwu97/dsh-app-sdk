// Pass this file explicitly to dsh-app dev. Keep credentials in the server process.
import { createApp } from '@yuhangwu97/dsh-app-sdk/app'
const session = 'local-demo'
const app = await createApp({
  tenant: 'demo',
  authenticate: key => key === session ? { tenant: 'demo', user: 'lin' } : null,
  model: { script: () => '本地模块已接入调试器。' },
})
export default { app, session }
