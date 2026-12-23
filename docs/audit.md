# Tenant audit journal · 企业审计与回执追溯

[中文指南](#中文指南) · [Example](../examples/audit.mjs) · [Gateway](tenant-gateway.md) · [PostgreSQL](postgres.md) · [Tests](../test/audit.test.mjs)

Track one request from tenant admission through model and tool activity to a later approval or receipt. Bind a journal to a single tenant in trusted server code. The tenant's optional `onAudit` observer still receives the final outcome and the same random request ID. The observer is best effort. Enabling `audit` additionally requires successful journal writes.

## Start locally

Build the source checkout with Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+). Run `node examples/audit.mjs` after `npm ci --ignore-scripts` and `npm run build`. The example looks up a hotel policy, executes a local approval checkpoint and records a synthetic receipt. Expect four rows in order, with kinds `started`, `completed`, `approval` and `receipt`. The example uses a new secret and a memory store for a single run.

## Bind the host

Supply a dedicated, tenant-bound workflow pool, an independent secret from a secret manager and current role checks from the host directory. Keep those resources outside agent inputs and tools. The access hooks receive trusted, authenticated principals. Do not accept a principal from a request body.

```ts
import { createAuditJournal } from '@yuhangwu97/dsh-app-sdk/governance'
import { createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'

const journal = createAuditJournal({
  tenant,
  store: postgresCheckpointStore({ tenant, pool: workflowPool }),
  secret: auditKey,
  authorizeRead: p => directory.has(p, 'audit.read'),
  authorizeRecord: (p, row) => directory.canAttest(p, row.requestId, row.kind, row.reference),
  authorizePrune: p => directory.has(p, 'audit.retention'),
  maxEntries: 1000,
  retentionMs: 30 * 86400000,
})
const gateway = createTenantGateway({
  authenticate,
  tenants: [{
    tenant, agent, knowledge, audit: journal,
    onAudit: event => requestContext.setAuditId(event.requestId),
  }],
})
```

Use request-local storage in a concurrent server. The authenticated tenant selects the journal before any entry is created. A rejected login or an unmapped tenant has no journal. Monitor those events at the authentication service. An operation denied by the mapped tenant does produce an outcome.

| Method | Semantics |
| --- | --- |
| `read(auditor, requestId?)` | Verify the snapshot and return unexpired rows, optionally restricted to one gateway UUID. Recheck read permission after loading. |
| `verify(auditor, previous?)` | Check integrity and return `{ count, sequence, head }`. Supply a previously saved, trusted checkpoint to reject a lower sequence or a different head at the same sequence. |
| `record(principal, event)` | Append an attestation to a retained `completed` entry. Require an explicit `authorizeRecord` grant for that principal and event. |
| `prune(operator)` | Remove expired entries and return the number removed. Requires an explicit `authorizePrune` grant. |
| `fingerprint(domain, value)` | Derive a tenant-specific HMAC for host-side matching. Keep this method private to the host. |

Use `{ requestId, kind: 'approval', reference, status: 'approved' }` for a signed-off decision. A refusal uses `rejected`. Receipts use `kind: 'receipt'` with `confirmed`, `unknown` or `compensated`. Validate the reference against the host's workflow and downstream records before attesting. Recording an event only adds evidence. It never schedules an approval, executes a business action or reverses a transaction. Repeated attestations add rows. Check existing records before retrying an uncertain write.

## What is retained

The journal records operation, status, timestamp, sequence, duration, actor fingerprint and request ID. Search records returned passage IDs and revisions as fingerprints. A successful answer records its selected citations. Model spans preserve local trace IDs, parent links, role, tool and model timings, token counts and statuses from [the SDK trace](model-usage.md). A configured `rates` object uses the same per-million units as `estimateTokenCost` for every span. Leave rates unset for differently priced models. Absent pricing or unknown usage gives `estimatedCost: null`.

User IDs, model names, specialist names, tool names, passage IDs, revisions and receipt references use separate fingerprint domains. These are pseudonyms and can still be correlated. The journal excludes session credentials, prompts, passage bodies, model answers, tool arguments and raw errors. The host remains responsible for its own observers, exports and backups.

## Failure and retention

- A required initial write precedes gateway dispatch. A storage failure or invalid signature fails closed. A failed completion write can follow a committed external effect. Reconcile the original business receipt before retrying. The SDK retries only a definite compare-and-swap conflict, up to 32 attempts.
- `completed` describes the operation. The gateway checks access again after writing the result. A failed final check withholds delivery and attempts to append `withheld`. Even a successful completion cannot prove client receipt. A crash may leave only a start record.
- Keep the most recent 1000 entries by default, with a maximum age of 30 days. Both limits apply to individual entries, so part of an older request may be gone. Configure 2 to 10000 entries and a positive whole number of milliseconds. Reads hide expired rows. Writes and explicit pruning remove them from the active snapshot. Schedule pruning even on idle tenants.
- Use a separate high-entropy secret per tenant with at least 32 random bytes encoded for storage. Keep keys, limits and clocks consistent across replicas. Changing a key or either retention setting requires an explicit migration. Configure database and directory timeouts at the host.
- The storage unit is one bounded HMAC-SHA256 authenticated snapshot per tenant. Every update reads and replaces the snapshot atomically. Budget for that cost when sizing the journal. The sequence advances on each write, including cleanup. A valid old snapshot or a missing row can look authentic in isolation. Save watermarks independently and archive records regularly. A later sequence alone cannot prove historical continuity. Use external immutable storage for compliance archives and separate retention policies for database backups.

## 中文指南

在已构建的源码目录运行 `node examples/audit.mjs`。本地示例把一次制度检索、人工审批和模拟业务回执关联到同一个请求编号，按顺序输出四条记录。示例使用内存存储和临时密钥。要跨进程保存，请使用上方配置中的 PostgreSQL 工作流角色和稳定的租户密钥。

- 网关先确认身份和租户，再记录请求。未通过认证或无法匹配租户的事件应在认证系统留痕。配置 `audit` 后，开头写入失败会阻止业务调用。原有 `onAudit` 仍是尽力通知，可同步将请求编号保存到当前请求的上下文。
- 管理员用 `read(auditor, requestId)` 查阅调用过程。使用 `record` 补记审批决定和下游回执前，业务系统必须先核对审批人、请求归属和回执真实性。默认禁止补记和手动清理。审计只记录证据，实际补偿由业务系统执行。
- 记录包括模型和工具调用、用量、可选的费用估算、检索命中或答案引用。用户、工具名、模型名、文档编号、版本和回执经过分域指纹处理。原文、令牌、问答正文和工具参数不会写入日志。指纹仍可用于关联分析，须限制访问。
- 完成记录写入期间发生撤权，网关会扣留结果并尝试追加 `withheld`。若写入异常或只看见开始记录，应先查实际业务回执，再决定后续操作。完成记录无法证明客户端已经收到答复。
- 默认保留最近 1000 条且不超过 30 天。到期条目在读取时隐藏，写入或定时执行 `prune` 后从活动快照移除。按条目淘汰可能使旧请求只剩部分记录。每次写入都会更新整个租户快照，请按实际吞吐量验证开销。
- 各实例应使用一致的密钥、保留配置和时钟。定期把 `verify` 返回的序号与摘要另存到可信系统，下一次验证时传入上一次的结果。单独校验签名无法发现整行删除或旧快照回放。合规留存还需要独立的不可变归档和备份清理规则。
