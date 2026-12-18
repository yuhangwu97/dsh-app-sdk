两个租户在同一套 PostgreSQL 实例中各自保存了一份文档 ID 同为 `manual` 的内部制度。一边有客服发起混合检索，另一边后台任务正把新版本切块送去生成向量。只要业务代码里少写一个 `WHERE tenant = $1`，或者连接池串用了租户配置，另一个租户的段落就会进入大模型上下文。与其指望每次改动都记得加过滤条件，不如把租户与用途边界直接下沉到数据库内核。

## 为什么应用层 `WHERE tenant_id = $1` 终究会失守

把多租户隔离完全交给应用层过滤，脆弱点往往不在主路径，而在演进过程中的边缘代码：一次 ORM 重构、一条排查用的临时 SQL、一个共用的只读连接池，或是误用 `SET ROLE` 却未在归还连接前重置会话状态。

即便表上启用了标准行级安全（`ENABLE ROW LEVEL SECURITY`），PostgreSQL 默认仍允许**表所有者**绕过策略；任何拥有 `SUPERUSER` 或 `BYPASSRLS` 属性的账号也会直接穿透所有规则。如果应用启动时复用了建表账号，行级安全实际上形同虚设。

在 [PostgreSQL 表结构](../../src/knowledge/adapters/postgres-schema.ts) 中，SDK 采用三层约束封死这条缝隙：

1. **隔离命名空间与角色绑定表**：固定使用 `dsh_app` 模式并执行 `REVOKE ALL ON SCHEMA dsh_app FROM PUBLIC`。核心映射表 `dsh_app.bindings` 将数据库登录名（`login`）绑定到唯一租户（`tenant`）和唯一用途（`purpose` 仅允许 `'read'`、`'ingest'`、`'workflow'`），其自身的 `own_binding` 策略要求 `login = session_user AND session_user = current_user`，阻止单账号借 `SET ROLE` 复用多租户连接。
2. **强制行级安全（`FORCE ROW LEVEL SECURITY`）**：`dsh_app.passages` 与 `dsh_app.checkpoints` 同时开启 `ENABLE` 和 `FORCE ROW LEVEL SECURITY`。哪怕意外落到表所有者，策略依然生效。
3. **按用途拆分的最小权限登录账号**：每个租户配置三个独立的非特权账号（如 `school_read`、`school_ingest`、`school_workflow`），分别只授予对应表的 `SELECT`、`SELECT/INSERT/DELETE` 或 `SELECT/INSERT/UPDATE`。

```sql
ALTER TABLE dsh_app.passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE dsh_app.passages FORCE ROW LEVEL SECURITY;

CREATE POLICY read_passages ON dsh_app.passages FOR SELECT USING (
  tenant = (SELECT tenant FROM dsh_app.bindings
            WHERE login = session_user AND purpose = 'read')
  AND nullif(current_setting('dsh_app.reader', true), '') IS NOT NULL
  AND (readers IS NULL OR current_setting('dsh_app.reader', true) = ANY(readers))
);

CREATE POLICY ingest_passages ON dsh_app.passages FOR ALL USING (
  tenant = (SELECT tenant FROM dsh_app.bindings
            WHERE login = session_user AND purpose = 'ingest')
) WITH CHECK (
  tenant = (SELECT tenant FROM dsh_app.bindings
            WHERE login = session_user AND purpose = 'ingest')
);
```

注意 `read_passages` 对读者身份的处理：查询前，[PostgreSQL 适配器](../../src/knowledge/adapters/postgres.ts)在当前只读事务中执行 `set_config('dsh_app.reader', $1, true)`，第三个参数 `true` 表示仅在本次事务内有效。连接归还到连接池后，设置自动失效，不会把上一位用户的阅读权限串到下一次查询。如果原始 SQL 忘了设置 `dsh_app.reader`，`nullif(...) IS NOT NULL` 直接让查询返回空集。

### 每次事务入口的运行时核验

