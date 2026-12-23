# Resume a published workflow

A weekly report has already used one model call to organize the source notes. If the next retrieval service goes offline, save that first result and continue under the same request ID when retrieval recovers. Enable checkpoints on the server and opt in on the first request. Ordinary runs, editor previews and run history playback do not create restorable checkpoints.

## Pause from the employee page

1. Follow [publishing](publishing.md) to start the local studio. Install and publish 项目周报. Open the employee page, choose 使用演示成员 and enter “The contract is signed. Delivery is pending confirmation.”
2. Select 首层后暂停. After the first layer the page shows the completed IDs, expiry and request ID. A single-layer app finishes immediately. Pausing a longer workflow does not submit a review or expose intermediate outputs.
3. Keep the original input and request ID. Use the same credential to query progress with 查询断点 and continue with 从断点恢复. The workflow reuses the first Agent's output to prepare progress, risks and a summary. The page clears manually entered tokens after each request.
4. In [run history](runs.md) at `/#runs`, administrators and auditors can search the same ID to inspect the pause and continuation. Look for 已复用 on cached nodes and compare usage in 模型与成本. Administrators cannot resume another user's request.

Use synthetic data in the demo. Its in-memory records disappear on exit. Use a persistent store for recovery across restarts.

## runPublished

In the [deployment scaffold](studio-deploy.md), set a top-level `recovery` field in the protected `.studio/sessions.json` to a random 64-character lowercase hexadecimal key. Use the same key across replicas for the tenant. Production defaults to disabled. Keep the file out of version control.

