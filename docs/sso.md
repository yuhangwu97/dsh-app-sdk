# Enterprise SSO with OpenID Connect

Use enterprise accounts for both Studio and employee apps. This example sets up two OIDC clients for tenant `east`, maps an administrator to `emp_42`, and allows employee `emp_56` to run `minutes`. The built-in integration serves one tenant in one process over HTTPS. For a shared session store, multiple replicas or a multi-tenant host, see [createEnterpriseSessions](onboarding.md#createenterprisesessions).

## Register the callbacks

| Entry point | Example client ID | Exact callback URI |
| --- | --- | --- |
| Studio | `studio` | `https://console.example.org/sso/callback` |
| Employee apps | `apps` | `https://apps.example.org/sso/callback` |

1. Register two confidential clients on distinct HTTPS hostnames with one exact redirect URI each. Enable the authorization code flow, `openid` scope, PKCE S256, and GET callbacks with query parameters. Use RS256 or ES256 signatures and one audience per ID token.
2. Copy the issuer, authorization endpoint, token endpoint and JWKS URI from approved provider metadata. The SDK does no automatic discovery. All four URLs require HTTPS and exclude credentials, query strings and fragments. Match the issuer to the token’s `iss` exactly, including any trailing slash.
3. Have your identity administrator confirm the subject (`sub`) separately for each client. One person may have different subject IDs across clients. Map the verified subject to a stable tenant member ID. Avoid account matching by email, display name or a tenant supplied by the browser.

## Configure the Docker workspace

Follow the [Docker guide](studio-deploy.md), run `npm run setup` and choose `production`. Use tenant `east`, first administrator `emp_42` and the two HTTPS origins above without paths. Configure `.studio/sessions.json` through your protected deployment process. Replace all sample domains, subjects and client secrets below. Keep the directory private while retaining the container’s read access to mounted files. Keep secrets out of images, logs and Git.

```json
{
  "sso": {
    "issuer": "https://id.example.org",
    "authorizationEndpoint": "https://id.example.org/authorize",
    "tokenEndpoint": "https://id.example.org/token",
    "jwksUri": "https://id.example.org/jwks",
    "tokenAuth": "client_secret_basic",
    "sessionSeconds": 900,
    "console": {
      "clientId": "studio",
      "clientSecret": "REPLACE_CONSOLE_SECRET",
      "users": { "admin-subject-at-studio": "emp_42" }
    },
    "app": {
      "clientId": "apps",
      "clientSecret": "REPLACE_APP_SECRET",
      "users": { "employee-subject-at-apps": "emp_56" }
    }
  },
  "grants": { "emp_56": ["minutes"] },
  "apiKeys": false,
  "routes": []
}
```

- The `users` keys are IdP subjects and the values are Studio member IDs. On first deployment, replace the empty subject key with a verified admin subject bound to the first administrator.
- `grants` allows a mapped employee to run specific apps. Enable the member in Studio, then install and publish the app. The example has no model routes. Configure [models and budgets](model-center.md) before making model calls.
- Forward `Host`, `Origin`, `Authorization`, `Cookie`, `Set-Cookie` and `Sec-Fetch-Site` through both reverse proxies, and preserve the client's source IP (the pending-login limit uses the socket peer; `X-Forwarded-For` is not trusted). Disable session caching, rate-limit sign-in requests and omit callback query strings and sensitive headers from logs. Keep upstream ports private.
- Run `npm run deploy`. Local configuration checks cannot confirm provider connectivity, secrets or user mappings. The generated [studio-access.mjs](../examples/templates/studio-access.mjs) loads static mappings and grants at startup. Recreate the service container after changing this file or its configuration. For immediate revocation, use a live directory as shown below.

## createEnterpriseSso

For an existing Node.js service, supply an active member lookup (`directory`), an app authorization service (`grants`) and a [tenant checkpoint store](onboarding.md) named `store`. Honor the abort signal and return `null` for disabled, ambiguous or unverifiable memberships.

```js
import { createEnterpriseSso } from '@yuhangwu97/dsh-app-studio'
import { createStudioHost } from './studio-host.mjs'

const tenant = 'east'
const issuer = 'https://id.example.org'
const origin = 'https://console.example.org'
const publishOrigin = 'https://apps.example.org'
const client = (origin, clientId, clientSecret) => ({
  origin, clientId, clientSecret,
  resolveUser: (subject, signal) =>
    directory.activeUserId({ tenant, issuer, clientId, subject }, signal),
})
const sso = createEnterpriseSso({
  tenant, issuer,
  authorizationEndpoint: issuer + '/authorize',
  tokenEndpoint: issuer + '/token',
  jwksUri: issuer + '/jwks',
  console: client(origin, 'studio', process.env.CONSOLE_CLIENT_SECRET),
  app: client(publishOrigin, 'apps', process.env.APP_CLIENT_SECRET),
})
const { handler, publishedHandler } = createStudioHost({
  origin, publishOrigin, sso, tenants: [{ tenant, name: 'East Division', store }],
  allow: (who, app, signal) => grants.canRun(who, app, signal),
})
```

| Option | Contract |
| --- | --- |
| `tenant` | Fixed tenant ID of 1–64 letters, digits, underscores or hyphens |
| `console`, `app` | Each has an `origin` without path or trailing slash, `clientId`, `clientSecret` and `resolveUser(subject, signal)` |
| `tokenAuth` | Both clients use `client_secret_basic` by default or `client_secret_post` when selected |
| `sessionSeconds` | 60–3600 seconds, default 900. Sessions end at ID token expiry or sooner, with no automatic renewal |

Serve `handler` and `publishedHandler` on the two respective origins. The generated [studio-host.mjs](../examples/templates/studio-host.mjs) handles the wiring. If constructing HTTP handlers directly, use both the wrapper and authentication function for each origin.

| Method | Purpose |
| --- | --- |
| `sso.wrapConsole(handler)` | Wrap the admin server, passing `authenticate: sso.authenticate` to the inner handler |
| `sso.wrapApp(handler)` | Wrap the employee server, passing `authenticate: sso.authenticateApp` and a separate `allow` function |
| `sso.revokeUser('emp_56')` | Synchronously invalidate that member's active local sessions on both origins and return the count. To block future access, first revoke directory bindings and entitlements |

## Verify sign-in and revocation

1. Choose enterprise sign-in on the console homepage, finish provider authentication and confirm tenant and role. Open `https://apps.example.org/apps/minutes?tenant=east` in a top-level window and sign in separately. The employee origin rejects admin cookies.
2. The page starts `GET /sso/login` or `GET /sso/login?app=minutes`. One-time state, nonce and PKCE verifier expire after five minutes. The callback verifies signature, issuer, audience, nonce and token times. The local session cookie uses `Secure`, `HttpOnly` and `SameSite=Lax`. The SDK keeps IdP tokens out of browser responses.
3. After sign-in, `GET /api/info` returns `sso.tenant`, `sso.user` and `sso.csrf`. The browser sends the same-origin cookie plus `Authorization: Bearer <csrf>`. Writes require a matching origin. The CSRF value alone cannot authenticate SDK calls. Authentication rechecks the directory binding and requires fresh sign-in after a mapping change.
4. Disable a member or revoke an app grant and confirm that a previously opened tab loses access. Sign out to call `POST /sso/logout`, which ends only the current origin’s local session. On shared devices, sign out of the other origin and the identity provider too. A server restart ends all sessions. Each origin allows 4,096 active sessions. Pending sign-ins are bounded per socket peer (32; the oldest same-source entry is evicted) and globally (1,024 in memory; oldest pending entry evicted, expired rows pruned on read) instead of returning 429; with the shared store each source bucket holds up to 64 entries (32 per source, oldest evicted). The login handle is 44 characters with a source-bucket prefix; old 43-character pending login cookies no longer resolve, so pending sign-ins must restart after this upgrade. A reverse proxy must preserve the client source IP estimate (using the socket peer; `X-Forwarded-For` is not trusted), or all clients share the proxy source.

For a missing sign-in button, check production mode and the `sso` field in `/api/info`. For rejected callbacks, check the exact redirect URI, clock, token authentication method, subject mapping and competing login attempts in the same browser. If sign-in succeeds but the app cannot run, check membership, `grants` and the published revision.
