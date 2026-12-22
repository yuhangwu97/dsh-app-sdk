# PostgreSQL knowledge and approvals

[中文指南](#接入指南) · [Schema](../src/knowledge/adapters/postgres-schema.ts) · [Database tests](../test/integration/postgres.test.mjs) · [Local model evaluation](#local-evaluation)

This adapter keeps Markdown passages and named approval decisions across application restarts. Supply your own [node-postgres pools](https://node-postgres.com/features/transactions). The SDK never creates a database or runs a migration on startup. The in-memory APIs still work without a database driver.

## Provision a database

Use a dedicated database with [pgvector](https://github.com/pgvector/pgvector) available in the `public` schema. After installing `@yuhangwu97/dsh-app-sdk`, install `pg` in your application and generate the SQL for review.

```sh
npm install --save-exact pg@8.23.1
node --input-type=module -e "import { postgresSchema } from '@yuhangwu97/dsh-app-sdk/postgres'; process.stdout.write(postgresSchema)" > dsh-schema.sql
```

Run the reviewed file once as a schema administrator, for example with `psql -X -v ON_ERROR_STOP=1 --single-transaction -f dsh-schema.sql` using the target database connection. The schema uses a fixed `dsh_app` namespace and refuses to replace an existing one. Restrict schema creation rights to trusted administrators.

Create distinct logins for each tenant and purpose. The example below uses tenant `school`. Configure authentication separately through the database administrator. Keep the owner, superuser and roles with `BYPASSRLS` out of the application. Do not grant membership in other tenants' roles. Revoke obsolete bindings before reusing a login name.

```sql
CREATE ROLE school_read LOGIN;
CREATE ROLE school_ingest LOGIN;
CREATE ROLE school_workflow LOGIN;

INSERT INTO dsh_app.bindings (login, tenant, purpose) VALUES
  ('school_read', 'school', 'read'),
  ('school_ingest', 'school', 'ingest'),
  ('school_workflow', 'school', 'workflow');

GRANT USAGE ON SCHEMA dsh_app TO school_read, school_ingest, school_workflow;
GRANT SELECT ON dsh_app.bindings TO school_read, school_ingest, school_workflow;
GRANT SELECT ON dsh_app.passages TO school_read;
GRANT SELECT, INSERT, DELETE ON dsh_app.passages TO school_ingest;
GRANT SELECT, INSERT, UPDATE ON dsh_app.checkpoints TO school_workflow;
```

[PostgreSQL row security](https://www.postgresql.org/docs/16/ddl-rowsecurity.html) restricts each login to its bound tenant and purpose. The SDK checks that the connected login is the active role. Run each transaction on one connection. A proxy must preserve the database login, transaction affinity and transaction-local settings. Using a single database login plus `SET ROLE` is unsupported.

## Import and search

The following two configuration variables must point to the corresponding logins. Use a trusted server-side configuration. In deployments, keep ingestion credentials with the indexing service. An application performing only search needs just the reader.

```js
import { Pool } from 'pg'
import { postgresKnowledge } from '@yuhangwu97/dsh-app-sdk/postgres'

const reader = new Pool({ connectionString: process.env.SCHOOL_READ_URL })
const writer = new Pool({ connectionString: process.env.SCHOOL_INGEST_URL })
try {
  const index = postgresKnowledge({ tenant: 'school', reader, writer })
  await index.upsert({
    tenant: 'school', id: 'lab', revision: '1',
    readers: ['lin'], markdown: '# Lab\nThe submission room is A742.'
  })
  const kb = postgresKnowledge({ tenant: 'school', reader })
  console.log(await kb.search('submission', { tenant: 'school', user: 'lin' }))
} finally {
  await Promise.all([reader.end(), writer.end()])
}
```

Use the read-only `kb` as the `knowledge` property in [createTenantGateway](tenant-gateway.md). The host must authenticate the reader. The database reader identity is set within a transaction by the host. Anyone with the reader's database credentials can set another reader ID within that tenant. Keep credentials and raw SQL out of user and model inputs.

- Create a document once. Replace it with `await index.upsert(updated, previousRevision)`. Assign a fresh revision on every change, including access changes. Remove it with `await index.remove(tenant, id, previousRevision)`. The writer serializes changes for a document and atomically replaces all its passages. Never recycle revisions, including after deletion.
- Omitted `readers` grants tenant-wide access on creation and preserves existing permissions on update. An empty list denies all readers. The ingestion role can read all documents for its tenant.
- `reload` checks the current text and revision of previously seen passages by ID under the current permissions. Question answering uses this path before model dispatch through the gateway and when verifying the final answer. It avoids embedding or ranking the same query repeatedly.

## Optional lexical index

Keyword-only search filters overlapping terms before ranking. On large tenants with selective queries, install the optional [keyword index](knowledge-scale.md) and pass `keywordIndex: true` to `postgresKnowledge`. The migration backfills existing passages under a write lock and adds a trigger. It requires separate grants on the new table. Review the storage and write costs and test on a copy first. The original schema and its digest remain unchanged. Without the flag, existing installations need no migration.

## Hybrid retrieval

Supply `embedding` to both the writer and reader. Without it, the adapter uses normalized keyword overlap only. The example assumes an application-provided `encode` function and a calibrated threshold.

```ts
const embedding = {
  id: 'school-model-v1',
  dimensions: 512,
  minSimilarity: 0.65,
  embed: (text: string, kind: 'query' | 'passage') => encode(text, kind)
}
const kb = postgresKnowledge({ tenant: 'school', reader, embedding })
```

The model ID must include the revision and preprocessing recipe. Reindex documents when either changes. Vectors from other models or dimensions are ignored for similarity. Each passage is embedded before the write transaction. The binding and expected revision are checked before embedding and again at write time. A competing update can still invalidate completed embedding work.

The query computes exact cosine similarity over permitted rows. It combines keyword and vector ranks by adding `1 / (60 + rank)` for each matching list. Ranking ties use document ID and paragraph order. The optional `rerank(query, candidates)` callback receives only visible candidates and returns one finite score per candidate. A higher score ranks first. The candidate count is bounded by `max(20, limit)` with a maximum of 50. The adapter rechecks candidate visibility before returning results.

Hybrid search still scans visible rows, including when the keyword index is installed. It has no approximate vector index, background ingestion queue or automatic truncation. Benchmark representative tenant sizes. Embedding and reranking providers can see their inputs. Choose approved providers, apply timeouts and keep their logs private.

## Durable approval

```js
import { Pool } from 'pg'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'
import { approvalCheckpoint } from '@yuhangwu97/dsh-app-sdk/orchestration'

const pool = new Pool({ connectionString: process.env.SCHOOL_WORKFLOW_URL })
const store = postgresCheckpointStore({ tenant: 'school', pool })
const gate = approvalCheckpoint({
  name: 'review', version: 'v1', store,
  authorize: review => checkReviewerPermission(review),
  execute: (state, { idempotencyKey }) => submitReviewedRequest(state, idempotencyKey)
})
```

Supply the business callbacks and close the pool on shutdown. See [approval handling](checkpoint.md) for `pause`, `resume` and `status`. Another worker may resume a pending review. Only a successful atomic claim calls the continuation. A crash after claiming may leave a `running` record even if an external service completed the work. Reconcile by idempotency key before manual recovery.

## Local evaluation

The optional source-checkout tests use a disposable, loopback PostgreSQL instance with pgvector. Supply `DSH_TEST_POSTGRES_PORT` and `DSH_TEST_POSTGRES_PASSWORD` for its `postgres` administrator. The fixture creates a randomized database and six logins, then drops them in a cleanup block. Do not run it against an application database.

```sh
npm run test:postgres
```

The additional live check needs a local streaming model with `DSH_APP_BASE_URL` and `DSH_APP_MODEL` set as in [live evaluation](live-evaluation.md). Provide a Python environment with `python3`, NumPy, ONNX Runtime and Tokenizers. Put `tokenizer.json` and `onnx/model_quantized.onnx` from [this pinned BGE conversion](https://huggingface.co/Xenova/bge-small-zh-v1.5/tree/75c43b069aac4d136ba6bc1122f995fedcfd2781) together in `DSH_TEST_BGE_DIR`, using the basenames. [The fixture](../test/integration/embed.py) uses the [Chinese query instruction](https://huggingface.co/BAAI/bge-small-zh-v1.5), 512-dimensional normalized CLS vectors and a threshold selected for this corpus.

```sh
npm run test:postgres:live
```

On 2026-12-12, PostgreSQL 16.16 with pgvector 1.0.0 returned the intended first result for four synthetic paraphrases about parcels, returns, classrooms and invoices. Literal retrieval returned no matches for these prompts. Local Qwen3-1.7B-4bit answered two tenant-specific questions with the correct room and paragraph ID. These examples demonstrate integration only. The corpus and threshold were chosen together, so use a separate test set to assess quality.

## 接入指南

1. 在独立数据库启用 pgvector，按上面的 SQL 初始化。每个租户配置三个独立账号，分别负责查询、文档导入和审批记录。应用不能持有管理员凭据。
2. 将宿主维护的 `pg.Pool` 传给 `postgresKnowledge`。问答服务只传 `reader`，文档入库服务另传 `writer`。创建文档省略 `readers` 时租户内可读，更新省略该字段则保留原权限。修改需提供旧版本并使用新版本号。
3. 纯关键词查询可按需安装[关键词倒排索引](knowledge-scale.md#中文说明)，准备好新表权限后在查询端配置 `keywordIndex: true`。旧库不启用时无需迁移。混合检索仍检查可见记录，保留仅靠语义命中的段落。读写两端传入相同的 `embedding` 配置即可启用向量检索。SDK 融合关键词与余弦相似度排名，还可传入 `rerank` 对已授权的候选段落重新打分。纯关键词模式无需向量模型。
4. 用 `postgresCheckpointStore` 保存人工审批。多个工作进程同时恢复同一申请时，仅成功取得执行权的一方调用业务函数。若进程在取得执行权后崩溃，需按幂等键核对下游执行情况。
5. 本轮在真实 PostgreSQL 上验证了租户与用途绑定、读者切换、并发更新、失败回滚、撤权、跨进程读取和审批竞争。四条中文改写问题与两次本地模型问答使用固定小样本。业务质量仍需独立评估。

数据库依据登录账号隔离租户，读者身份由宿主核验。账户泄露、插件进程权限、网络出口、备份恢复、跨节点限流和大规模查询性能仍需单独验证。