Keep the existing model, plugin and authorization configuration. In the example, `workflowPool` uses [the tenant's PostgreSQL workflow role](postgres.md#durable-approval). The trusted backend provides `runAgent`, `who` and `authorize`. Publish the `brief` app first. Choose the environment variable name in your host.

```js
import { createEnterpriseConsole } from '@yuhangwu97/dsh-app-studio'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'

const tenant = 'east'
const recovery = process.env.EAST_RECOVERY_KEY
if (!recovery) throw new Error('Missing recovery key')
const instance = createEnterpriseConsole({
  tenant, store: postgresCheckpointStore({ tenant, pool: workflowPool }),
  studio: { agent: runAgent, recovery }
})

const request = { id: 'brief', requestId: crypto.randomUUID(), input: 'The contract is signed.' }
const call = checkpoint => instance.runPublished(who, { ...request, checkpoint }, authorize)
const first = await call('pause')
console.log(first.checkpoint)
```

Keep the original request ID before dispatch and protect the input according to your data policy. After restarting, reconstruct `call` with the same tenant configuration, identity and original `request`. The two calls below represent separate user actions.

```js
const snapshot = await call('status')
console.log(snapshot.checkpoint)

// Only after explicit confirmation, once the old run stopped in paused or ready
const result = await call('resume')
console.log(result.revision, result.approvalId, result.checkpoint)
```

`runWithApiKey(token, request, allow)` accepts the same `request.checkpoint` field. Direct calls to `runPublished(who, request, authorize, signal?, sessionFingerprint?)` bind to the tenant and user by default. To isolate sessions, supply a stable server-generated session fingerprint as the fifth argument. Revalidate the current session and app access on every call.

## HTTP contract

Use the existing `POST /api/apps/:id/run` endpoint. This progress query requires the original request ID, input, tenant, origin and token.

```sh
curl -sS "$APP_ORIGIN/api/apps/brief/run" \
  -H "Authorization: Bearer $APP_TOKEN" \
  -H 'X-Console-Tenant: east' -H 'Content-Type: application/json' \
  -d '{"requestId":"brief-482","input":"The contract is signed.","checkpoint":"status"}'
```

| checkpoint input | Behavior |
| --- | --- |
| Omitted | Runs normally without creating a checkpoint. A request ID already reserved by a checkpoint cannot be reused for a normal execution |
| `start` | Creates a new checkpoint, records progress and runs through completion |
| `pause` | Starts a new request and pauses after the first top-level layer unless the workflow has finished |
| `status` | Reads progress without running nodes or appending a run record |
| `resume` | Continues the original request, submitting any review, usage receipts and run record on completion |

Pause and status responses include `output: ""`, `trace: []` and `approvalId: null`. A successful continuation returns the usual final output, trace and approval ID. HTTP also includes `requestId`. A sample `checkpoint` object follows.

```json
{
  "status": "paused",
  "completed": ["start"],
  "expiresAt": "2027-01-02T08:00:00.000Z"
}
```

| checkpoint.status | Next action |
| --- | --- |
| `paused` | The first layer finished. The user can resume |
| `ready` | The last recorded boundary permits continuation. Confirm the previous execution stopped before resuming |
| `unknown` | `pending` identifies a model, plugin or the final `@commit`. The operation may still be running or its acknowledgement may be lost. Check later and reconcile provider receipts, approvals, charges and business writes by request and node ID if it remains unresolved. Do not resend |
| `complete` | Committed. The status query does not return the original result. Further continuations are rejected |
| `expired` | The 24-hour recovery window elapsed. Expiration does not delete the stored record |

Failures retain their usual error codes. Query `status` first. Disabled recovery returns `NOT_CONFIGURED`. Duplicate starts, missing records and blocked continuations return `REVISION_CONFLICT`. Mismatched identity, input or authorization denies access. A wrong encryption key or damaged record stops processing. Preserve the original record for investigation.

## Storage and execution guarantees

- Generate a random 32-byte key encoded as 64 lowercase hexadecimal characters. Inject it from server-side secret management and keep it consistent across replicas for this tenant. Resolve outstanding runs before rotation. `recovery: true` creates an ephemeral per-instance demo key.
- Each member, tenant, app and request ID maps to a separate AES-256-GCM encrypted `console.recovery.v2.` record (`console.recovery.v2.` + sha256([tenant, user, app, requestId])). The per-member namespace prevents another member from pre-occupying a client-chosen request ID; stored scope checks are unchanged. Pending `console.recovery.v1.*` rows are unreachable after upgrading: restart pending checkpointed runs (resume returns `409 REVISION_CONFLICT` until a fresh start) and delete legacy keys after draining. Model and plugin outputs can contain input or privileged data. Successful finalization drops intermediate outputs and temporary receipts, retaining a replay guard. The host owns storage access, backup retention and cleanup. Deleting a record also removes its replay guard.
- HTTP binds to the original credential. A different token, rotated API key, user or tenant cannot take over. The built-in SSO bridge checks the session cookie and a random per-session CSRF bearer. Its in-memory session disappears on restart. A new login cannot resume the old SSO request even with persistent checkpoints. Demo tokens are fixed and local only.
- Resume rechecks the serving release, plugin grants, membership, tenant pauses, app disablement, model configuration and any referenced tenant library version and vector settings. Keep custom host adapters compatible.
- Set `refreshOnResume: true` only for read-only plugins without side effects. Recovery calls them again to check current resource permissions and verifies the returned output fingerprint. Changed results block reuse. The flag is part of the plugin grant pin. Never set it on a write operation.
- [Mappings and branches](flow-controls.md) are recomputed and checked against the original output and selected edges. Replaying a fallback preserves its review decision.
- Checkpointed runs serialize branches and team members. Completed model and ordinary plugin calls reuse outputs by full node path, including loop iterations, team members, the coordinator and nested flows. Retrieval runs again to verify the result fingerprint and can incur embedding fees. Changed evidence or routes block reuse. Ordinary runs retain their existing parallelism.
- An atomic compare-and-swap claims each model or ordinary plugin call before dispatch. Unconfirmed results after an exception, invalid output or process crash stay locked. Downstream idempotency keys should include tenant, app, user, request ID and full node ID. Consult provider records for charges during a pause, before local receipts commit.
- For a separate human decision use [approvalCheckpoint](checkpoint.md). For custom sequential or durable tasks see [workflows](workflow.md) (`workflow()` / `workflow({ durable })`) and the low-level [durableWorkflow](durable.md) builder.
