# Enterprise plugin market and version management

Administrators can install, upgrade, lock and remove host-reviewed releases independently in each tenant. Only entries in the trusted catalog (受信目录) support online installation. Other npm listings are for discovery.

## Try it locally

1. Start the [app studio](studio.md), sign in as an administrator of Tenant A and open `/#plugins`. Choose 纪要排版 from 受信目录, click 安装插件 and select `1.0.0`. Review the fingerprints before installing.
2. Approve the installed extension with 批准授权. Add a plugin step using `format-notes` on the canvas. Previews skip external executors. Publish the app and submit multiple lines on its employee page to see bullet points.
3. Choose 锁定版本 to block upgrades and removal. Revocation remains available. Unlock and upgrade to `1.1.0`. The old grant is revoked and any production app using it goes offline. Approve again and republish to see numbered lines.
4. Use 卸载 to review affected apps and remove the tenant installation. Drafts remain available. The other tenant's bindings stay intact.

The local demo uses two SDK-supplied executors without downloading npm packages. The host manages the versions of built-ins and static `studio.plugins`. The console only changes their grants.

![Extension awaiting approval after upgrade](assets/studio-plugins.png)

## StudioExtension

Register releases under `studio.extensions`. Each entry extends [StudioPlugin](studio.md#createenterpriseconsole) with the fields below alongside `id`, `name`, `version`, `summary`, `tools` and `execute`.

| Field | Contract |
| --- | --- |
| `integrity` | SHA-256 of a reviewed artifact or dependency lock, 64 lowercase hex characters. The host computes and verifies it |
| `prepare?(): Promise<void>` | Optional, idempotent staging of immutable artifacts. Keep grants out of this callback. A failure returns `INSTALL_FAILED` and preserves the current selection |

Use one package name and distinct exact semantic versions per ID. Register up to 256 releases and install up to 100 extensions per tenant. Static plugins cannot share these IDs. The authorization fingerprint `pin` covers ID, name, version, tool inventory and integrity digest. Review and increment versions when code, argument mappings or permissions change. Supply the catalog on every startup and retain releases in use. Missing or mismatched catalog pins block execution.

## npmExtension

The enterprise scaffold includes an npm adapter in [extensions.mjs](../examples/templates/extensions.mjs). Prepare one npm v3 lockfile with a single direct dependency per version in an isolated review environment.

```sh
mkdir calc-0.1.0
cd calc-0.1.0
npm init -y
npm install --package-lock-only --save-exact --ignore-scripts --no-audit --no-fund dsh-calc-tool@0.1.0
shasum -a 256 package-lock.json
```

Review source, tools, transitive packages and download hosts. The adapter requires an exact direct pin and HTTPS packages with SHA-512 integrity. Provision the approved lock and the independently reviewed SHA-256 digest. The server example assumes a [tenant-bound checkpoint store](onboarding.md) named `store`. Adjust the paths for your deployment.

```js
import { npmExtension } from './extensions.mjs'
import { createEnterpriseConsole } from '@yuhangwu97/dsh-app-sdk/tooling'

const calculator = npmExtension({
  trust: true,
  id: 'calc', name: 'dsh-calc-tool', version: '0.1.0',
  summary: 'Calculate an expression, e.g. 1280 * 0.85',
  tools: ['calc'], tool: 'calc', args: input => ({ expression: input }),
  cache: '/srv/dsh/approved-artifacts',
  lockfile: '/srv/dsh/reviews/calc-0.1.0/package-lock.json',
  integrity: process.env.APPROVED_CALC_LOCK_SHA256,
})
const instance = createEnterpriseConsole({
  tenant: 'east', store, studio: { extensions: [calculator] },
})
```

Register old and new versions together for upgrades. On installation the server checks the lock, runs `npm ci --ignore-scripts` in a staging directory, checks package name, version and DSH entry, and promotes the artifact to a digest-keyed directory. Live invocations use `loadDshPlugin`, recheck access and call `callPluginTool`. Apply the same grant and inventory checks to custom executors.

- Provide Node.js, npm, controlled network access and a protected writable cache. Restrict filesystem, network and credentials for installation. Isolate workers because third-party code inherits process privileges.
- If a plugin loads dependencies such as `@deepseek-ai/dsh-tools` from the host, pin compatible versions in the host project and keep the cache beneath its root. For example, use `/srv/dsh/approved-artifacts` with host dependencies in `/srv/dsh/node_modules`.
- A cache hit rechecks the lock and package metadata. Protect installed files against modification and keep artifacts consistent across instances. Removal detaches only the tenant. Review other tenants and in-flight operations before reclaiming cached artifacts.
- Keep package specifications, argument mappings, paths and download addresses in trusted host configuration. The browser cannot choose arbitrary package names or commands.

## instance.apply

Read `instance.view(admin)` with a verified administrator. Inspect `managed`, `installed`, `available`, `locked` and `offers` under `studio.plugins[]`. Offers include all versions before installation and only higher versions afterwards.

```js
const { version, studio } = await instance.view(admin)
const plugin = studio.plugins.find(p => p.id === 'calc')
if (plugin?.managed && !plugin.installed) {
  const offer = plugin.offers.find(p => p.version === '0.1.0')
  if (offer && offer.integrity === process.env.APPROVED_CALC_LOCK_SHA256) {
    await instance.apply(admin, {
      type: 'pluginInstall', id: plugin.id, pin: offer.pin, version,
    })
  }
}
```

Every command takes `id`, `pin` and the latest console `version`. Success returns the new console version. HTTP clients use `GET /api/state` and `POST /api/action` with the management session and the matching `X-Console-Tenant`.

| type | Pin and behavior |
| --- | --- |
| `pluginInstall` | Selected `offers[].pin`. Approve separately |
| `pluginUpgrade` | Higher `offers[].pin`. Blocked while locked. Revokes the old grant |
| `pluginLock` | Current `plugin.pin` and `locked: true` or `false`. Grants stay unchanged |
| `pluginRemove` | Current `plugin.pin`. Blocked while locked. Removes the grant |
| `grant` | Available `plugin.pin` and `enabled: true` or `false` |

Suspended tenants cannot install, upgrade or add grants. Upgrades, removals and revocations unpublish production releases using the old plugin. If only the canary depends on it, only that canary is withdrawn. Explicitly republish or [roll back to an authorized release](publishing.md) after recovery. Reviewers and auditors have read-only access. Reload on `PLUGIN_CONFLICT` or `REVISION_CONFLICT`. After a timeout check the audit log before retrying. The host may have staged an artifact without completing the tenant installation.
