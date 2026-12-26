# Add search to a backend

Give an existing product a read-only search endpoint. Lin can read the return policy. Kai can search but cannot see the policy. This example needs no model, database or UI. For the full UI, start with the [workbench](quickstart.md).

## 1. Install in an empty directory

Use Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+) and npm. Skip the first command in an existing project. For offline archives and SHA-256 checksums, see [distribution](distribution.md).

```sh
npm init -y
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.14.0
```

## 2. Save the server

Create `server.mjs` in the same directory. The two public session identifiers are for this loopback example only. Never deploy them.

```js
import { createServer } from 'node:http'
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { createHttpHandler, createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'

const sessions = new Map([
  ['local-lin', { tenant: 'shop', user: 'lin' }],
  ['local-kai', { tenant: 'shop', user: 'kai' }],
])
const knowledge = markdownKnowledge()
await knowledge.upsert({
  tenant: 'shop', id: 'returns', revision: 'r1',
  readers: ['lin'], markdown: '# Returns\nReturn items within 7 days.',
})
const gateway = createTenantGateway({
  authenticate: token => sessions.get(token) ?? null,
  tenants: [{
    tenant: 'shop', agent: {}, knowledge,
    authorizeOperation: (_, operation) => operation === 'search',
  }],
})
const handler = createHttpHandler(gateway, { healthChecks: {} })
createServer(handler).listen(8790, '127.0.0.1', () => {
  console.log('http://127.0.0.1:8790')
})
```

Run `node server.mjs` and leave it running. The server uses a different port from the workbench. Press Ctrl+C to stop it and discard the in-memory index.

## 3. Check the same policy as two different readers

In another Bash or zsh terminal, send the following request. The server owns tenant, user and document grants.

```sh
curl -i http://127.0.0.1:8790/v1/search \
  -H 'Authorization: Bearer local-lin' \
  -H 'Content-Type: application/json' \
  -d '{"query":"returns","limit":3}'
```

| Change | Expected response | Meaning |
| --- | --- | --- |
| None | 200, a passage with `returns#p1`, `r1` and `7 days` | Display the ID and revision alongside the passage |
| Replace `local-lin` with `local-kai` | 200 and `[]` | The caller can search but has no visible match |
| Remove the Authorization header | 401, `UNAUTHORIZED` | Missing credentials |
| Use `unknown` as the token | 403, `DENIED` | The host rejected the session |
| Add `"tenant":"shop"` to the JSON | 400, `INVALID_INPUT` | Identity fields are not accepted |

For unexpected empty results, check case-sensitive reader IDs and query terms. See the [HTTP contract](http.md) for headers and streaming.

## 4. Replace the local dependencies

| Example | Production integration | Verify |
| --- | --- | --- |
| `sessions.get` | Check [enterprise sessions](enterprise-identity.md) for tenant and user, including expiry and revocation | Revoke one account, then request again |
| `knowledge` | Read [existing datasets](rag.md) or [sync documents](sync.md) with reader grants | Confirm visible, hidden and withdrawn documents |
| `authorizeOperation` | Grant each additional operation separately | Try a configured, unauthorized operation with a read-only account |
| `createServer` | Preserve the full path and raw request stream in your existing server | Check JSON responses, timeouts, disconnects and [SSE](http.md) through the proxy |

Use this gateway from [Go](../clients/go/README.md) or [Python](../clients/python/README.md) (or call both SDKs in-process). Before processing real data, configure HTTPS, rate limits, log redaction and [worker isolation](enterprise.md).