光有表策略还不够——如果运维错把超级用户或 `BYPASSRLS` 账号配进了应用连接池，策略会被静默跳过。因此 `transaction()` 在每次开启 `BEGIN READ ONLY`（只读）或 `BEGIN`（写入）后，第一步都会联查 `pg_catalog.pg_roles`：

```sql
SELECT 1
FROM dsh_app.bindings b
JOIN pg_catalog.pg_roles r ON r.rolname = b.login
WHERE b.login = session_user
  AND current_user = session_user
  AND NOT r.rolsuper
  AND NOT r.rolbypassrls
  AND b.tenant = $1
  AND b.purpose = $2
```

只要返回行数不等于 1——无论是管理员账号、`BYPASSRLS` 角色、跨租户连接池，还是把 `ingest` 池误传给 `reader`——SDK 都会立刻抛出 `DENIED` 并回滚事务，甚至不会把待检索词或私有正文发送给外部向量模型。

这里也要看清安全边界：**数据库账号负责锁死租户与用途，而租户内的读者身份由宿主鉴权后写入事务变量**。持有某租户 `read` 凭据的一方可以在该租户内指定任意 `dsh_app.reader`，因此数据库连接串与原始 SQL 绝不能暴露给用户输入或模型工具。完整隔离用例见 [PostgreSQL 集成测试](../../test/integration/postgres.test.mjs)。

## 不跨向量推理持锁：`pg_advisory_xact_lock` 原子替换段落

一份 Markdown 文档切分后会写入多条带序号（`ordinal`）的段落记录。更新文档时有两个相互冲突的需求：一方面必须**原子替换**整篇文档的全部段落，不能让并发读者看到“前半段是旧版、后半段是新版”；另一方面，生成向量需要调用外部 HTTP 接口或本地 ONNX 推理，耗时几十到数百毫秒，绝不能在推理期间一直占着数据库事务和行锁。

[适配器写入路径](../../src/knowledge/adapters/postgres.ts) 将 `upsert` 拆为三个阶段：

1. **推理前预检（仅启用向量时）**：先跑一次极短的 `ingest` 事务，验证账号绑定并读取 `ordinal = 1` 的当前版本是否等于 `expectedRevision`。版本不匹配时直接抛出 `DocumentRevisionConflict`，避免把过期或无权写入的私有文本发给向量服务。
2. **事务外逐块推理**：关闭事务后依次调用 `embedding.embed(chunk.text, 'passage')`，并在每块推理前执行 `checkWrite()`，一旦会话失效或写入授权被撤回即刻中止。
3. **事务内咨询锁原子提交**：推理全部完成后再开启写入事务，调用事务级咨询锁 `pg_advisory_xact_lock` 串行化同一篇文档的变更：

```sql
SELECT pg_advisory_xact_lock(hashtextextended($1, 0));
-- $1 = JSON.stringify([tenant, documentId])
```

使用咨询锁而非 `SELECT ... FOR UPDATE`，是因为**文档首次创建时表里还不存在任何行**，行锁无法拦住两个并发的首次写入。拿到锁后，事务再次核对 `ordinal = 1` 的当前版本，通过后先删旧段落、再按顺序写入全部新段落，提交前最后复核一次 `checkWrite()`。

这个设计的取舍非常明确：**宁可在并发冲突时丢弃已经算好的向量，也不跨外部网络调用持有数据库锁**。当两个写入任务同时改同一份文档时，先提交者胜出，后到者在咨询锁后的二次校验中触发 `DocumentRevisionConflict`，数据库状态始终一致。

## 汉字二元分词、pgvector RRF 混合检索与可选倒排索引

中文检索常卡在分词依赖上。引入外部词典意味着服务端与数据库需要维护一致的分词版本，且专有名词、课程编号容易切碎。[切块与分词模块](../../src/knowledge/chunking.ts) 选择了无词典的确定性策略：`keywords(text, indexing)` 先做 `NFKC` 归一化与小写转换，把连续汉字串与拉丁字母/数字拆开，对汉字生成**相邻二元词组（bigrams）**（例如「退货期限」切为 `退货`、`货期`、`期限`），在建立索引或遇到单字查询时额外保留单字。

