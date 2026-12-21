# Scheduled applications

Run a published app on an interval or at a daily time. For example, an employee with ticket access can produce a daily backlog summary at 09:00. Each job reuses a fixed input. Fetch fresh data in an authorized plugin or retrieval step. The scheduler does not forward generated text to other systems.

## Schedule a first run

1. Start `npm run studio` using the [canvas guide](studio.md). As the demo administrator, install and publish Meeting notes (会议纪要). Use member `yan` in this in-memory demo. Jobs disappear on restart. [Local Docker](studio-deploy.md) uses member `employee` and durable storage.
2. Open 定时任务 → 创建任务. Select the app and member. Enter “Lin will submit the proposal by Friday. Extract the next action.” Choose a five-minute interval and select 创建并启用. The first run is due after one interval.
3. Select 立即运行 to run once now. The app uses the live release for that member, including canary routing. Real model and plugin calls may incur charges. A manual run leaves the next future slot in place.
4. Refresh and check the next run and 调度记录. Use the request ID to find [run details](runs.md) and [model usage](model-center.md). Click the job name to review its input. The list uses browser time for timestamps. Daily rules show their configured zone.
5. Pause or remove the demo job. To replace an app, member, input or cadence, pause the old job and verify that it has no outstanding calls before creating its replacement.

Click an underlined request ID to inspect the matching run. Older IDs remain available in the schedule history after their runs leave the 100-run window.

![Scheduled runs and event history](assets/studio-schedules.png)

## Enable production workers

- In [production Docker](sso.md), add `"schedules": true` at the top level of `.studio/sessions.json`. Check the employee mapping in `sso.app.users` and app permissions in `grants`, then redeploy. The bundled mapping loads at startup. Integrate a live directory for immediate revocation.
- In a generated project, enable individual tenants with `createStudioHost({ tenants: [{ ...tenantOptions, schedules: true }] })`. In a custom process call `const stop = host.startWorkers()` once and `await stop()` before shutdown. The generated server starts workers for you.
- Each tenant can keep 64 jobs, including paused ones. Use the same [durable checkpoint store](onboarding.md), grants and synchronized clocks across replicas for each tenant. Stopping workers leaves jobs intact. They check overdue jobs at startup. Pause jobs individually before retiring the worker.

## createStudioScheduler

For a custom Node.js backend, use an existing [EnterpriseConsole](studio.md#createenterpriseconsole) named `instance`, its tenant's checkpoint `store`, and your live authorization service `grants`. Obtain `admin` and `checkAdminSession` from a trusted server session. The guard must throw if the session is no longer valid.

```js
import { createStudioScheduler } from '@yuhangwu97/dsh-app-sdk/tooling'

const scheduler = createStudioScheduler({
  console: instance,
  store,
  allow: (who, app, signal) => grants.canRun(who, app, signal),
  onError: error => console.error(error.code),
})
const stop = scheduler.start()
```

The owner must remain an active tenant administrator. Automatic runs do not retain an administrator token. The scheduler reuses the employee service's `allow` policy. Creation, resumption and execution require an active ordinary member, an enabled published app and a running tenant. Checks repeat between steps. A disabled member or a revoked grant stops execution at the next failed check. Signing out of the management UI leaves jobs enabled.

## scheduler.view

`await scheduler.view(admin)` returns `{ tenant, version, jobs, events }`. The management route `GET /api/state` includes the same data under `schedules`. Timestamps such as `nextAt` and `last.startedAt` use Unix milliseconds. Use `nextAt` for enabled, idle jobs. The latest 200 scheduling events identify the actor, job, member, app and applicable request ID or error code. System events have `actor: null`.

The job stores its fixed input, visible to tenant administrators. Keep secrets and sensitive personal data out of inputs. Restrict access to storage and backups and disable request and response body logging on management routes. Scheduling events omit model output.

## scheduler.manage

`scheduler.manage(admin, command, checkAdminSession?, signal?)` corresponds to `POST /api/schedules` on the management origin. Use an administrator session, `X-Console-Tenant` and a JSON body. For every operation set `scheduleVersion` to the latest `schedules.version`. An optional console `version` is checked on create, resume and run. On `REVISION_CONFLICT`, refresh and reconcile the result before submitting anything else.

```js
const { version } = await scheduler.view(admin)
const { id } = await scheduler.manage(admin, {
  type: 'scheduleCreate', scheduleVersion: version,
  name: 'Daily backlog', app: 'triage', user: 'worker',
  input: 'Use the ticket plugin to summarize open tickets by owner.',
  rule: { kind: 'daily', time: '09:00', zone: 'UTC+08:00' },
}, checkAdminSession)
```

Replace app and member IDs with authorized values. Daily rules take a 24-hour `HH:mm` time and a fixed zone, either `UTC` or `UTC+08:00`. Interval rules use `{ kind: 'interval', minutes: 30 }` with an integer from 1 to 10080.

| type | Additional fields | Result |
| --- | --- | --- |
| `scheduleCreate` | `name, app, user, input, rule` | Use 1–64 characters for the name and 1–2000 for input. Enables scheduling and returns `{ id }` |
| `scheduleRun` | `id` | Requires an enabled, idle job. Returns `{ id, last }`. Inspect `last.status` for the outcome |
| `schedulePause` | `id` | Stops new triggers. External calls already sent may continue |
| `scheduleResume` | `id` | Requires an idle job. The acting admin becomes the owner and the cadence restarts from now |
| `scheduleRemove` | `id` | Removes an idle job and retains recent events |
| `scheduleResolve` | `id, requestId` | After investigation, releases a stale claim, records `unknown` and keeps the job paused |

When an app includes a review step, a successful run records a pending review. Use `last.approvalId` to check its decision separately.

## scheduler.tick

`await scheduler.tick(signal?)` scans once, handles due jobs in order and returns their receipts. Invoke it from an external worker or call `scheduler.start(intervalMs = 15000)` to scan immediately and poll at intervals from 1000 to 3600000 ms. The timer alone will not keep Node alive. Before shutdown, `await stop()` cancels polling and waits for the current poll. Authorization and execution adapters must honor cancellation signals.

- Each trigger first stores a request ID and `running` using atomic compare-and-swap. Only the replica winning that claim executes the run. Polling and execution introduce delays. Overdue slots collapse into one run. Slots missed during execution are skipped.
- Each run has a 60-second cancellation deadline. Failure or cancellation pauses the job. Even a `failed` run may have triggered a plugin or incurred charges. Reconcile upstream records after a timeout.
- If a worker crashes after claiming or fails to persist the result, the job stays blocked. After 90 seconds, refresh to see 待核查. Verify by request ID that execution has ended and reconcile its effects before selecting 确认已核查. Use 恢复 separately to resume. The 90-second threshold only enables manual review.
- Use tenant, app, member, request ID and node path in idempotency keys for external writes. External systems do not share a transaction with the scheduler.
