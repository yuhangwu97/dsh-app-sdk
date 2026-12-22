# Incremental knowledge sync

[中文指南](#中文指南) · [Example](../examples/sync.mjs) · [PostgreSQL setup](postgres.md) · [Document extraction](documents.md)

Use `syncKnowledge` in a **trusted ingestion job**. It accepts the original instance returned by `markdownKnowledge()` or `postgresKnowledge()`. The host assigns a tenant, a stable source identifier and stable document IDs. Store returned revisions in your source manifest. Keep the writer, manifest and sync operation out of reader-facing APIs.

Run `npm run build` and `node examples/sync.mjs` in the checkout for an offline demonstration.

## Preview, apply and replace

```js
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { syncKnowledge } from '@yuhangwu97/dsh-app-sdk/knowledge'

const index = markdownKnowledge()
const scope = { tenant: 'school', source: 'course-wiki' }
const manual = {
  op: 'upsert',
  id: 'manual',
  markdown: '实验报告每周五提交。',
  readers: ['alice'],
}
const batch = { ...scope, changes: [manual] }
const plan = await syncKnowledge(index, { ...batch, dryRun: true })
const first = await syncKnowledge(index, batch)
const revision = first.results[0].revision

// An unchanged source needs no rewrite or passage embeddings.
const repeated = await syncKnowledge(index, batch)
const second = await syncKnowledge(index, {
  ...scope,
  changes: [{
    op: 'upsert',
    id: manual.id,
    markdown: '实验报告改为每周三提交。',
    expectedRevision: revision,
  }],
})
```

The update preserves Alice's read access. Remove this specific version with an explicit change.

```js
await syncKnowledge(index, {
  ...scope,
  changes: [{ op: 'remove', id: manual.id, expectedRevision: second.results[0].revision }],
})
```

For a trusted PDF, DOCX or XLSX file, use `await documentToMarkdown({ filename, data })` to prepare the Markdown before sync. `importDocument` writes with a caller-defined revision and is a separate ingestion path. Choose one writer for each document ID.

## Contract

- One request accepts up to 100 changes with distinct document IDs. Omitted documents are left alone. An empty batch performs no writes. The default source is `default`. Multiple feeds in a tenant should each have their own source name and disjoint IDs.
- A create omits `expectedRevision`. A replacement or removal requires the current revision. Any supplied stale revision fails, including an otherwise identical update or removal of an absent document. A same-source retry without a revision succeeds only for an identical existing document or a new ID.
- On creation, omitting `readers` permits the whole tenant. On replacement it preserves the previous ACL. An empty array denies all readers. Changes to the ACL trigger a fresh revision and reindex the document.
- Equality uses Markdown with normalized line endings, the set of readers, and the embedding model ID and dimensions. A preprocessing change requires a new model ID. Reader order and duplicates do not matter. A matching fingerprint skips keyword indexing and embedding calls. Other whitespace changes count as edits.
- The response includes `dryRun`, counts for `created`, `updated`, `unchanged` and `removed`, and ordered `results` with `id` and `status`. Successful creates and updates return new revisions. Unchanged items return the existing revision. A dry run reports planned changes without issuing new revisions, computing embeddings or writing. It does not reserve a version.

## Consistency and access

Preflight checks the complete batch before the first write or embedding request. By default it rejects malformed bodies, duplicate IDs, missing or stale revisions with `INVALID_INPUT`. Manually managed documents, other sources and a mismatched PostgreSQL tenant or writer role raise `DENIED`. Even a dry run uses a tenant-bound `ingest` pool to inspect metadata. The server assigns the source. Its name alone does not grant access.

**Atomicity is per document.** Writes execute in input order. PostgreSQL verifies the writer and revision before embedding, then checks the revision again under a transaction lock before replacing all passages. The model call runs outside the transaction. A concurrent change can make a completed embedding unnecessary. If the model, storage or a later revision check fails, the call rejects and earlier commits remain. Reconcile those documents with the authoritative source before retrying. To recover a revision for an already applied upsert, preview the same body and intended ACL without `expectedRevision` and check for `unchanged`.

Treat revisions as opaque. Each write has a fresh random component, including after deletion and recreation. The existing passage schema stores the ownership and body fingerprints in the revision. The ACL comparison stays within the writer. No migration is needed. Reserve the `sync.v1.` prefix for the SDK. Direct writes or manual database edits can break provenance checks, so keep write permissions on the trusted host.

## Conflict receipts

Set `reportPartial: true` on `syncKnowledge`, `gateway.sync` or the body of `POST /v1/sync` to distinguish stale or missing revisions from malformed input. This option requires a build that supports it. The default remains `INVALID_INPUT` (HTTP 400). Successful responses are unchanged.

A revision conflict throws `SyncConflictError` in Node.js. HTTP returns 409 or an SSE terminal `error` with the same payload. For example, if the first document was deleted and the second changed concurrently:

```json
{"error":{"code":"REVISION_CONFLICT","completed":[{"id":"old","status":"removed"}]}}
```

- Preflight conflicts, including dry runs, omit `completed`. No writes occurred.
- On a write conflict, `completed` lists the processed prefix in input order. An empty array means the first write conflicted. Save these receipts and reconcile `changes[completed.length]` with the source before submitting the remaining changes. Later writes were not attempted. An `unchanged` revision reflects preflight, and even a committed revision may have since changed.
- The gateway rechecks the session and write grant before returning receipts. A denial, timeout, lost connection or storage failure provides no such guarantee. Reconcile with the source before retrying. These calls do not persist receipts.

## Query and resume a server-side batch

Use `createSyncBatches` in trusted Node.js jobs that must survive a lost response. Run [the offline example](../examples/sync-batch.mjs) using `node examples/sync-batch.mjs` after building. The existing HTTP contract is unchanged.

```js
const batches = createSyncBatches({
  tenant, source, readers, index,
  store: postgresCheckpointStore({ tenant, pool: workflowPool }),
  authorize: ({ principal, batchId, action, changes }) =>
    checkCurrentBatchGrant(principal, batchId, action, changes),
})
await batches.apply(batchId, changes, principal)
const progress = await batches.status(batchId, principal)
```

Supply the original built-in index, a separate workflow store and a fixed nonempty reader list. Use 1–100 changes in the gateway format. Reader lists belong to the host. IDs are limited to 256 characters. Authenticate the principal on the host. Check session validity and permission for the entire batch on every callback, including `status`, which supplies no document bodies. Grant `reconcile` only to authorized operators.

- A batch ID is single-use within its tenant and source. Preserve the original ordered input in your own source system. The checkpoint holds hashes, status, total count and the processed prefix of IDs, outcomes and revisions. Protect and retain it through the retry window. Changed input, identity, readers or embedding configuration cannot reuse the batch. A preflight failure creates no new record.
- The helper claims each item before writing and records its success using atomic compare-and-swap. `completed` returns saved receipts on replay. `ready` permits `apply` to continue with only the remaining changes. If workers race or a response is lost, read status again.
- `running` means the item at index `progress.completed.length` is active or its outcome is unknown. `conflict` indicates a revision conflict on that item. Repeating `apply` leaves either state alone. Once the previous writer has stopped, call `batches.reconcile(batchId, changes, principal)`. This reads the current index and records `verified` only if the intended content, readers and embedding space match, or the deleted ID is absent. It verifies the observed state without attributing the write to a specific worker.
- Reconciliation never writes documents. If the desired state is confirmed, call `apply` separately for any remaining changes. Otherwise examine the source, current revision and downstream receipts before issuing a new batch for outstanding work. Never resubmit an uncertain operation based on a timeout alone.

## 中文指南

`syncKnowledge` 用于可信后端的增量导入。宿主确定租户、稳定的来源名和文档 ID，保存每次写入返回的版本号。传入 `markdownKnowledge()` 或 `postgresKnowledge()` 返回的原始实例。读者接口不应持有写入连接、同步权限或来源清单。

在源码目录执行 `npm run build` 和 `node examples/sync.mjs` 即可离线体验。PDF、DOCX 和 XLSX 可先通过 `documentToMarkdown` 提取正文，再按上方示例同步。`importDocument` 使用调用方指定的版本，属于独立写入方式。同一 ID 建议只由一个写入流程负责。

- 每批最多 100 项，ID 不能重复，未列出的文档保持原状。默认来源为 `default`。同租户多个来源应使用不同来源名和互不冲突的 ID。
- 新建时省略 `expectedRevision`。正文、读者名单或向量空间发生变化时，必须提供当前版本号。删除需显式提交 `remove` 和当前版本。即使内容相同，传入过期版本也会失败。
- 创建时省略 `readers` 表示租户内可读。更新时省略则保留原权限，空数组表示无人可读。更改权限会重新生成版本并重建索引。
- 比较前统一换行符，读者名单按集合比较。模型 ID 和向量维度也参与判断。修改预处理逻辑时应更新模型 ID。相同文档跳过关键词索引和向量计算。
- `dryRun: true` 只预检，不写入、不计算向量，也不锁定后续版本。报告包含创建、更新、未变、删除的数量及原顺序的逐项结果。正式创建和更新会返回新版本，未变项返回已有版本。

首次写入或向量调用前会检查全批数据。默认情况下，无效正文、重复 ID、缺少版本或版本冲突返回 `INVALID_INPUT`。其他来源、手工管理的文档、错误租户或错误数据库角色返回 `DENIED`。即使预览也需要绑定租户的 `ingest` 连接。来源名由宿主分配，不能代替鉴权。

**原子性以单个文档为单位。** PostgreSQL 在调用向量模型前验证写入角色和版本，模型调用结束后在事务锁内再次校验版本并替换全部片段。批次按顺序执行。若后续模型调用、存储或版本检查失败，先前已提交的文档仍然生效。重试前请先与来源核对。对于可能已写入的文档，可以省略预期版本，使用相同正文和目标读者名单预览，从 `unchanged` 结果取回当前版本。

每次写入都会生成新的随机版本成分，删除后重新导入相同正文也不会沿用旧版本。现有数据库结构无需迁移。版本号应原样保存，`sync.v1.` 前缀由 SDK 保留。请避免绕过同步流程直接改写托管文档。

`syncKnowledge`、`gateway.sync` 和 `POST /v1/sync` 可选 `reportPartial: true`。此时版本冲突抛出 `SyncConflictError`，HTTP 返回 409 `REVISION_CONFLICT`，已开启的 SSE 则发送同内容的终止错误事件。预检冲突不带 `completed`，没有执行写入。写入冲突时 `completed` 按输入顺序列出冲突前已处理的项目，空数组表示首项冲突。保存回执，核对 `changes[completed.length]` 后再提交尚未完成的变更。后续写入没有执行。`unchanged` 对应预检时的版本，所有版本都可能再次变化。返回前会重新检查会话和写入授权。上述调用不持久化回执，遇到撤权、超时、断线或存储异常时仍须另行核对。

### 按批次查询和恢复

可信 Node.js 服务可选用 `createSyncBatches`，参见[离线示例](../examples/sync-batch.mjs)。HTTP 接口不变。宿主固定租户、来源和非空读者名单，使用独立工作流存储，每批 1 到 100 项，ID 最长 256 字符。每次授权都要复核登录会话及整批访问权。`status` 只按批次授权，不接收原文。对账应单独授权。

- `apply(batchId, changes, principal)` 先预检，再逐项原子认领并保存回执。同租户、来源下批次号只能绑定同一用户、同一有序输入、读者及向量配置。宿主保留原始输入，检查点只存摘要、状态、总数和已处理项目的 ID、结果及版本。请在整个重试期保护并保留检查点。
- 断线或并发竞争后调用 `status(batchId, principal)`。已完成的批次只返回原回执。`ready` 可用原输入再次 `apply`，只处理剩余项。`running` 代表执行中或结果未知，`conflict` 代表版本冲突。两者都不会自动重放。
- 确认原执行进程已停止后，可调用 `reconcile(batchId, changes, principal)` 核对 `changes[progress.completed.length]`。只在正文、读者和向量空间吻合，或待删除文档已不存在时记录 `verified`。它仅证明核对时的状态，不证明由哪个进程完成。对账不写文档，剩余项目需另行 `apply`。若状态仍不吻合，先核对真实业务结果及最新版本，再为未完成项目创建新批次。