启用 `embedding` 后，检索 SQL 在 RLS 过滤后的 `visible` 结果集上同时计算关键词命中数和 pgvector 精确余弦相似度，再用倒数排名融合（RRF，常数 `k = 60`）合并两路排序：

```sql
WITH visible AS MATERIALIZED (
  SELECT document, ordinal, revision, body,
    (SELECT count(*) FROM unnest(terms) term WHERE term = ANY($2::text[])) AS hits,
    CASE WHEN model = $3 AND public.vector_dims(embedding) = $4
      THEN 1 - (embedding OPERATOR(public.<=>) $5::public.vector)
    END AS similarity
  FROM dsh_app.passages
  WHERE tenant = $1
), ranks AS (
  SELECT *,
    CASE WHEN hits > 0
      THEN row_number() OVER (ORDER BY hits DESC, document COLLATE "C", ordinal)
    END AS lexical,
    CASE WHEN similarity >= $6
      THEN row_number() OVER (ORDER BY similarity DESC NULLS LAST, document COLLATE "C", ordinal)
    END AS semantic
  FROM visible
)
SELECT document, ordinal, revision, body
FROM ranks
WHERE lexical IS NOT NULL OR semantic IS NOT NULL
ORDER BY coalesce(1.0 / (60 + lexical), 0) + coalesce(1.0 / (60 + semantic), 0) DESC,
         document COLLATE "C", ordinal
LIMIT $7;
```

这里有三个工程细节值得留意：

- **向量空间严格隔离**：`CASE WHEN model = $3 AND public.vector_dims(embedding) = $4` 确保不同模型版本、预处理配方或维度的向量绝不会混算相似度。
- **确定性平局处理**：所有排序最终都按 `document COLLATE "C", ordinal` 打破平局，保证跨环境结果可复现。
- **重排后二次权限复核**：如果配置了 `rerank(query, candidates)`，适配器最多取 `max(20, limit)`（上限 50）条可见候选交给重排模型；拿到分数后，会按 ID 调用 `reload()` 再次确认这些段落的当前版本、正文和阅读权限未在重排期间发生变化，防止刚被撤权的文本混入返回结果。

### 可选 `passage_terms` 哈希倒排表与 128 行回退阈值

当单租户纯关键词检索规模增长，高频检索课程编号、工单号等高选择性词项时，可以按 [关键词索引说明](../../docs/knowledge-scale.md) 在独立事务中安装可选迁移 `postgresKeywordIndex`。迁移会先以 `SHARE ROW EXCLUSIVE` 锁住 `passages`，并用 `pg_catalog.row_security_active` 断言当前管理员能看到全表数据，避免带 RLS 过滤的账号漏回填；随后建立同样受 `FORCE ROW LEVEL SECURITY` 保护的 `dsh_app.passage_terms(tenant, term_hash uuid, document, ordinal)`，用 `md5(term)::uuid` 定长键承载任意长度词元，由 `SECURITY INVOKER` 触发器在同事务内同步维护。

开启 `keywordIndex: true` 后，读查询并不盲目走索引。它在 `WITH hits AS MATERIALIZED` 中最多读取 **129 条**可见倒排记录：

- 命中 `<= 128` 条时，用 `CROSS JOIN LATERAL (... OFFSET 0)` 按主键精确回表取段落，并由 `visible_terms` 策略在单键上复核原表 ACL；
- 一旦读到第 129 条（说明命中了高频词），在同一语句快照内直接切回 `dsh_app.passages` 全量扫描，**绝不截断候选集**；
- 最终仍以原文 `terms && $2::text[]` 精确核对和计分，因此哪怕发生 `md5` 哈希碰撞，也只增加极少量候选读取，不会产生误召回或改变分数。

