# Errors

中文说明: [errors.zh-CN.md](errors.zh-CN.md)

DSH App SDK uses one error model across the host runtime, the HTTP/SSE gateway, and the browser client. Every failure is a `DshError` with a stable code, a secret-free hint, a documentation link, a retry flag, and an HTTP status.

`AppError` is an alias of `DshError` (the same class object). Existing code that constructs `new AppError(...)`, checks `instanceof AppError`, subclasses it, or matches the `CODE · detail` message format keeps working.

```ts
import { AppError, DshError } from '@yuhangwu97/dsh-app-sdk'

AppError === DshError // true
new AppError('DENIED') instanceof DshError // true
```

## Fields

| Field | Type | Description |
| --- | --- | --- |
| `code` | `DshErrorCode` | Stable machine-readable code from the table below. |
| `message` | `string` | `CODE` or `CODE · detail`. `detail` is host-supplied context, never a raw upstream body or secret. |
| `detail` | `string \| undefined` | The optional second constructor argument, kept for logging without being mixed into `hint` or `docUrl`. |
| `hint` | `string` | Stable, actionable default sentence for the code; overridable per instance. |
| `docUrl` | `string` | Link to the matching `### CODE` section in this document. |
| `retryable` | `boolean` | Whether retrying can succeed without changing the request. Treat it as guidance; see [Retrying](#retrying). |
| `status` | `number` | HTTP status used by the gateway; defaults per code and overridable. |
| `requestId` | `string \| undefined` | Correlation id set by the gateway/client when the error crosses a request boundary. |
| `cause` | `unknown \| undefined` | Underlying failure for logging only; it is never serialized into `message`, `hint`, or HTTP responses. |

The constructor is `new DshError(code, detail?, options?)` (or `new AppError(...)`):

```ts
const error = new DshError('TENANT_BUSY', 'maxConcurrent=2', {
  hint: 'Wait for the current request to finish, then retry.',
  requestId: 'req_123',
  cause: upstreamError,
})
```

Options override the per-code defaults; `hint`, `docUrl`, `retryable`, and `status` are ignored when they have the wrong runtime type or an invalid value (for example a status outside 400–599). Omitted or invalid values fall back to the defaults, so an error always carries complete metadata. Unknown codes are accepted for compatibility and fall back to a generic hint and 500 status; the gateway maps them to `RUNTIME_FAILED`.

`DSH_ERROR_CODES`, `DSH_ERROR_DEFAULTS`, and `isDshErrorCode()` are exported from `@yuhangwu97/dsh-app-sdk/contracts` for tooling that needs the complete table.

## Catching and branching

```ts
import { DshError, createAgent } from '@yuhangwu97/dsh-app-sdk'

try {
  await agent.run('Refund order A41')
} catch (error) {
  if (!(error instanceof DshError)) throw error

  switch (error.code) {
    case 'DENIED':
      // Check the principal's grants before asking again.
      break
    case 'MODEL_UNAVAILABLE':
    case 'TENANT_BUSY':
      // Retry only an idempotent read, with backoff.
      break
    case 'MISSING_RECEIPT':
      // A required business tool did not confirm execution.
      break
    default:
      console.error(error.code, error.hint, error.docUrl, error.requestId)
  }
}
```

- Branch on `code`, not on message text.
- Show `hint` and `docUrl` to operators and developers; do not parse `message`.
- Use `retryable` and `status` for transport policy, not `instanceof` hierarchies.
- In the browser client, `ClientError` (exported from `@yuhangwu97/dsh-app-sdk/client`) extends `DshError`, keeps the same `code`/`status`/`requestId` shape, and reports `message === code`. Client-only codes that never come from the server are `CLIENT_ABORTED`, `INCOMPLETE_STREAM`, `INVALID_RESPONSE`, `NETWORK_ERROR`, `RESPONSE_TOO_LARGE`, `TOKEN_ERROR`, and `UPLOAD_FAILED`; they fall back to the generic hint and are not accepted from gateway responses.

## Retrying

`retryable` is true only for failures that are plausibly transient: `MODEL_UNAVAILABLE`, `RUNTIME_FAILED`, `TENANT_BUSY`, and `TIMEOUT`.

- Retrying is safe only for idempotent reads. An agent run, team run, or tool call can have executed business side effects before failing; do not automatically replay it.
- Approval-gated writes use receipts and explicit reconciliation (`durableWorkflow`, `approvalCheckpoint`, `createToolApprovals`). A `MISSING_RECEIPT`, `TOOL_FAILED`, or `RUNTIME_FAILED` after a write is dispatched must be reconciled against the downstream record, not retried.
- `QUOTA_EXCEEDED`, `MEMORY_CONFLICT`, and `REVISION_CONFLICT` require state to change before a retry can succeed; re-read the quota window, conversation, or revision first.
- `ABORTED` means the caller cancelled or the deadline expired; start a new request if the work is still needed.

## HTTP mapping

The gateway accepts only the codes below and returns `{"error":{"code":"...","completed"?:...}}` with the default status. Unknown codes and non-`DshError` failures become `RUNTIME_FAILED` with status 500, so raw upstream errors and details never reach a client. `UNAUTHORIZED`, `NOT_FOUND`, `METHOD_NOT_ALLOWED`, `BODY_TOO_LARGE`, and `UNSUPPORTED_MEDIA_TYPE` are raised by the HTTP boundary itself; `TIMEOUT` marks a request deadline.

## Code reference

| Code | HTTP | Retryable | Hint |
| --- | ---: | :---: | --- |
| `ABORTED` | 504 | no | The request was cancelled or its deadline expired; start a new request if the work is still needed. |
| `BODY_TOO_LARGE` | 413 | no | Reduce the request body below the configured limit. |
| `DELEGATION_LIMIT` | 502 | no | Raise the delegation budget or reduce the team's assigned tasks. |
| `DENIED` | 403 | no | The authenticated principal is not authorized for this resource; verify grants or ask an administrator. |
| `INSTALL_FAILED` | 500 | no | Check package availability, pins and network access, then reinstall the plugin. |
| `INSUFFICIENT_EVIDENCE` | 422 | no | Add authorized knowledge sources or narrow the question; never answer without validated citations. |
| `INVALID_INPUT` | 400 | no | Check the request fields and value ranges, then retry with a corrected input. |
| `INVALID_OUTPUT` | 502 | no | The model or tool returned data that failed schema validation; review the output schema before retrying. |
| `MEMORY_CONFLICT` | 409 | no | Reload the conversation memory and retry against the current version. |
| `METHOD_NOT_ALLOWED` | 405 | no | Use the documented HTTP method for this route. |
| `MISSING_RECEIPT` | 502 | no | Confirm the required business tool executed and returned a receipt before completing the run. |
| `MODEL_LIMIT` | 502 | no | Raise the model-call budget or reduce the number of tool steps. |
| `MODEL_UNAVAILABLE` | 502 | yes | Retry later, or check the provider endpoint and model routing configuration. |
| `NOT_CONFIGURED` | 503 | no | Configure the required credential, model, knowledge source, or optional DSH dependency. |
| `NOT_FOUND` | 404 | no | Check the endpoint path; only documented gateway routes are available. |
| `PLUGIN_CAPABILITY_MISSING` | 500 | no | Install the declared DSH plugin version and verify its tools are registered. |
| `PLUGIN_CONFLICT` | 409 | no | Remove or rename the conflicting plugin or tool, then retry. |
| `QUOTA_EXCEEDED` | 429 | no | Wait for the quota window to reset or raise the tenant allowance. |
| `REVISION_CONFLICT` | 409 | no | Reload the latest revision and submit the change against it. |
| `RUNTIME_FAILED` | 500 | yes | Inspect host logs and the optional DSH installation; retry only idempotent requests after a transient failure. |
| `TENANT_BUSY` | 429 | yes | Retry after other requests finish, or raise maxConcurrent for the tenant. |
| `TIMEOUT` | 504 | yes | Retry later or raise the configured timeout if the operation is idempotent. |
| `TOOL_FAILED` | 502 | no | A business tool failed before returning a verified receipt; inspect the tool result before retrying. |
| `UNAUTHORIZED` | 401 | no | Provide a valid bearer session token in the Authorization header. |
| `UNEXPECTED_TOOL` | 500 | no | Declare every tool the plugin registers in the manifest or remove the extra tool. |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | no | Send application/json with an optional UTF-8 charset and no content encoding. |

### ABORTED

The caller's `AbortSignal` fired or the run/request deadline elapsed. The runtime stops in-flight model calls and tool callbacks. Start a new request if the work is still needed; do not treat the partially completed work as a receipt.

### BODY_TOO_LARGE

The HTTP body exceeded `maxBodyBytes` (65,536 bytes by default; larger limits apply to the task, inbox, conversation, and model-cost listeners). Reduce the payload. `Content-Length` is checked before reading, and the size is enforced again while streaming.

### DELEGATION_LIMIT

The agent team reached `maxDelegations` before the required task completed. Raise the budget or reduce the team's assigned tasks. A receipt is not implied, so do not complete the workflow automatically.

### DENIED

The principal is not authorized for the tenant, resource, tool, or operation. Authorization is re-checked throughout the request; a revoked grant or role produces the same code. Verify grants or ask an administrator. Do not retry with the same credentials.

### INSTALL_FAILED

A plugin or package installation step failed. Check package availability, pinned versions, network access, and the install target, then reinstall. No plugin code from the failed install is trusted or loaded.

### INSUFFICIENT_EVIDENCE

`askKnowledge` produced no answer, an answer that failed validation, or citations that no longer match the passages the model saw (content or revision changed). Add authorized knowledge sources or narrow the question; never answer without validated citations. The gateway returns 422.

### INVALID_INPUT

A field is missing, has the wrong type, exceeds a bound, or exposes an unsupported schema shape. Check the request fields and value ranges, then retry with a corrected input. This includes unsupported tool parameter schemas and overly large arguments.

### INVALID_OUTPUT

The model, tool, connector, or gateway returned data that failed schema validation (for example `INVALID_OUTPUT` from `askKnowledge` when the model did not return the required JSON shape). Review the output schema and the tool's return value before retrying.

### MEMORY_CONFLICT

A conversation memory update raced with another write. Reload the conversation memory and retry against the current version. The gateway returns 409.

### METHOD_NOT_ALLOWED

The route exists but does not accept that HTTP method. Use the documented method (`POST` for gateway operations; `GET` for enabled health and metrics endpoints). The response includes an `Allow` header.

### MISSING_RECEIPT

A tool declared in `requiredTools` did not execute, or the plugin call did not produce the expected tool receipt before the model finished. Confirm the required business tool executed and returned a receipt before completing the run.

### MODEL_LIMIT

The agent, team, or durable step reached its `maxModelCalls` budget. Raise the model-call budget or reduce the number of tool steps. This is a policy limit, not a provider outage.

### MODEL_UNAVAILABLE

The upstream model endpoint was unreachable, returned a non-2xx response, or rejected the loopback bridge request. Retry later, or check the provider endpoint and model routing configuration. Retry only idempotent requests; the gateway maps this to 502 (see the [HTTP mapping](#http-mapping)).

### NOT_CONFIGURED

A required credential, model, knowledge source, host callback, or optional DSH dependency is missing. Configure the required credential, model, knowledge source, or optional DSH dependency. The gateway returns 503.

### NOT_FOUND

The HTTP path is not a documented gateway route. Check the endpoint path; only documented gateway routes are available.

### PLUGIN_CAPABILITY_MISSING

A declared DSH plugin is not installed, its pinned version is incompatible, or an expected tool is missing from the registered inventory. Install the declared DSH plugin version and verify its tools are registered.

### PLUGIN_CONFLICT

A plugin or tool name collides with a host tool, another plugin, or the SDK's reserved IDs. Remove or rename the conflicting plugin or tool, then retry.

### QUOTA_EXCEEDED

The shared tenant quota, budget, or size allowance is exhausted. Wait for the quota window to reset or raise the tenant allowance. Do not automatically retry writes.

### REVISION_CONFLICT

The document, approval, or application revision changed since it was read; for partial sync responses the completed prefix is returned with the conflict. Reload the latest revision and submit the change against it.

### RUNTIME_FAILED

A host-side runtime, DSH child process, sandbox, or unexpected callback failure occurred. Inspect host logs and the optional DSH installation; retry only idempotent requests after a transient failure. Details never include raw upstream error bodies.

### TENANT_BUSY

The tenant reached `maxConcurrent` active operations. Retry after other requests finish, or raise `maxConcurrent` for the tenant. The gateway returns 429.

### TIMEOUT

The request deadline elapsed (gateway `timeoutMs`, run timeout, or client idle timeout). Retry later or raise the configured timeout if the operation is idempotent. A timed-out write is not a failed write; reconcile before retrying.

### TOOL_FAILED

A business tool threw or returned an error before producing a verified receipt. A failed tool may still have executed side effects. Inspect the tool result before retrying; approval-gated writes require receipt reconciliation.

### UNAUTHORIZED

The HTTP `Authorization` header is missing or malformed, or the session is not a bearer token. Provide a valid bearer session token in the Authorization header. The gateway also sends `WWW-Authenticate: Bearer`.

### UNEXPECTED_TOOL

The model called a tool that is not in the host's allowed tool inventory, or a plugin registered an undeclared tool. Declare every tool the plugin registers in the manifest or remove the extra tool.

### UNSUPPORTED_MEDIA_TYPE

The request body is not `application/json` (optional `charset=utf-8`), or a content encoding such as gzip was used. Send application/json with an optional UTF-8 charset and no content encoding.

## Security notes

- `hint` and `docUrl` defaults are static strings generated from the code; they never contain request data, credentials, prompts, tool results, file paths, or provider errors.
- `detail` is included in `message` only. Hosts should keep secrets and raw upstream bodies out of `detail`; the SDK folds unexpected errors into `RUNTIME_FAILED` at the HTTP boundary and exposes only `{ error: { code, completed? } }`.
- The browser client and server share one error module with no Node.js imports, so the same codes and defaults apply in both environments.
- When logging, prefer `code`, `requestId`, and `hint`; treat `cause` as sensitive diagnostic data.
