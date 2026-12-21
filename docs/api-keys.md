# Application API keys

Give a backend service access to one published application under one member in one tenant. A key inherits that member’s document access, rollout assignment and approval identity. It cannot sign in to the management console or authenticate with a model provider.

## Make the first call

1. Follow the [Studio guide](studio.md) to start `npm run studio`. Sign in as the administrator of Tenant A, install 会议纪要 and publish it on the canvas. Note the application ID. The demo tenant is `demo` and its employee service authorizes only `yan`.
2. In **API Key 管理** select **创建 API Key**. Name the integration, choose an application and an active member, then set a lifetime. For production use a dedicated member with only the permissions the service needs.
3. Select **显示并选中** and transfer the credential to a server-side secret manager. It cannot be retrieved after closing the dialog. Keep credentials out of screenshots, source code and client bundles.
4. Inject `STUDIO_APP_KEY` into a trusted Node.js process. Replace `summary` with your installation ID. Use the employee service’s HTTPS origin in production.

```js
const key = process.env.STUDIO_APP_KEY
if (!key) throw Error('Missing STUDIO_APP_KEY')
const response = await fetch('http://127.0.0.1:18875/api/apps/summary/run', {
  method: 'POST', redirect: 'error',
  headers: {
    Authorization: 'Bearer ' + key,
    'Content-Type': 'application/json',
    'X-Console-Tenant': 'demo',
  },
  body: JSON.stringify({ requestId: crypto.randomUUID(), input: 'Lin will submit the plan by Friday.' }),
})
const result = await response.json()
if (!response.ok) throw Error(result.code)
console.log(result.requestId, result.revision)
```

5. Look up the request in **运行调试** and check the member and key ID in **操作审计**. After rotation the old credential should return `403 DENIED`. Use a fresh request ID for each invocation. Check the original result before retrying a timeout. Request IDs do not guarantee deduplication.

![Application key scopes and status](assets/studio-api-keys.png)

## Enable a production tenant

In the [production Docker setup](sso.md), set `apiKeys` to `true` in `.studio/sessions.json`, map the employee subject in `sso.app.users`, and add the app ID to that member’s `grants`. Redeploy to reload the file.

Set `apiKeys: true` on [createEnterpriseConsole](studio.md#createenterpriseconsole) or on the appropriate tenant entry in the generated `createStudioHost`. Keep that setting consistent across replicas. Issuance and verification are disabled by default. Turning the option off leaves existing records intact. Revoke active keys before permanently disabling the feature.

```js
import { createEnterpriseConsole } from '@yuhangwu97/dsh-app-sdk/tooling'

const instance = createEnterpriseConsole({ tenant: 'east', store, apiKeys: true })
```

Use a [dedicated durable store](onboarding.md) for the tenant. Only administrators see the management page. The [published service](publishing.md) still requires a session resolver and `allow(principal, app, signal)`. Reserve the `dsh_app_` prefix for these credentials. Verification failures for that prefix never fall back to a user session. Check current employment, tenant membership and application entitlement inside `allow`. Rate limit the gateway and exclude authorization headers and issuance responses from logging.

## instance.manageApiKey

`instance.manageApiKey(admin, command, guard?)` corresponds to the management route `POST /api/keys`. Send the administrator’s Bearer token, `X-Console-Tenant` and JSON. SDK callers must derive `admin` from a trusted server session and use `guard` to recheck it. Read the current `version` first.

| type | Other fields | Effect |
| --- | --- | --- |
| `keyCreate` | `version, name, user, app, days` | Issue a new random ID and key. Limit the name to 64 characters |
| `keyRotate` | `version, id, days` | Keep the ID and scope, invalidate the old key immediately and set a new expiration |
| `keyRevoke` | `version, id` | Permanently remove the digest. Available even while the tenant is paused |

```js
const { version } = await instance.view(admin)
const issued = await instance.manageApiKey(admin, {
  type: 'keyCreate', version, name: 'Ticket processor', user: 'worker', app: 'triage', days: 30,
}, checkAdminSession)
await secretStore.save(issued.id, issued.secret)
```

Supply your own `checkAdminSession` and `secretStore`. Creation and rotation return `{ id, version, secret }` once. Revocation returns only `{ id, version }`. Lifetimes range from 1 to 365 whole days. Each credential contains 32 random bytes. The checkpoint stores its SHA-256 digest and management metadata. Protect the store and backups. After restoring an old backup reconcile revocations before opening traffic.

## instance.view

Read `(await instance.view(admin)).apiKeys` or `GET /api/state` for `id, name, user, app, issuedAt, expiresAt` and optional `revokedAt`. Neither secrets nor digests are returned. Each tenant retains up to 200 records. At capacity, a new key can replace an expired or revoked record. The `keyCreate`, `keyRotate` and `keyRevoke` audit events use the key ID as `target` and include `keyApp` and `keyUser`. Successful `run` events include `keyId`.

## instance.runWithApiKey

Call `instance.runWithApiKey(secret, { id, requestId, input }, allow, signal?)` from a trusted backend. For HTTP use the employee endpoint `POST /api/apps/{id}/run` and send only `requestId, input` in JSON. The service checks the key and host entitlement before execution, between steps and before returning the result.

- Disabling a member, changing their role, disabling an application or unpublishing it revokes associated keys permanently. Pausing the tenant blocks calls until the tenant resumes, provided the key is still valid.
- A key follows the release currently assigned to its member. For a gradual migration create a second key, switch the service and verify it before revoking the first. Revocation cannot undo completed external calls.
- For `403 DENIED` check the tenant, app, member, entitlement, expiration and revocation status. Refresh after `409 REVISION_CONFLICT`. Revoke unused keys on `409 QUOTA_EXCEEDED`. If the issuance response is lost, inspect the audit log and key list before rotating or revoking the inaccessible key.
