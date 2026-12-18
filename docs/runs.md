# Agent teams and run history

Assign the same project update to a fact checker and a risk analyst. A coordinator combines their reports. Once published, the console can inspect the path and latency of a specific employee request without invoking models, plugins or approvals again.

To continue after failure, enable [workflow checkpoints](recovery.md) before the first call. Filter by 含断点记录 to inspect multiple attempts under one request ID. The original caller checks live progress and confirms continuation on the employee page.

## Follow a request

1. Follow the [studio guide](studio.md) to start the workspace. As an administrator, install 会议纪要 and open the editor. Select the final Agent and click 多 Agent.
2. Edit the two prefilled assignments or add more roles. Specify the coordinator task. Click 填入示例, then 试运行 and expand the team step to inspect each prompt. Preview neither calls a model nor creates a run record.
3. [Publish the app](publishing.md). From the employee page, submit “The contract is signed. Delivery is pending confirmation.” Copy the request ID. Refresh the console, open `/#runs` and filter by that ID.
4. Click a node, move the slider or use 上一步 and 下一步. The timeline shows offsets and durations. Parallel tasks overlap and the team span includes its members. Adding individual durations would overstate elapsed time.
5. Inspect the same ID in 模型与成本. The local demo simulates usage by counting characters. Check [providers, rates and budgets](model-center.md) before enabling live calls.

To inspect a failed path, install 制度问答 in a demo tenant with an empty library. Choose 企业知识库 on the retrieval step and leave the error route off. Publish, submit a request as an employee and refresh. Filter by 执行失败 and select 定位失败 to find `INSUFFICIENT_EVIDENCE`. Add readable material and submit a new request with a fresh ID.

![Run history and step playback](assets/studio-runs.png)

## StudioStep

![Team node on the canvas](assets/studio-team.png)

This server example assumes an existing tenant console called `instance`, a verified administrator `admin` and a dedicated app named `summary`. It replaces the draft without updating the published release.

```js
const steps = [{
  kind: 'team',
  label: 'Project review',
  members: [
    { id: 'facts', role: 'Fact checker', task: 'List confirmed facts and dates.' },
    { id: 'risk', role: 'Risk analyst', task: 'List risks and open questions.' },
  ],
  instruction: 'Group the reports into facts, open questions and actions.',
}]

const { version } = await instance.view(admin)
const preview = await instance.runStudio(admin, {
  id: 'summary', steps, version, input: 'The contract is signed. Delivery is pending confirmation.',
})
console.log(preview.trace[0].children?.map(row => row.id))
await instance.apply(admin, { type: 'flow', id: 'summary', version, steps, publish: false })
```

| Field | Contract |
| --- | --- |
| `kind: 'team'` | Top-level linear step or graph node. Subflows cannot contain teams. Graph nodes also need `id`, `x`, `y` and `next` |
| `members` | Two to four members with distinct IDs and roles. IDs use 1–64 ASCII letters, digits, hyphens or underscores |
| `role`, `task` | Required role name and assignment, up to 40 and 600 characters respectively. Role uniqueness is case-insensitive |
| `instruction` | Required coordinator task, up to 600 characters. A completed team uses one Agent execution per member plus one coordinator, all counting toward the expanded limit of 32 steps |

## StudioContext

- Members independently receive the same node input. To mask contact details first, place an approved redaction step before the team. The coordinator receives a JSON string containing `context` and `reports: [{role, output}]` in configuration order. Only the coordinated output continues downstream. The coordinator input and each individual response are limited to 16,000 characters.
- All roles share the caller's `principal` and the tenant's current model adapter. The host receives optional `ctx.role` plus the role and task in `ctx.instruction`. Never treat roles as permissions. Shared context is scoped to the current run. Any cross-request memory belongs to the host.
- A team alone in its layer can run up to four members in parallel. When sharing a layer with other active nodes, the team dispatches members sequentially. Access is rechecked before and after each assignment. A failed assignment stops coordination. Already dispatched calls may incur charges. Avoid blind retries.
- The example produces `ctx.nodeId` paths `step-1/facts`, `step-1/risk` and `step-1/@lead`. Include the tenant, app, actor, request ID and full path in idempotency keys. Keep credentials, secrets and user text out of identifiers.

## instance.view

The management API `GET /api/state` and SDK `instance.view(who)` expose `runs` to tenant administrators and auditors only. Use a `requestId` from the employee response.

```js
const { runs } = await instance.view(admin)
const row = runs?.find(item => item.app === 'summary' && item.requestId === requestId)
if (row) {
  console.log(row.revision, row.status, row.durationMs)
  for (const step of row.nodes) {
    console.log(step.id, step.offsetMs, step.durationMs, step.code ?? step.status)
  }
}
```

| Field | Meaning |
| --- | --- |
| `app`, `revision`, `requestId` | App ID, the release actually used and the request key. During a canary, check the served revision separately from the latest draft |
| `at`, `durationMs` | Start time and elapsed milliseconds up to record creation, excluding the client network round trip |
| `status`, `code` | `ok`, `failed` or `paused`. Failures carry an allowlisted code. Unknown exceptions become `RUNTIME_FAILED` |
| `checkpoint` | Optional snapshot of this attempt with status, completed paths, expiry and an optional pending path. Later attempts leave older records unchanged |
| `nodes[].route` | Optional [route decision](flow-controls.md#onlyonerror) for conditions, fallbacks and review. Confirm actual submission using the returned `approvalId` and approval records |
| `nodes` | Entered nodes in start order with `id`, `kind`, `offsetMs`, `durationMs`, `status` and optional `code`. Repeated and nested work has its own spans. Untaken branches are omitted. On resume, `reused: true` identifies a saved model or plugin result. Its duration includes current validation and excludes the original call |

The console keeps the last 100 published executions per tenant. Records exclude request bodies, retrieved passages, prompts, raw exceptions and responses. Requests rejected before execution do not create records. Successful records share the run commit. A failed run gets a separate best-effort write which can be lost to contention or a storage outage. If the nodes succeeded but the run failed, inspect final authorization and state persistence. Use separate systems for production auditing, long-term retention, billing and reconciliation.
