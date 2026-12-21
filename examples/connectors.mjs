// Uses a local stand-in for the enterprise service. No network or credentials.
import assert from 'node:assert/strict'
import { z } from '@yuhangwu97/dsh-app-sdk'
import { readConnector } from '@yuhangwu97/dsh-app-sdk/connectors'

const principal = { tenant: 'shop', user: 'kai' }
const context = { principal, signal: new AbortController().signal }
let active = true
const claim = readConnector({
  tenant: 'shop',
  name: 'claim_state',
  description: 'Find the current state of one claim by ID',
  authorize: (who, id) => active && who.user === 'kai' && id === 'A41',
  output: z.object({ state: z.enum(['submitted', 'paid']) }),
  read: () => ({ state: 'submitted', bankAccount: 'must stay private' }),
})

const result = JSON.parse(await claim.invoke({ id: 'A41' }, context))
assert.deepEqual(result, { state: 'submitted' })
active = false
await assert.rejects(claim.invoke({ id: 'A41' }, context), { code: 'DENIED' })
console.log({ result, revokedReaderDenied: true })
