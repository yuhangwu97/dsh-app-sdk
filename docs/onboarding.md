# Enterprise provisioning, SSO and directory

Connect existing company logins to the console and employee apps. This guide provisions tenant `east`, binds employee identities and restores the same applications after restart. For a local preview, follow [Studio](studio.md) and open `/#directory`. The demo keeps data in memory.

See the [deployment wizard](studio-deploy.md) for a Docker installation from the scaffold. The following sections connect your existing backend to the database and identity system.

## 1. Prepare storage and the server project

Run the following in a project with the [SDK installed](distribution.md). From `0.12.0`, `dsh-app init enterprise` also requires the separate [`@yuhangwu97/dsh-app-studio`](studio-package.md) package. A current enterprise scaffold already includes [onboarding.mjs](../examples/templates/onboarding.mjs) and [studio-host.mjs](../examples/templates/studio-host.mjs).

```sh
npx --no-install dsh-app init enterprise my-service
cd my-service
npm install --ignore-scripts
```

## postgresConsoleSchema

For a new console and workflow database, export this smaller schema without a vector dependency.

```sh
npm install --save-exact pg@8.23.1
node --input-type=module -e "import { postgresConsoleSchema } from '@yuhangwu97/dsh-app-sdk/postgres'; process.stdout.write(postgresConsoleSchema)" > console.sql
```

Review the script, connect as the schema administrator and run `psql -X -v ON_ERROR_STOP=1 --single-transaction -f console.sql`. If you also need vector search, choose the full `postgresSchema` from the [PostgreSQL guide](postgres.md) instead. Both create the same namespace. Apply only one to a new database. Existing full installations already include the console tables. Adding search later to the smaller schema requires a separate migration.

 Give each tenant a separate `workflow` login and pool. On an existing installation, add only the new login, binding and grants. A database administrator configures authentication and runs these statements for tenant `east`.

```sql
CREATE ROLE east_workflow LOGIN;
INSERT INTO dsh_app.bindings (login, tenant, purpose)
VALUES ('east_workflow', 'east', 'workflow');
GRANT USAGE ON SCHEMA dsh_app TO east_workflow;
GRANT SELECT ON dsh_app.bindings TO east_workflow;
GRANT SELECT, INSERT, UPDATE ON dsh_app.checkpoints TO east_workflow;
```

The host creates `eastPool` using this login and credentials from its secret store. Keep table owners, superusers and roles with row security bypass out of the application. The host manages connection timeouts, shutdown, backups and recovery.

## 2. Provision once

Verify the company and its initial administrator in a privileged onboarding job. Assign a stable member ID that will never be reused. Tenant, member and app IDs accept 1 to 64 ASCII letters, digits, underscores or hyphens.

```js
import { onboard } from './onboarding.mjs'

const east = await onboard({
  tenant: 'east',
  pool: eastPool,
  administrator: { id: 'emp_42', name: 'Lin Ran', department: 'IT' },
  policy: { maxSeats: 60, maxApps: 12, maxBudget: null, paused: false },
})
```

## provisionEnterpriseTenant

To import multiple members and apps, call `await provisionEnterpriseTenant({ tenant, pool, seed, studio, providers })` directly from the SDK. It returns the new `EnterpriseConsole`.

| Input | Contract |
| --- | --- |
| `seed.members` | Each entry has `id`, `name`, `department`, `role` and `active`. Include at least one active `admin`. The 1,000-row limit includes disabled members |
| `seed.apps` | Use `[]` or provide entries with `id`, `name`, `enabled` and `budget`. Publish a workflow to expose an employee app |
| `seed.policy` | Optional. Seat limit 1–1,000, app limit 0–500, total budget in integer micro-CNY or `null`. Set `paused` to suspend business operations |
| `studio`, `providers` | Optional tenant-specific execution settings and model registrations supplied again on every startup |

The first atomic write creates revision 1. A duplicate or losing concurrent insert raises `REVISION_CONFLICT` and preserves members, grants and releases. After an uncertain response, check the existing tenant through a verified administrator session before retrying. Never remove its checkpoint to resolve a conflict. The host maintains the tenant registry and identity provider accounts separately.

## 3. Bind verified enterprise sessions

Handle login with the host’s existing OIDC client. Verify the token signature, issuer, audience and expiry before looking up the user’s company membership. Recheck membership and issue a fresh session when switching tenants. Never derive permissions from a browser-supplied tenant, an email address or an unverified JWT.

