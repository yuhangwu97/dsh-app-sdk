# Load and recovery checks · 负载与恢复实测

[原始数据 / Measurements](validation/2026-12-16.json) · [隔离检查 / Worker isolation](isolation-check.md) · [检索 / Retrieval](knowledge-scale.md) · [客户端 / Clients](client-compatibility.md)

## 2026-12-16 · 企业身份与故障演练

[测试记录](validation/2026-12-16-enterprise.json) · [OAuth 接入与复现](enterprise-identity.md) · [持续检查](enterprise.md#check-the-running-stack-over-time)

- 核心 297 项、PostgreSQL 28 项全部通过。四个应用模板分别安装打包后的 SDK 并运行成功。
- 本地授权服务器签发服务令牌，HTTP 网关分别连接内存知识库与 PostgreSQL。两组测试均验证了租户隔离、操作范围、目标服务、令牌撤销、成员移除和检索中途撤权。组织目录使用内存数据，员工单点登录仍待验收。
- 另用角色令牌检查两个容器网关。开发期间连续观察 360 秒，核对 5,368 次授权读取，拒绝 270 次跨租户读取。最终版检查脚本分别识别主动中断与网关重启，两次均以非零状态退出。恢复后短测通过，数据库剩余测试段落为零。
- 本轮为单机低负载抽样。长时间稳定性、跨主机容灾、DeepSeek 付费接口和外部 Dify、RAGFlow 服务仍需独立验证。

## 2026-12-16 · 追加验证

[本轮测试数据](validation/2026-12-16-recovery.json) · [报销规则评测](answer-validation.md) · [私有部署操作](enterprise.md#check-the-running-stack-over-time)

- 核心测试 284 项，PostgreSQL 集成测试 28 项，均无失败或跳过。新增的下游回执测试让业务表先提交，再模拟响应丢失。两个连接同时核对，只有一个能保存结果，没有再次发起业务写入。
- 在同一台主机的两个独立 PostgreSQL 16 实例间执行逻辑恢复。校验集群标识不同，在目标实例重新创建六个登录角色并使用新密码。恢复后按受限角色回查两个租户的同名资料。未授权读者均被拒绝。核对失联批次后只写第二项，审批通过后拒绝重复审批，原库的待审与批次状态均未改变。
- 实际启动两个网关和一个数据库的 Compose 项目，停机重建容器后复核两租户的同名文档和版本。重建后连续检查 180 秒，核对 2,668 次授权读取，拒绝 136 次跨租户读取。这是短时低负载检查，仍需长时间运行验收。另在两个无外网容器中验证受信任插件，两个插件回执分别为 300 和 303 分。私有部署默认关闭插件，两个测试独立进行。
- 扩大到十万段资料。150 组配对查询的排名一致，低频词 P50 从 62.45 降到 25.60 毫秒，常见词从 233.23 升到 237.06 毫秒。混合词频 P95 从 335.19 降到 316.76 毫秒，新增索引占 518.7 MiB。16 道合成题 Recall@5 仍为 91.67%。当时主机负载较高，仅对比同轮配对结果。
- 15 条合成报销答案均引用正确制度。业务规则保留了 5 条正确答案，拦截 10 条错误答案。另测一条语义正确的改写也被拦截。此示例要求固定句式，实际业务必须独立标注和评估误拒率。

### Repeat the recovery check

After building, use a local Docker engine with Linux containers. The following script starts two disposable loopback databases with random credentials and tmpfs data, runs the PostgreSQL suite, compares same-cluster and independent-cluster restoration, and stops its containers. It uses a pinned pgvector image by default. To select a reviewed local build, set `DSH_TEST_PG_IMAGE`. The restored cluster uses new passwords for the original six role names. Cluster identifiers must differ. The two servers share a physical host, so host loss, point-in-time recovery and real downstream side effects require further testing.

```sh
npm run build
bash scripts/check-postgres.sh
npm run test:pack
```

For a separate, larger corpus use the [local database fixture](postgres.md#local-evaluation) with adequate disk and temporary space. The 100,000-passage run used a 3 GiB tmpfs. Run `DSH_BENCH_PASSAGES=100000 node scripts/benchmark-knowledge.mjs`. Run the [worker isolation tests](isolation-check.md) and [private deployment checks](enterprise.md) separately.

## 2026-12-16 · 首轮本地验证

在开发分支的 dev.11 源码上分阶段实测。使用 Node.js 24.22.3、Apple silicon、Linux 容器、PostgreSQL 16.16 和合成数据。各轮运行时本机也有其他开发活动。下表记录单次结果，不能用来承诺生产吞吐、恢复时间或客户数据安全。

| HTTP 请求 | 租户 / 客户端 | 每租户并发上限 | 时长 | 成功 / 限流 | 成功请求每秒 | P50 / P95 / P99（毫秒） |
| --- | --- | --- | --- | --- | --- | --- |
| 内存检索 | 8 / 64 | 9 | 180 秒 | 1,387,360 / 0 | 7,707.38 | 8 / 16 / 23 |
| 脚本模型问答 | 8 / 4 | 2 | 60 秒 | 323 / 0 | 5.37 | 597 / 1,707 / 2,283 |
| PostgreSQL 检索 | 2 / 32 | 17 | 90 秒 | 73,120 / 3,306 | 811.99 | 38 / 55 / 77 |
| PostgreSQL 检索 | 2 / 32 | 32 | 90 秒 | 59,118 / 0 | 656.68 | 45 / 106 / 156 |

每个租户只放两篇同名测试文档，其中一篇限教师读取。客户端轮流访问各租户，逐次核对结果、版本及租户标记。问答额外核对进入模型的原文。各轮均未观察到错误内容或跨租户结果。脚本模型仅用于测量本地运行时开销。网关和客户端在同一 Node.js 进程，内存采样不含子进程或数据库。百分位只统计成功请求。

数据库使用独立租户角色，每个读取池只有一个连接。请求完成速度不同时，即使总并发固定，单个租户的在途请求也可能超过平均值。上限 17 的测试因收到 HTTP 429 未通过，脚本以非零状态退出。提高测试上限可能增加等待时间，应结合实际连接池和延迟目标选择。未调整 SDK 默认配置。

## 检索选择

下表为每种规模各 150 组串行配对查询。两条路径在各轮返回相同的排序。安装索引需要额外空间和写入维护，先测真实查询分布，再决定是否启用。

| 段落 | 额外空间 | 低频词 P50 毫秒（扫描 → 索引） | 常见词 P50 | 混合词频 P95 |
| --- | --- | --- | --- | --- |
| 10,000 | 51.3 MiB | 8.91 → 3.82 | 23.03 → 23.71 | 37.80 → 34.24 |
| 30,000 | 154.9 MiB | 17.02 → 2.67 | 51.39 → 52.17 | 53.97 → 55.22 |

16 个标注问题中，12 个正例的 Recall@5 为 91.67%，有一个未召回。4 个负例均返回空，禁止命中为 0。此处只比较关键词检索。结果不能说明向量召回或答案事实正确率。业务验收还需冻结独立题集，分别标注可见原文、期望结论和应当拒答的场景，核对宿主的答案校验逻辑。

## 模型、插件与恢复

- 本地 Qwen3-1.7B Q8_0 通过 5 项检查，含一项不调用模型的权限检查。两租户问答、订单工具和计算器使用真实推理。另通过 Go JSON、Python SSE、PostgreSQL 文档导入与撤权、审批后引用更新。多智能体在 256 Token 上限下首次返回 HTTP 500，调至 1024 后连续两次通过。首轮原因未确认，默认值保持 256。
- 两个独立容器同时执行受信任的订单插件，同路径私有文件分别返回 300 和 303 分。跨租户读写、只读账号写入和旧令牌均被拒绝。容器内插件仍可访问工作进程有权读取的文件。
- 使用 pg_dump 和 pg_restore 把两个租户的测试数据还原到同一实例的新库。启用可选关键词索引后，核对同 ID 不同原文、拒绝未授权读取、待审流程仅执行一次、重复审批被拒及原库状态未变。复用了现有角色。未覆盖独立集群、密钥重建、时间点恢复、真实下游副作用或故障切换。
- 未配置 DeepSeek 官方密钥、Dify 和 RAGFlow 测试数据集，未发生付费调用。实际接入见[模型验证](live-evaluation.md)和[外部知识库](rag.md)。上线前仍需要目标部署中的用户身份和出口策略验收、长时间稳定性测试以及独立备份恢复演练。

## Reproduce from source

These are local observations using synthetic records. The client and gateway share a process. Only successful requests contribute to latency percentiles. Each tenant has one visible and one restricted document. The scripted answer workload measures runtime overhead. A wrong result, a failed request, a throttled request or an untested tenant fails the run. Use a dedicated host for capacity planning.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm test
DSH_BENCH_SECONDS=180 node scripts/benchmark-tenants.mjs search
DSH_BENCH_SECONDS=60 node scripts/benchmark-tenants.mjs ask
```

Use the [disposable local pgvector fixture](postgres.md#local-evaluation) with an explicit loopback port and test administrator password. Use the local Docker context that owns the container. For the restore drill, set `DSH_TEST_POSTGRES_CONTAINER` to its full 64-character ID. The fixture creates temporary databases and roles. Never use an application cluster.

```sh
npm run test:postgres
node scripts/verify-restore.mjs
node scripts/benchmark-knowledge.mjs
DSH_BENCH_PASSAGES=30000 node scripts/benchmark-knowledge.mjs
# Run independently. The first run returned 429s with one reader connection per tenant.
DSH_BENCH_CLIENTS=32 DSH_BENCH_SECONDS=90 node scripts/benchmark-tenants.mjs search --postgres
DSH_BENCH_TENANT_LIMIT=32 DSH_BENCH_CLIENTS=32 DSH_BENCH_SECONDS=90 node scripts/benchmark-tenants.mjs search --postgres
```

For inference, configure a trusted [loopback model](live-evaluation.md) and review the installed plugin before running. The local test used a context of 8192, temperature zero and the system instruction `/no_think`. The first multi-agent run failed at 256 output tokens. Two retries at 1024 succeeded. The cause remains uncertain.

```sh
node examples/live.mjs --plugins --json
node test/integration/live-clients.mjs
node test/integration/http-documents.mjs --postgres
node test/integration/live-review.mjs --postgres
DSH_TEST_AGENT_MAX_TOKENS=1024 node test/integration/live-agents.mjs --postgres
```

The original single-cluster drill above reuses cluster roles. It checks application state in a second database on the same server. Off-host disaster recovery, long-duration load, customer-specific retrieval and answer labels, untrusted plugin containment and live hosted providers remain open.
