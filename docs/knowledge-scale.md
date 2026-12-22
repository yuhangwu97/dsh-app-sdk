# PostgreSQL keyword indexing and local scale checks

[中文说明](#中文说明) · [Database setup](postgres.md) · [Migration](../src/knowledge/adapters/postgres-schema.ts) · [Benchmark](../scripts/benchmark-knowledge.mjs)

The optional index targets selective lexical searches, such as course codes or uncommon phrases. Try the default keyword search first. Common terms may cost more with the index. Vector and hybrid searches keep the existing exact ranking over all visible passages.

## Install on a new or existing database

The SDK does not apply migrations on startup. The original `postgresSchema` and its digest stay unchanged. Use the following migration once per database after installing the base schema. It needs a build exporting `postgresKeywordIndex`.

1. Test on a restored copy. Back up the database, plan space for the postings table, indexes, WAL and temporary files, and schedule a write pause. Keep the original passage table, roles and policies in place.
2. Generate the SQL for review. Add grants for **every** existing reader and ingest login, including those used by older workers. Replace the sample names below. Keep workflow roles separate.
3. Run the combined file in **one transaction** as a schema administrator able to see every passage. The migration holds a write-blocking lock while creating the index and installing the trigger. It refuses a repeated install or a backfill subject to row filtering. A failed transaction must be rolled back before retrying.
4. Verify fresh reads, updates and deletes under the restricted roles. Enable the flag only after the migration commits. Include the same grants when provisioning new tenant roles.

```sh
node --input-type=module -e "import { postgresKeywordIndex } from '@yuhangwu97/dsh-app-sdk/postgres'; process.stdout.write(postgresKeywordIndex)" > keyword-index.sql
```

Append the reviewed grants to that file.

```sql
GRANT SELECT ON dsh_app.passage_terms TO school_read;
GRANT SELECT, INSERT, DELETE ON dsh_app.passage_terms TO school_ingest;
```

```sh
psql -X -v ON_ERROR_STOP=1 --single-transaction -f keyword-index.sql
```

Use an existing tenant reader pool as in [the adapter example](postgres.md#import-and-search).

```js
const kb = postgresKnowledge({ tenant: 'school', reader, keywordIndex: true })
```

For an application rollback, remove the flag. Keep the table, trigger and grants together so writes still maintain postings. If retiring the index, stop all indexed readers first, pause ingestion and have the administrator remove the trigger, its function and the derived table together in a reviewed transaction. Retain the source passages. A future installation must backfill them again.

## How the candidate lookup works

Each distinct normalized term in a passage contributes a posting keyed by tenant, a fixed-size token digest, document and ordinal. Digests handle long tokens and are not confidential. The postings table uses forced row-level security. Its read policy checks visibility of the source passage under the caller's database identity. An invoker-rights trigger updates postings in the same transaction as the passage. Deletes cascade from the parent. Keep direct writes to the auxiliary table outside application logic.

The query checks the original terms and computes the same overlap score and ordering as the unindexed reader. A digest collision can increase candidate work but cannot add a match. For up to 128 visible postings it fetches each matching passage by primary key. Encountering a 129th posting switches the entire query to a full lexical scan within the same statement snapshot. No results are truncated by this threshold. Very broad queries and large numbers of hidden matches can still be expensive. Benchmark on your own data before rollout.

## Reproduce the benchmark

Use a disposable local instance with pgvector and the two test environment variables documented in [local evaluation](postgres.md#local-evaluation). Run from the source checkout with dependencies installed. The fixture creates and removes a randomized database and six logins. It does not call a model provider.

```sh
npm run build
node --test test/integration/scale-postgres.test.mjs
node scripts/benchmark-knowledge.mjs
```

- The default corpus has 10,000 passages in tenant A and one same-ID control in B. `DSH_BENCH_PASSAGES` accepts 1,000 through 100,000. Data loads in batches of 500 with SDK tokenization, before installing the index. Build time includes backfill, grants and statistics collection. Bytes include the postings table and its indexes.
- The quality evaluation uses 12 positive and four negative prompts, including paraphrases, ambiguity, multiple relevant passages, a teacher-only answer and cases requiring no results. Per-reader forbidden labels and tenant-specific revisions check returned data. A keyword miss is possible and is counted. This synthetic suite does not estimate customer accuracy.
- A separate 150-pair workload alternates which path goes first. The three groups each contain 50 searches for individual course codes, shared reference codes or common Chinese terms. Each path uses the same restricted pool and returns at most five passages. Times cover the full SDK search with local network and transaction overhead. Percentiles use nearest ranks. Searches are serial, so these numbers do not measure concurrent capacity.
- The report compares ordered results, checks forbidden hits and explains a sample from each group under the reader login. A missing term index or a full passage scan in the rare-code plan fails the benchmark. Plans can vary with data, statistics and PostgreSQL versions. Treat failures as prompts to inspect the target plan. Timings are observations, never pass criteria.

## 中文说明

大租户频繁检索课程代码、低频短语时，可在基础库上单独安装 `postgresKeywordIndex`。安装前备份，在副本验证容量和写入开销，安排暂停写入。按上方命令导出 SQL，补齐所有既有租户的查询和导入角色授权。由能读取完整表的管理员在同一个事务内执行。迁移会锁住写入、回填旧段落并安装触发器。新租户也要授权。原始 `postgresSchema` 摘要保持不变，未启用的旧库无需迁移。

验收读写和删除后，在读端设置 `keywordIndex: true`。回退应用时关闭配置，保留辅助表、触发器和配套授权。索引按租户和词摘要定位候选，受限账号仍通过原文权限复核，正文按原词精确计分。命中超过 128 条可见倒排记录时改做全量关键词检索，避免截断候选。高频词可能变慢，混合向量检索仍走原路径。

使用独立本机测试库执行上方命令。默认导入一万段合成资料及另一租户的同名对照文档，按 16 个标注问题统计召回率、空结果正确率和禁止命中。另有 150 组交替配对查询，分别报告低频、中频和高频耗时以及受限账号的抽样执行计划。测试会校验两种路径返回顺序和权限。样本只覆盖合成场景和单请求延迟，生产验收需另测真实业务分布、并发和写入成本。
