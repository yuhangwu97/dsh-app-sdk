// Local scripted inference only. These synthetic counts and prices are for testing.
import { createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'
import { createTenantUsageMonitor } from '@yuhangwu97/dsh-app-sdk/governance'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const monitor = createTenantUsageMonitor({
  rates: { inputPerMillion: 2, outputPerMillion: 4 },
  thresholds: { totalTokens: 20, failed: 1, unpricedCalls: 1 },
  onAlert: (alert) => console.log('threshold reached', alert),
})
const gateway = createTenantGateway({
  authenticate: (session) => session === 'demo' ? { tenant: 'shop', user: 'reader' } : null,
  tenants: [{
    tenant: 'shop',
    agent: { model: { script: scripted('ok') }, onTrace: monitor.onTrace },
  }],
})
await gateway.run('demo', 'first request')
await gateway.run('demo', 'second request')
console.log('completed window', monitor.drain())
