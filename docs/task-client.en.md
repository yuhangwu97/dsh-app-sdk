# Resume a task after a page reload

Use [SDK v0.12.0](quickstart.md) on the server with the matching [standalone client](light-client.en.md) or the full SDK’s `/client` entry. Use Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+) in a [v0.8.0 checkout](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.8.0). Start the [offline example](../examples/task-ui/server.mjs) from the repository root.

```sh
npm ci --ignore-scripts
npm run build:core
node examples/task-ui/server.mjs
```

Open the printed URL. Click **开始查询** and reload the page. The task ID stays in the URL fragment. The page reads the same task until the policy arrives. Try cancelling a second task. This in-memory fixture resets on process exit. For recovery across restarts see [durable scheduling](app-worker.en.md).

## Go and Python HTTP clients

These client methods are available on `main` and are absent from v0.8.0. Build the client and gateway from the same `main` commit, mount `POST /v1/tasks` explicitly, and use the current user's bearer session. All four operations use JSON.

| Operation | Go | Python `Client` / `AsyncDshClient` |
| --- | --- | --- |
| `start` submits once and returns the task state | `StartTask(ctx, taskID, request)` | `start_task(task_id, input)` |
| `status` reads the task state once | `TaskStatus(ctx, taskID)` | `task_status(task_id)` |
| `cancel` requests cancellation and returns the current task state | `CancelTask(ctx, taskID)` | `cancel_task(task_id)` |
| `result` reads the authorized text of a completed task | `TaskResult(ctx, taskID)` | `task_result(task_id)` |

Generate and save a `taskId` for the current tenant and user before submitting once. After a disconnect, timeout, or lost response, use the same identity and original `taskId` to check status. The clients never resend a submission automatically. Use `taskId` for all four task operations. When the task is `pending_approval`, its `runId` belongs to the separate approval flow. `open` and `watch` are available only in the TypeScript client.

To submit in Go, use a saved `taskID` and a configured `*dshapp.Client`.

```go
if _, err := client.StartTask(ctx, taskID, dshapp.AppRequest{Input: "Check the policy for order A41"}); err != nil {
    return err
}
```

On reconnect, read the original task. Once it completes, retrieve the text from a gateway configured to authorize result reads.

```go
state, err := client.TaskStatus(ctx, taskID)
if err != nil {
    return err
}
if state.Status == "completed" {
    result, err := client.TaskResult(ctx, taskID)
    if err != nil {
        return err
    }
    fmt.Println(result.Text)
}
```

The Python example uses the synchronous `Client`. `AsyncDshClient` uses the same method names and arguments with `await` on each call.

```python
# First submission, with task_id already saved.
client.start_task(task_id, "Check the policy for order A41")

# Start here on reconnect, using the saved task_id.
state = client.task_status(task_id)
if state["status"] == "completed":
    print(client.task_result(task_id)["text"])
```

## tasks.handler

Mount [POST /v1/tasks](composed.openapi.json) explicitly. Supply the composed app config, store, scheduler and receipt service.

```ts
import { createServer } from 'node:http'
import { createAppTasks } from '@yuhangwu97/dsh-app-sdk/app'

const tasks = createAppTasks(config, {
  name: 'orders', version: '1', store, scheduler,
  readResult: ({ owner, deliveryId }, signal) =>
    receipts.readAuthorizedText(owner, deliveryId, signal),
})
createServer(tasks.handler).listen(4320, '127.0.0.1')
```

- The bearer session determines user and tenant. Only `start`, `status`, `cancel` and `result` are public actions. Worker claims and approvals remain host operations.
- Commit the result and receipt together under `deliveryId` in `scheduler.deliver`. On every read, authorize the underlying records and citations again. Return only public `{ text }` or `null` to deny access. Task rows never store answers. Reading an incomplete result returns `REVISION_CONFLICT`. A missing reader returns `NOT_CONFIGURED`.
- Status includes a task ID, phase and optional attempt number. For `recovery: 'review'`, wait for receipt reconciliation. For `pending_approval`, hand off the run ID to the separate approval flow. Close workers with `await tasks.close()`.

