# Signed webhooks

Trigger a published application from a business event or notify an operations system after an invocation. Each direction is optional. Outbound messages contain run metadata only. Inputs, model responses, membership details and secrets stay private.

## Inspect a receipt

In [local Studio](studio.md), open Webhook 集成 as administrator. Click 发送测试, wait two seconds and click 刷新回执. A 204 response means the in-process receiver verified the signature. Neither local demo contacts a remote service. Publish an app with ID `summary`, run it directly or from a [schedule](schedules.md), then match the request ID to the run history. Pausing or inspecting a [checkpoint](recovery.md) does not send a success event.

Click an underlined request ID to open the corresponding release and node trace. A ping never invokes an app.

![Webhook delivery receipts](assets/studio-webhooks.png)

## Configure endpoints

In the [enterprise deployment](studio-deploy.md), add a top-level `webhooks` object to the protected `.studio/sessions.json`. Use actual secret values there. JSON does not expand environment variables. Check the inbound member against `sso.app.users` and `grants`. In a custom service, reuse the tenant store, Studio adapters, authentication and permission callbacks. Mount the handler on the employee origin.

```js
import { createEnterpriseConsole, createPublishedAppHandler } from '@yuhangwu97/dsh-app-sdk/tooling'

const webhooks = {
  sources: [{
    id: 'orders', name: 'Orders', app: 'summary', user: 'yan',
    secret: process.env.ORDER_SIGNING_KEY,
  }],
  targets: [{
    id: 'notify', name: 'Operations', app: 'summary',
    url: 'https://ops.example.com/events', secret: process.env.OPS_SIGNING_KEY,
  }],
}
const instance = createEnterpriseConsole({ tenant: 'east', store, studio, webhooks })
const handler = createPublishedAppHandler({
  tenants: [instance], origin: 'https://apps.example.com', authenticate, allow,
})
const stop = instance.startWebhooks(error => console.error(error.code))
```

- Configure up to 20 sources and 20 targets per tenant. Choose unique endpoint IDs across both lists. Generate independent secrets for each tenant and endpoint, e.g. `openssl rand -hex 32`. Use 32–256 printable ASCII characters without spaces.
- Only trusted operators should set HTTPS destinations. Restrict network egress and DNS resolution. Never construct URLs from caller input. The dispatcher refuses redirects. The UI shows endpoint names, IDs, apps and bound members.
- Call `await stop()` before shutdown. The generated host starts both workers with `host.startWorkers()`. Its deployment script handles this automatically. Replicas must share tenant storage and consistent settings.

## signStudioWebhook

Send `POST /api/webhooks/:tenant/:source` to the employee service without a bearer token. Persist one event ID per business event before sending it. Send the exact signed body.

```js
import { signStudioWebhook } from '@yuhangwu97/dsh-app-sdk/tooling'
import { randomUUID } from 'node:crypto'

const event = randomUUID()
const body = JSON.stringify({ input: 'Order 457 arrived on Friday.' })
const headers = signStudioWebhook(process.env.ORDER_SIGNING_KEY, {
  tenant: 'east', endpoint: 'orders', event, body,
})
const result = await fetch('https://apps.example.com/api/webhooks/east/orders', {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers },
  body, redirect: 'error', signal: AbortSignal.timeout(65000),
})
console.log(result.status, await result.json())
```

Send Unix seconds in `x-dsh-time`, an ID matching `^[A-Za-z0-9_-]{1,64}$` in `x-dsh-event`, and the signature in `x-dsh-signature`. For other languages join `v1`, tenant, endpoint ID, event ID, timestamp and the raw UTF-8 body with single LF separators. Do not append a newline. Compute HMAC-SHA256 using the UTF-8 secret and prefix the lowercase hex digest with `v1=`. Synchronize clocks within 300 seconds.

## console.receiveWebhook

The built-in employee handler calls `instance.receiveWebhook(source, headers, rawBody, allow, signal)`. Custom handlers must reject duplicate signature headers, compressed bodies and invalid UTF-8. The body accepts only `{"input":"..."}` up to 64 KiB, with 1–2000 characters after trimming. The source fixes the app and member. Every step rechecks tenant, active membership, release, source status and host permissions.

| Response | Action |
| --- | --- |
| 200 | Look up `{requestId, revision}` in run history. Review steps still require approval |
| 400 / 413 / 415 | Check body, size and JSON content type |
| 403 | Check signature, timestamp, endpoint and entitlement |
| 409 | Duplicate or conflicting write. Inspect the original run |
| 429 / 5xx / timeout | Check capacity, upstream receipts and history before scheduling further work |

A verified event ID is reserved before input parsing and business execution. Each source holds up to 512 IDs for about 610 seconds, rejecting excess events. Keep durable business deduplication beyond this short replay window. To reconcile a lost response, prefix the first 48 lowercase hex digits of `SHA256(JSON.stringify([tenant, source, event]))` with `wh_`.

## verifyStudioWebhook

Verify the original UTF-8 string before parsing JSON. Supply the three lowercase headers, one value each, and the expected tenant and endpoint from configuration. Deduplicate by tenant, endpoint and event ID in durable storage. Return 2xx only after accepting the event.

```js
import { verifyStudioWebhook } from '@yuhangwu97/dsh-app-sdk/tooling'

function receive(rawBody, headers) {
  const valid = verifyStudioWebhook(process.env.OPS_SIGNING_KEY, {
    tenant: 'east', endpoint: 'notify', body: rawBody,
  }, headers)
  if (!valid) throw new Error('Invalid webhook')
  const event = JSON.parse(rawBody)
  if (event.id !== headers['x-dsh-event']) throw new Error('Event mismatch')
  return event
}
```

```json
{"tenant":"east","id":"eb87825c-85cb-400d-b8b6-0f718026ac92","target":"notify","app":"summary","at":"2026-12-18T00:11:38.450Z","type":"run.ok","requestId":"job-001","revision":4}
```

## console.flushWebhooks

A custom scheduler can call `await instance.flushWebhooks(signal)` to process one due event, returning 0 or 1. The built-in `startWebhooks` polls every two seconds and claims each delivery for 30 seconds. Requests time out after five seconds. Transport errors, 408, 429 and 5xx retry after 5, 30 and 120 seconds. Other non-2xx responses fail immediately. A crash may produce duplicate deliveries.

Successful runs commit their notifications atomically. Failure notifications (`run.failed`) depend on best-effort diagnostics and expose only a code for the error. The tenant retains its latest 100 outbound events. Older entries including pending deliveries can be evicted. Monitor `evicted` and use a dedicated durable broker for high throughput or loss-intolerant workloads.

Administrators can inspect `webhooks.endpoints` and `webhooks.events` through `GET /api/state`. Send one command to the console's `POST /api/action` with a session, `X-Console-Tenant` and the current version.

```js
{ type: 'webhookTest', id: 'notify', version }
{ type: 'webhookToggle', id: 'notify', enabled: false, version }
{ type: 'webhookRetry', id: failedEvent.id, version }
```

Disabling a target stops new notifications and holds its queue until re-enabled. In-flight deliveries can still arrive. Manual redelivery accepts failed events only, keeps the event ID and never re-runs the app. A changed destination or app marks old events as `orphan`, preventing delivery to the new destination.
