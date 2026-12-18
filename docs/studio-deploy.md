# Docker deployment and production setup

[Download the enterprise ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip), extract it and enter `dsh-workspace`. Use Node.js 24.9+, npm and Docker with Compose v2. Each stack serves one tenant with PostgreSQL, an admin console and a separate employee endpoint. For multiple organizations on the same host, use [enterprise onboarding](onboarding.md) with dedicated pools.

## Start a local instance

Run `npm run deploy` in a fresh directory to use all defaults. To customize the tenant and ports first, use the wizard.

```sh
npm run setup
npm run deploy
docker compose --env-file .studio/config.env ps
```

1. Choose `local`, enter a tenant ID, an administrator ID and two different ports. Press Enter for defaults. For unattended initialization set `STUDIO_PORT` and `STUDIO_APP_PORT` before the first deployment.
2. Wait for healthy `studio` and `db` services. The first build needs network access for container images and npm packages. Keep the preview archive. An existing package lock selects `npm ci`.
3. Open `http://127.0.0.1:18874/#market` by default. Read the `console` value in the private `.studio/sessions.json` file locally and use it to sign in. Install 会议纪要 and publish from the canvas. Follow the employee link in the release center and use the separate `app` value to run the application.
4. Refresh the console and open [run history](runs.md). Local user `employee` may run all enabled, published apps in this tenant. The local Agent only echoes input. Never expose these credentials or endpoints to real users.

This stack starts with an empty library. Upload [documents](library.md) and explicitly select the enterprise library in retrieval nodes. For sample tenants, plugins and model usage, the separate [studio demo](studio.md) uses memory.

## Configure production

In a new directory run `npm run setup` and choose `production`. Enter the verified tenant and first administrator IDs, local ports and two different HTTPS origins without trailing slashes, such as `https://console.example.org` and `https://apps.example.org`. Bindings use loopback only. Terminate TLS at a reverse proxy and preserve the original Host, Origin and Authorization headers. Apply rate and body limits. The database has no published host port.

## Connect the production workspace

1. Use different HTTPS hostnames. Preserve the Host, Origin, Authorization and Cookie headers at the proxy, including Set-Cookie on responses. Exclude callback query strings and credentials from logs.
2. Configure the protected `.studio/sessions.json` following [OIDC setup](sso.md). Replace the empty key under `sso.console.users` with the verified subject of the first administrator. Configure employee identities and explicit app grants. Add those members to the tenant directory.
3. Set `apiKeys` to `true` only for [backend integrations](api-keys.md). Add [model routes](model-gateway.md) for authorized applications. With no routes configured, production Agent steps cannot run.
4. Run `npm run deploy`. Select the tenant model under 模型与成本. Restart after editing the mounted configuration. Deployment checks for at least one mapped active administrator before replacing the service. The built-in adapter uses static mappings and single-process sessions. Replacing the process clears the sessions.

## Configure retrieval and automation

Add any of the following top-level fields to the protected production `.studio/sessions.json`. Keep SSO, grants and routes intact, then redeploy.

| Field | Configuration and verification |
| --- | --- |
| [queue](queue.md) | Generate `queue.key` and `recovery` independently with `openssl rand -hex 32`. Workers share a tenant’s PostgreSQL workflow store. Check [backlog and dead letters](operations.md) after launch |
| [connectors](connector-market.md) | Configure server-side bindings and scope in an array, then approve them in the marketplace. PostgreSQL views require an injected read-only pool |
| [vectors](vectors.md) | Use `{"provider":"local","mode":"hybrid"}` for term hashing. Remote semantic models need a trusted URL, credentials, model and dimensions. Review data transfers and separate charges |
| [recovery](recovery.md) | Store a unique 64-character lowercase hex key from `openssl rand -hex 32`. Share it across replicas. Resuming still requires the original session or API key |
| [schedules](schedules.md) | Set to `true`. Schedule a published app with an authorized member and verify the next run time |
| [webhooks](webhooks.md) | Configure `sources` and `targets`. Forward `/api/webhooks/` to the employee origin with the signature headers and exact original request body |

The deployment starts workers when both listeners are ready and stops them on SIGTERM. Custom `createStudioHost` callers supply `vectors`, `queue`, `connectors`, `studio.recovery`, `schedules` and `webhooks` per tenant. Call `const stop = host.startWorkers()` and `await stop()` before closing the database. Pause jobs and endpoints and reconcile in-flight work before removing configuration. Back up the checkpoint store before upgrading. Avoid mixing old and new writers.

## access

For an existing session service, customize [studio-access.mjs](../examples/templates/studio-access.mjs) or use [createEnterpriseSessions](onboarding.md#createenterprisesessions). Startup calls `access({ tenant, admin, origin, publishOrigin, settings })` with the mounted configuration. The following alternative requires your session store, live directory, entitlements and approved providers.

```js
export function access({ tenant }) {
  const resolve = purpose => async (token, signal) => {
    const record = await sessions.lookup(token, signal)
    if (!record || record.purpose !== purpose || record.tenant !== tenant ||
        !Number.isSafeInteger(record.expiresAt) || record.expiresAt <= Date.now()) return null
    const user = await directory.resolveCurrent(record, signal)
    if (!user || user !== record.user || signal.aborted || record.expiresAt <= Date.now()) return null
    return { tenant, user }
  }
  return {
    authenticate: resolve('console'),
    authenticateApp: resolve('app'),
    allow: (who, app, signal) => grants.canRun(who, app, signal),
    studio: { extensions: approvedExtensions },
    providers: approvedModels,
  }
}
```

- Add host dependencies before generating the lockfile. Explicitly include additional source files in the Dockerfile and its ignore allowlist. Mount credentials as secrets. Keep them out of the image, repository and frontend.
- Production provisions only the first administrator. Add members, bind identities and grant app access. Verify that console and employee sessions cannot substitute for one another before routing traffic.
- [Plugin installation](extensions.md) requires a protected writable cache. The root filesystem is read-only. For paid models configure [rates and budget reconciliation](model-center.md). The operator owns login pages, backups, replication and failover.

## Stop, restore and troubleshoot

```sh
docker compose --env-file .studio/config.env logs --tail=60 studio
npm run stop
npm run deploy
```

Stopping retains the data volume. Redeploying reuses the original project name and database roles. The bootstrap job checks the schema digest, mode and tenant before reopening. Only the provisioning job receives database admin credentials. The application uses the workflow role. Back up both the data volume and the private `.studio` directory. Avoid `down -v`, regenerating credentials or changing mode in place. Restore the matching volume and configuration together.

For startup failures check adapter exports, dependencies, mounted secrets and the configured database. For 401/403 check token purpose, tenant membership and proxy headers. For 503 during execution check retrieval sources, provider configuration and the installed plugin version.