<a id="knowledge-history"></a>
### Protected knowledge results

When a [registered source](app-presets.en.md) only supports `search`, return `{ text, query }` from the server's `readResult` for standalone tasks. Scheduled workers receive the private query as `knowledge?.query` in the fourth argument of `scheduler.deliver(ref, result, signal, knowledge)`. Never log or forward that argument. For manual claims, retain the query at submission. Keep the original query, or the original task input if no query was supplied, under `deliveryId` in a protected store with a retention limit. The SDK checks the query digest and reruns retrieval under current permissions. The client receives only the text. Tasks inside conversations try the original turn input first. Sources supporting `reload` can keep returning `{ text }`. Missing, expired or unverifiable evidence blocks delivery.

## createTaskClient

```ts
import { createTaskClient } from '@yuhangwu97/dsh-app-sdk/client'

const tasks = createTaskClient({ baseURL: '/ai', token: getSessionToken })
const taskId = crypto.randomUUID() // Save it for this user before submission.
await tasks.start({ taskId, input: 'Check the policy for order A41' })
```

After reload, reuse the ID with the same authenticated identity. Clients in app mode also expose `client.tasks`.

```ts
const task = tasks.open(taskId)
for await (const state of task.watch({ signal })) {
  if (state.status === 'completed') console.log((await task.result({ signal })).text)
}
```

Polling defaults to once per second. Set `intervalMs` between 250 and 60000. Only changes are emitted. Only status reads retry on network errors, timeouts or a busy tenant, with up to four backoff retries. Aborting a local subscription leaves the task running. Call `await task.cancel()` explicitly and inspect the returned status. This cannot undo external writes.

## followApproval

Use matching gateway and client versions, starting with v0.7.0, to follow the same task through a decision. By default, `watch` still stops at the approval handoff. Pass `followApproval: true` to `watch` or the React or Vue `useDshTask` hook to keep observing it. Only the independent reviewer uses [app.resume](tool-approval.en.md#appresume).

```ts
const task = client.tasks.open(savedTaskId)
for await (const state of task.watch({ signal, followApproval: true })) {
  if (state.status === 'pending_approval') {
    showProgress(state.approvalStatus === 'running' ? 'Checking receipt' : 'Awaiting review')
  } else if (state.status === 'completed') {
    showProgress((await task.result({ signal })).text)
  } else if (state.status === 'failed') {
    showProgress(state.approvalStatus === 'rejected' ? 'Rejected' : 'Failed')
  }
}
```

The task keeps the original approval link and checks access to the approval on every read. Only `pending_approval` exposes `runId`. If the outcome is uncertain, the task stays in that phase with `approvalStatus: 'running'`. Cancelling a task cannot revoke a handoff. The original reviewer should reconcile the receipt after confirming the attempt has stopped.

Read the final `{ text }` using server-side `tasks.result(session, taskId, signal)` or client-side `task.result({ signal })`. Both call `readResult({ owner, deliveryId, taskId, runId }, signal)`. For approved writes, use the optional `runId` to retrieve a freshly authorized business receipt. Ordinary tasks omit this field. Never present the original review summary as the final receipt. Polling cannot rerun the model, invoke the write or repeat `scheduler.deliver`.

## useDshTask

Both chat factories expose this hook. Call it inside a component. Unmounting stops local polling. Clear saved IDs and recreate the client when switching users. Pass a reactive options object or getters for changing task IDs in Vue.

```ts
const { useDshTask } = createReactChat(React)
function useOrderTask(taskId: string) {
  return useDshTask({ tasks, taskId, readResult: true })
}
```

Render `view.state`, `view.error` and `view.text`. Call `view.reconnect()` to subscribe again. See the [React page](../examples/task-ui/page.mjs).
