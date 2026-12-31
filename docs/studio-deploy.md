# Docker deployment and production setup

[Download the enterprise ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip), extract it and enter `dsh-workspace`. Use Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+), npm and Docker with Compose v2. Each stack serves one tenant with PostgreSQL, an admin console and a separate employee endpoint. For multiple organizations on the same host, use [enterprise onboarding](onboarding.md) with dedicated pools.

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
| [knowledgeSources](#external-knowledge) | Bind a Dify, RAGFlow, company HTTP RAG or federated source to selected applications and members |
| [queue](queue.md) | Generate `queue.key` and `recovery` independently with `openssl rand -hex 32`. Workers share a tenant’s PostgreSQL workflow store. Check [backlog and dead letters](operations.md) after launch |
| [connectors](connector-market.md) | Configure server-side bindings and scope in an array, then approve them in the marketplace. PostgreSQL views require an injected read-only pool |
| [vectors](vectors.md) | Use `{"provider":"local","mode":"hybrid"}` for term hashing. Remote semantic models need a trusted URL, credentials, model and dimensions. Review data transfers and separate charges |
| [recovery](recovery.md) | Store a unique 64-character lowercase hex key from `openssl rand -hex 32`. Share it across replicas. Resuming still requires the original session or API key |
| [schedules](schedules.md) | Set to `true`. Schedule a published app with an authorized member and verify the next run time |
| [webhooks](webhooks.md) | Configure `sources` and `targets`. Forward `/api/webhooks/` to the employee origin with the signature headers and exact original request body |

The deployment starts workers when both listeners are ready and stops them on SIGTERM. Custom `createStudioHost` callers supply `vectors`, `queue`, `connectors`, `studio.recovery`, `schedules` and `webhooks` per tenant. Call `const stop = host.startWorkers()` and `await stop()` before closing the database. Pause jobs and endpoints and reconcile in-flight work before removing configuration. Back up the checkpoint store before upgrading. Avoid mixing old and new writers.

<a id="external-knowledge"></a>
## Publish an application using external knowledge

In the generated enterprise workspace, run `npm run configure` on the Studio host and open its loopback link. Choose the app and reader in **Enterprise and app**, then select Dify, RAGFlow or Company HTTP RAG in **Knowledge**. Dify and RAGFlow take a service root without the API version suffix. Company HTTP RAG takes the full retrieval endpoint. Only RAGFlow supports restricting the configuration to individual document IDs.

Enter a non-sensitive query that may be sent to the provider. **Test connection** checks a real read-only retrieval response and allows an empty result. **Test retrieval** reports the number of passages and optionally checks a known document ID. **Verify knowledge** also checks a denied reader and citation revalidation. No model is called, and the report shows counts and fixed status messages. On an upstream error, check the HTTPS endpoint, read key and dataset grant. Saving still requires reviewing the app, reader and model route.

To retest a saved source, open **Manage resources** in the same wizard, select the knowledge source and use its check controls. The host reads the current saved credential. After a configuration change, reopen the wizard so the test runs against the updated source.

Use a workspace that includes these source changes. From an installed source checkout, run `npm run build` and `node dist/cli.js init enterprise ./policy-workspace` (`init enterprise` requires [`@yuhangwu97/dsh-app-studio`](studio-package.md) from `0.12.0`). Keep the bundled SDK archive.

Merge this section into the server-only `.studio/sessions.json` in production mode. Use an approved HTTPS service root without the API version suffix. Restrict network egress and keep credentials out of templates, browser requests and version control.

```json
{
  "knowledgeSources": [
    {
      "ref": "staff-policy", "name": "员工制度", "revision": 1,
      "apps": ["policy"], "provider": "dify",
      "baseURL": "https://kb.example.org", "datasetId": "staff",
      "apiKey": "<dataset-read-key>", "scope": "dataset",
      "readers": ["employee-17"]
    }
  ]
}
```

Use installed application IDs and local member IDs. Every reader must also have an application grant. Dataset scope permits each reader to see the entire dataset. For Dify, partition datasets by readership. For RAGFlow, select `"provider": "ragflow"` and set the service root, dataset and key. To scope access to individual documents, use `"scope": "documents"` and replace `readers` with `"grants": [{"user":"employee-17","documents":["doc-1","doc-2"]}]`. Allow 1–100 IDs per member.

For company-managed RAG, use `"provider": "custom"` with `"scope": "dataset"` and the full HTTPS retrieval URL in `baseURL`. The service must implement the [enterprise HTTP contract](rag.md#enterprise-http-and-federated-retrieval).

To query multiple sources in the same protected node, add a group alongside their individual definitions. Every member must already grant the application. The application cannot extend a member's reader or document grants. Groups point to individual sources and cannot be nested.

```json
{
  "ref": "all-policies", "name": "统一制度库", "revision": 1,
  "apps": ["policy"], "scope": "federated",
  "sources": ["staff-policy", "support-ragflow", "company-rag"]
}
```

Select the group in the designer. Studio checks that the reader can access every member before contacting any of the configured services. Group citations include each member's source reference, so two instances can reuse dataset or document IDs. Changing a member's revision, endpoint or grants invalidates the published binding. Redeploy and republish existing groups when upgrading to the source-qualified citation format.

After deployment, install 制度问答 with ID `policy`. In the designer choose 切换为受保护知识问答, select the source, save and publish. This replaces the canvas with a single protected node. Preview never calls the live provider. Run the employee page to get a metered answer and verified citations. The node is excluded from portable templates. Increment `revision`, redeploy and republish after changing a target or grant. Rotating an equivalent credential leaves the binding intact. For dynamic policies, pass a [host registry](app-presets.en.md) as `studio.knowledgeRegistry`.

Select a model authorized for the application before publishing. Changing the default model, gateway address or application scope invalidates the previous protected release. Review the route and republish. For protected answers a custom `StudioProvider` must supply `knowledgeBinding(app)` returning a stable, non-secret route identity or `null` to deny that app.

Use [single-provider diagnostics](production-access.md#diagnose-a-single-deployment) for the service credentials and check both permitted and denied employee accounts separately. Dify limits queries to 250 Unicode code points. Search-only sources normally receive three searches per Studio answer, covering initial retrieval, verification after generation and verification before commit. A reranked result missing any earlier passage blocks delivery.

### Update, rotate or revoke an existing knowledge source

Open **Manage resources** in `npm run configure` and select the knowledge source. The update form keeps existing application and employee grants. For a single source, edit its name, service address, dataset or timeout. For a group, edit the ordered list of member references. A source keeps its reference and provider. Use the draft connection check or trial retrieval to test a new address or key before saving. The wizard backs up the configuration and never returns the saved API key.

| Operation | After redeploying Studio |
| --- | --- |
| Rotate a key with equivalent upstream scope | Existing releases keep their binding and use the new key. Verify access, then disable the old key at the upstream provider. |
| Update source settings | Release Center marks published apps that bind the source or a group containing it for republication. Unrelated releases stay available. Review grants before republishing. |
| Revoke an employee’s source access | On a deployment with live revocation enabled, this takes effect at save time for direct bindings and groups. Other employees keep using the same release. |
| Remove a source | First remove its references from any groups. In Release Center, apps bound to a removed source need a replacement binding before publishing. |

Deploy the updated workspace once to mount the live revocation directory. After that, **Revoke employee access** writes a deny-only record and takes effect without restarting Studio or republishing apps. Reusing an old employee URL or session cannot bypass the source denial. A missing or invalid revocation file denies reads. Retain `.studio/knowledge-access/revocations.json` with the private deployment backups. A restored source configuration does not remove live revocations. Endpoint, dataset and credential edits still use the normal deployment flow.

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