Store short-lived sessions on the server. Supply the function below with a verified identity and an expiry in Unix milliseconds. Deny login on `null`. On success, the host issues an opaque random token and stores the returned record for `readSession(token, signal)`. Keep the original expiry on reads.

```js
async function bindConsoleLogin(verified, directory, signal) {
  const { issuer, subject, clientId, expiresAt } = verified
  if (issuer !== 'https://id.example.org' || clientId !== 'east-console' ||
      !subject || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return null
  const key = { tenant: 'east', issuer, subject, clientId }
  const user = await directory.activeMemberId(key, signal)
  if (!user || signal.aborted) return null
  return {
    ...key, user, purpose: 'console',
    expiresAt: Math.min(expiresAt, Date.now() + 15 * 60_000),
  }
}
```

| Host callback | Contract |
| --- | --- |
| `readSession(token, signal)` | Return the verified record above with `expiresAt` in Unix milliseconds. Return `null` for signed-out, revoked or unknown sessions |
| `findMember({ tenant, issuer, clientId, subject }, signal)` | Match one active employee in this tenant by issuer, client and subject. Return their console member ID or `null` for missing, inactive or ambiguous matches |
| `allow({ tenant, user }, app, signal)` | Check the current right to run this app ID. Only `true` grants access |

Use `purpose: 'console'` with `east-console` for management. Issue a separate `purpose: 'app'` session with `east-apps` for employees. Administrators also need an employee session and an app grant to use the employee API. Honor cancellation signals and set downstream timeouts in all callbacks.

## 4. Start and reopen the service

Read the trusted tenant registry on startup. Here `sessions`, `directory` and `grants` are the host’s existing session store, directory and authorization service. After adding tenants, update the registry and rebuild the handlers.

```js
import { openEnterpriseHost } from './onboarding.mjs'

const { handler, publishedHandler, invoke } = openEnterpriseHost({
  origin: 'https://console.example.org',
  publishOrigin: 'https://apps.example.org',
  tenants: [{
    tenant: 'east', name: 'East', pool: eastPool,
    issuer: 'https://id.example.org',
    consoleClientId: 'east-console', appClientId: 'east-apps',
  }],
  readSession: (token, signal) => sessions.active(token, signal),
  findMember: (key, signal) => directory.activeMemberId(key, signal),
  allow: (who, app, signal) => grants.canRun(who, app, signal),
})
```

Mount the Node.js request listeners on separate HTTPS origins, `handler` for the console and `publishedHandler` for employees. The template starts no listener and includes no OIDC redirect page. The built-in pages accept a session token manually. Automatic login requires host integration to supply the short-lived Bearer session. Keep tokens out of URLs. For backend calls, see [invoke and the employee API](publishing.md).

## createEnterpriseSessions

For custom hosts, call `createEnterpriseSessions({ tenants, readSession })` directly. Each entry is `{ tenant, consoleProviders, appProviders }`, with one or more [OrganizationProvider](organization.md) entries in each array. Use the returned `authenticate` for the console and `authenticateApp` as the employee handler’s `authenticate`. Each check calls `organizationLookup` to verify the current binding. Changed user IDs, wrong purposes, expired sessions and failed lookups return `null`. Handlers check current member status and permissions separately.

Register [model providers](model-center.md) and a [trusted plugin catalog](extensions.md) separately per tenant. Supply `providers` and `studio.extensions` at each startup, retaining reviewed versions still in use.

Cross-tenant distribution defaults to off. To allow `east` to send templates to `west`, set `templateRecipients: ['west']` on the `east` tenant entry above. An administrator then shares individual templates in the [private catalog](exchange.md). Review [document readers](library.md), plugin grants and model budgets independently at the receiving tenant.

## 5. Verify the directory and recovery

![Filter members and active seats by department](assets/studio-directory.png)

1. Open `/#directory` as the initial administrator. Inspect active and total headcounts by department. Combine name, member ID, role and status filters. Open the seat count to review quotas.
2. Administrators can add members, change departments and disable members. Reviewers and auditors have read-only directory access. Ordinary members use employee apps. Department grouping reflects the console member records. Changes leave external directory and app entitlements untouched.
3. Link the new employee in the host directory and grant access to a published app. Check access with an employee session and verify denial after deactivation, on purpose mismatch and across tenants.
4. Restart using the same workflow pool settings. Check that members and releases persist and repeated provisioning conflicts. On offboarding, revoke host sessions, directory bindings, app grants and console membership.