## 实测数据与扩展边界：精确扫描与 ANN 的取舍

下表摘自 [负载与恢复实测](../../docs/production-checks.md) 与 [十万段原始记录](../../docs/validation/2026-12-16-recovery.json)。测试在单机 Apple Silicon 容器化的 PostgreSQL 16.16 上执行，每种规模跑 150 组串行配对查询（低频课程代码、中频参考编号、高频中文词各 50 组），外加 16 道合成质量题（12 正例、4 负例）。两条路径在全部规模下返回了完全一致的排序，Recall@5 为 91.67%，负例空结果准确率 100%，禁止命中为 0。

| 租户段落数 | `passage_terms` 额外空间 | 低频词 P50（扫描 → 索引） | 高频词 P50（扫描 → 索引） | 混合词频 P95（扫描 → 索引） |
| --- | --- | --- | --- | --- |
| 10,000 | 51.3 MiB | 8.91 → 3.82 ms | 23.03 → 23.71 ms | 37.80 → 34.24 ms |
| 30,000 | 154.9 MiB | 17.02 → 2.67 ms | 51.39 → 52.17 ms | 53.97 → 55.22 ms |
| 100,000 | 518.7 MiB | 62.45 → 25.60 ms | 233.23 → 237.06 ms | 335.19 → 316.76 ms |

这组数字很诚实地划出了当前架构的边界：

- **低频词收益显著，高频词略有开销**：10 万段（约 300 万条倒排记录，回填耗时 33.7 秒）下，低频词 P50 下降近 60%；但常见词会先探测 129 条倒排再回退全表扫描，P50 略高于直接扫描，且多出约 519 MiB 空间与写入触发器维护成本。业务查询若以常见词为主，默认路径反而更省。
- **为什么默认不建 HNSW / IVFFlat 近似向量索引（ANN）**：在细粒度文档级 ACL（每段不同 `readers` 数组）和强制 RLS 场景下，全局或粗分区 ANN 索引在 `LIMIT k` 后置过滤时极易出现**召回塌陷**——排在前列的大多是当前用户无权查看的段落，过滤后甚至凑不够 `limit` 条。SDK 在可见行上做精确余弦扫描，换取的是 100% 确定性的权限与召回语义。
- **何时到达上限**：`passage_terms` 仅加速纯关键词模式；开启 `embedding` 后的混合检索仍扫描当前用户可见的全部段落。单租户数万段以内、配合合理连接池并发（参见 [生产验收数据](../../docs/production-checks.md) 中连接数与 429 限流的关系）表现稳健；若单租户规模长期超过十万段且需要高并发向量检索，则应评估按权限组分区、独立检索引擎或通过 `Knowledge` 接口接入专用集群。

## 在一次性测试库中复现验证

在源码仓库根目录准备好带 pgvector 的本地一次性 PostgreSQL（切勿指向业务库），按 [本地评测说明](../../docs/postgres.md#local-evaluation) 注入 `DSH_TEST_POSTGRES_PORT` 和 `DSH_TEST_POSTGRES_PASSWORD`，执行以下命令即可复现隔离测试与规模基准（脚本位于 [基准测试脚本](../../scripts/benchmark-knowledge.mjs)）：

```sh
npm run build
npm run test:postgres
node --test test/integration/scale-postgres.test.mjs
DSH_BENCH_PASSAGES=30000 node scripts/benchmark-knowledge.mjs
```

除了观察耗时分位，更建议查看基准脚本在受限 `read` 账号下输出的 `EXPLAIN (ANALYZE, FORMAT JSON)` 摘要：确认低频查询命中 `passage_terms_pkey` 与 `passages_pkey` 且零次全表扫描，再结合自身真实词频分布与写入吞吐决定是否启用倒排索引。完整部署与角色授权清单见 [PostgreSQL 存储文档](../../docs/postgres.md)。
