当 TypeScript SDK 从一个 `createAgent` 封装长到 203 个核心模块（0.12.0 起控制台与企业验收另拆为兄弟包 `studio/`，插件作者/CI 工具另拆为兄弟包 `plugin-kit/`），横跨子进程桥接、知识检索、PostgreSQL 行级安全、企业连接器、多租户网关与 CLI 工具时，扁平的 `src/` 目录几乎必然演变成循环依赖网。TypeScript 编译器默认放行模块环，直到打包器产物异常、初始化顺序踩空，或者安全评审无法证明底层代码没有间接拉入 HTTP 网关与测试工具，问题才会集中爆发。

本文复盘 `dsh-app-sdk` 如何将 203 个核心源码文件重构为 5 层严格单向架构（新增 L3c `capabilities` 子层），并用一个零外部依赖的静态守卫脚本在 CI 中锁死 **0 循环依赖、0 跨层违规**；0.12.0 拆分到兄弟包 `studio/` 的 Studio 代码通过白名单内 44 个 `@yuhangwu97/dsh-app-sdk/internal/<path>.js` 条目（无通配符）单向使用核心，不在该守卫扫描范围内；兄弟包 `plugin-kit/`（`@yuhangwu97/dsh-app-plugin-kit`，4 个源文件）同样在守卫之外，仅使用核心公开入口与 `/tooling` 的插件校验/报告辅助函数。完整设计记录见[架构与决策文档](../../docs/architecture.md)。

## 扁平 `src/` 目录里真实长出的三类坏依赖

在重构前，代码库里并非只有“命名不规范”这种表层问题，而是已经沉淀了三类典型的结构性坏味道：

1. **9 文件运行时强连通分量（SCC）：** 插件静态解析、运行时探活与 Agent 执行缠在了一条大环里——`agent -> runtime -> dsh-plugin -> plugins -> community-module -> ...`。原因很朴素：`inspectDshPlugin` 需要拉起一个最小子进程探活工具清单，探活又借道 `agent`，而插件加载和社区模块解析反过来依赖 `dsh-plugin` 的入口解析函数。
2. **`audit <-> tenant` 双向耦合：** 审计日志需要记录网关操作类型和事件状态（`GatewayOperation`、`GatewayEvent`），于是从 `tenant.ts` 导入类型；而 `tenant.ts` 需要写入审计日志，反过来导入 `audit.ts`。哪怕一边改成 `import type`，类型图里依然存在环。
3. **生产代码反向依赖 `src/testing.ts`：** 运行时核心为了复用本地脚本模型的 `Script` 类型和 SSE 帧生成器 `frames()`，直接从根入口 `testing.ts` 导入。这让测试辅助入口变成了生产构建链的一环，也破坏了“根入口只对外暴露、绝不被内部回引”的边界。

这类问题靠代码评审口头约定守不住。只要工期一紧，顺手加一行相对导入就会把已经解开的环重新焊死。

## 五层单向依赖矩阵与四根入口

我们把 `src/` 拆成 **5 层（9 个顶层目录）+ 4 个根入口**，依赖严格自上而下流动，禁止任何向上导入，也不允许 `src/` 根目录下散落未归类的文件。

```text
Root Entrypoints (禁止被内部导入): src/index.ts | src/testing.ts | src/native.ts | src/cli.ts
  └──▶ studio/**  (@yuhangwu97/dsh-app-studio: 控制台、企业验收、工作台；0.12.0 起的兄弟包)
  └──▶ L4  src/tooling/**       (30 文件: CLI、试点、插件市场、模板、迁移、调试器、插件校验/报告)
  └──▶ L3b src/gateway/**       ( 36 文件: 多租户网关、HTTP/SSE 处理器、OAuth 自省)
  └──▶ L3c src/capabilities/**  ( 17 文件: 原生 web/notify/memory 能力包、审批/策略存储/配额/审计、DSH 插件接入)
  └──▶ L3a src/governance/**    ( 17 文件: 审计、配额、成本、预算、记忆、组织、OTel)
                ├──▶ L2a src/orchestration/** ( 7 文件: workflow/durable 构建器、DAG、审批)
                ├──▶ L2b src/knowledge/**     ( 16 文件: 检索 / 问答 / 同步 / 适配器)
                └──▶ L2c src/connectors/**    ( 19 文件: OpenAPI / 飞书 / Gitea / PG 视图 / web+notify 能力包)
                       │  (三个 L2 领域支柱严禁交叉导入)
                       ▼
                     L1  src/runtime/**       (40 文件: DSH 子进程桥接、插件 worker、Zod 工具、模型、插件、cassette)
                       ▼
                     L0  src/contracts/**     (15 文件: 纯契约类型、AppError、主体与接口)
```

核心 203 个模块精确落在这 10 个分区内（`4 + 15 + 40 + 7 + 16 + 19 + 17 + 17 + 36 + 32 = 203`）：

| 层级 | 目录 / 文件 | 数量 | 允许依赖的下层目标 |
| --- | --- | ---: | --- |
| 根入口 | `src/index.ts`、`testing.ts`、`native.ts`、`cli.ts` | 4 | `index` 仅导出精选的 18 个 1.0 运行时符号（含 `DshError`；不得导入 `tooling/**` 或 PostgreSQL 适配器）；`testing` 仅 L0–L1；`cli` 仅 L4（并为 `console`、`verify --enterprise|--production`、`diagnose`、`init enterprise` 动态加载兄弟包 Studio）；`native` 仅外部依赖 |
| L0 `contracts` | [`src/contracts/`](../../src/contracts/index.ts) | 15 | 仅自身（`contracts`） |
| L1 `runtime` | `src/runtime/**`（含 `dsh-adapter/`、`plugin-worker*.ts` 与 `cassette.ts`） | 40 | `contracts`、`runtime` |
| L2a `orchestration` | `src/orchestration/**` | 7 | `contracts`、`runtime`、`orchestration` |
| L2b `knowledge` | `src/knowledge/**`（含 `adapters/`） | 16 | `contracts`、`runtime`、`knowledge` |
| L2c `connectors` | `src/connectors/**`（含 `web.ts` 与 `notify.ts`） | 19 | `contracts`、`runtime`、`connectors` |
| L3a `governance` | `src/governance/**` | 17 | L0–L2、`governance`（严禁导入 `gateway`） |
| L3c `capabilities` | `src/capabilities/**` | 17 | `contracts`、`runtime`、`connectors`、`capabilities`（不得导入 `gateway`/`tooling`） |
| L3b `gateway` | `src/gateway/**` | 36 | L0–L2、`governance`、`gateway` |
| L4 `tooling` | `src/tooling/**`（含插件校验/报告引擎 `plugins/verify.ts`、`plugins/registry.ts` 与 `connectors-catalog.ts`） | 32 | L0–L4 全部业务层 |
| 兄弟包 `studio/`（不在守卫内） | `studio/**`（70 个源文件，独立包） | 70 | 通过白名单内 44 个 `@yuhangwu97/dsh-app-sdk/internal/<path>.js` 条目单向使用核心；核心 `src/` 不得静态导入 `studio/**` |
| 兄弟包 `plugin-kit/`（不在守卫内） | `plugin-kit/**`（4 个源文件，独立包） | 4 | 通过核心公开入口与 `/tooling` 插件校验/报告辅助函数使用核心；核心 `src/` 不得导入 `plugin-kit/**` |

除层间矩阵外，守卫还锁死了两条**层内隔离规则**与两条**边界规则**：

1. **`runner-isolation`：** [`src/runtime/runner.ts`](../../src/runtime/runner.ts) 禁止导入 `dsh-plugin.ts`、`agent.ts` 或 `plugin-loader.ts`，确保底层子进程与回环凭据桥接不感知高层插件解析。
2. **`knowledge-sync-no-adapters`：** [`src/knowledge/sync.ts`](../../src/knowledge/sync.ts)、`ingestion.ts` 和 `sync-batch.ts` 禁止导入 `knowledge/adapters/**`，保证增量同步与批次恢复语义彻底与存储实现解耦。
3. **`root-entry-no-tooling-or-postgres`：** [`src/index.ts`](../../src/index.ts) 禁止导入 `tooling/**` 与 `knowledge/adapters/postgres*`；CLI、控制台、插件市场与 PostgreSQL 工具改由 `./tooling` 与 `./postgres` 子路径导出。
4. **`deepseek-ai-import-boundary`：** `@deepseek-ai/*` 裸导入只允许出现在 [`src/runtime/dsh-adapter/**`](../../src/runtime/dsh-adapter/index.ts) 与根入口 `src/native.ts`；`dsh-adapter/` 统一封装运行时、启动、插件市场、工具、Web 与凭据解析。

## 拆解全部循环依赖的五个外科手术模式

清零循环依赖没有靠大拆大建，而是用了五个克制、可复用的重构手法。

### 1. 把跨层契约下沉到 L0，把测试辅助从生产链剥离

把 `AppError`、`Principal`、`Model`/`Script`、`Passage`/`Knowledge` 以及 `GatewayOperation`/`GatewayEvent` 统一收口到 [`src/contracts/index.ts`](../../src/contracts/index.ts) 与 [`src/contracts/gateway.ts`](../../src/contracts/gateway.ts)。此后 [`src/governance/audit.ts`](../../src/governance/audit.ts) 只依赖 L0 契约，不再碰 `gateway/tenant.ts`。

同时，将脚本模型帧生成逻辑下移到 [`src/runtime/script-frames.ts`](../../src/runtime/script-frames.ts)，[`src/testing.ts`](../../src/testing.ts) 退回纯粹的薄包装入口，仅向下导入 `contracts/model.ts` 与 `runtime/script-frames.ts`。生产代码从此彻底零引用 `testing.ts`。

### 2. 拆出 `probe.ts` 与 `plugin-source.ts`，直接劈开 9 文件大环

原来的插件模块同时承担两件事：静态解析包路径与 `package.json` 校验，以及拉起子进程探活已注册工具。把前者抽进 [`src/runtime/plugin-source.ts`](../../src/runtime/plugin-source.ts)（`resolveSource`、`loadDshPlugin`），把后者抽进仅 25 行的 [`src/runtime/probe.ts`](../../src/runtime/probe.ts)（直接调用 `runOnce`）：

```ts
// src/runtime/probe.ts — 仅依赖 contracts 与 runner.ts，不再绕道 agent.ts
export async function probeRuntime(opts: RuntimeOptions, signal: AbortSignal) {
  let observed: string[] | undefined
  let messages = ''
  const script: Script = (request) => {
    observed = (request.tools ?? []).map((t) => t.name).sort()
    messages = JSON.stringify(request.messages)
    return 'ok'
  }
  await runOnce(
    { ...opts, model: { script } },
    'Check capability inventory.',
    { principal: { tenant: 'probe', user: 'probe' }, signal },
    true,
  )
  if (!observed) throw new AppError('RUNTIME_FAILED', 'No model request observed')
  return { observed, messages }
}
```

拆完之后，依赖图变成清晰的无环树：`agent.ts` 和 `dsh-plugin.ts` 都向下依赖 `probe.ts`，`plugin-loader.ts` 与 `community-module.ts` 都向下依赖 `plugin-source.ts`，`runner.ts` 位于最底端。对外公开的 API 签名没有改动一个字符。

### 3. 用私有 `WeakMap` 注册同步元数据，兼顾解耦与权限收敛

增量同步 [`src/knowledge/sync.ts`](../../src/knowledge/sync.ts) 需要读取文档的 `revision`、ACL `readers` 以及向量模型维度，但又不能导入 `memory.ts` 或 `postgres.ts`，也不能把内部元数据挂在公开的 `Knowledge` 对象属性上（防止读侧代码或 `{ ...index }` 浅拷贝把 ACL 漏出去）。

解法是在 L0 [`src/contracts/knowledge.ts`](../../src/contracts/knowledge.ts) 放一个模块私有的 `WeakMap`：

```ts
// src/contracts/knowledge.ts
const syncMetadata = new WeakMap<Knowledge, SyncMetadataReader>()

export function registerSyncMetadata(index: Knowledge, reader: SyncMetadataReader): void {
  syncMetadata.set(index, reader)
}

export function getSyncMetadata(index: Knowledge): SyncMetadataReader | undefined {
  return syncMetadata.get(index)
}
```

[`memory.ts`](../../src/knowledge/adapters/memory.ts) 与 `postgres.ts` 在构造知识库实例时向 `WeakMap` 注册元数据读取器；`sync.ts` 只通过 `getSyncMetadata(index)` 按需取用。既满足了 `knowledge-sync-no-adapters` 隔离规则，又让对象被 GC 时元数据自动释放，且读侧接口永远拿不到任意文档的 ACL 列表。

### 4. L2 三支柱横向隔离 + L3 单向 `gateway -> governance`

编排（`orchestration`）、知识（`knowledge`）和连接器（`connectors`）共享 L0/L1，但彼此完全不可见；跨支柱组合只在 L3 [`src/gateway/tenant.ts`](../../src/gateway/tenant.ts) 或宿主应用层完成。在 L3 内部，[`src/governance/audit.ts`](../../src/governance/audit.ts) 通过导出内部 `Symbol('gateway audit')`（`openAudit`）暴露写入钩子，由 `gateway/tenant.ts` 单向调用，治理层对网关实现一无所知。

### 5. 与分层一一对应的 `package.json` 子路径导出

分层理顺后，[`package.json`](../../package.json) 的 `exports` 字段按层开放子路径入口（根入口 + 15 个子路径 barrel，含 `/capabilities`），业务方无需为了用单个能力把整套控制台和 CLI 拖进依赖图。根入口仅保留 1.0 的 18 个精选运行时符号（含 `DshError`），其余核心符号通过对应子路径导入。核心还导出 `./package.json` 与仅限兄弟包使用的 44 个 `./internal/<path>.js` 白名单条目（`exports` 共 61 个条目 = 根入口 + 15 个子路径 + `./package.json` + 44 个 internal；无通配符，非公开 API）；Studio 是独立的 `@yuhangwu97/dsh-app-studio` 包，拥有自己的根导出。下方块列出 17 个公开条目与一个代表性的 internal 白名单条目（其余 43 个 `./internal/<path>.js` 条目形式相同；不存在 `./internal/*` 通配符）：

```json
{
  "exports": {
    ".": { "types": "./dist/index.d.ts", "import": "./dist/index.js" },
    "./app": { "types": "./dist/gateway/app-entry.d.ts", "import": "./dist/gateway/app-entry.js" },
    "./client": { "types": "./dist/gateway/client.d.ts", "import": "./dist/gateway/client.js" },
    "./vercel": { "types": "./dist/gateway/vercel.d.ts", "import": "./dist/gateway/vercel.js" },
    "./testing": { "types": "./dist/testing.d.ts", "import": "./dist/testing.js" },
    "./native": { "types": "./dist/native.d.ts", "import": "./dist/native.js" },
    "./contracts": { "types": "./dist/contracts/index.d.ts", "import": "./dist/contracts/index.js" },
    "./runtime": { "types": "./dist/runtime/index.d.ts", "import": "./dist/runtime/index.js" },
    "./orchestration": { "types": "./dist/orchestration/index.d.ts", "import": "./dist/orchestration/index.js" },
    "./knowledge": { "types": "./dist/knowledge/index.d.ts", "import": "./dist/knowledge/index.js" },
    "./connectors": { "types": "./dist/connectors/index.d.ts", "import": "./dist/connectors/index.js" },
    "./capabilities": { "types": "./dist/capabilities/index.d.ts", "import": "./dist/capabilities/index.js" },
    "./governance": { "types": "./dist/governance/index.d.ts", "import": "./dist/governance/index.js" },
    "./gateway": { "types": "./dist/gateway/index.d.ts", "import": "./dist/gateway/index.js" },
    "./postgres": { "types": "./dist/knowledge/adapters/postgres.d.ts", "import": "./dist/knowledge/adapters/postgres.js" },
    "./tooling": { "types": "./dist/tooling/index.d.ts", "import": "./dist/tooling/index.js" },
    "./internal/contracts/errors.js": { "types": "./dist/contracts/errors.d.ts", "import": "./dist/contracts/errors.js" },
    "./package.json": "./package.json"
  }
}
```

## 零外部依赖 CI 门禁：`scripts/check-layers.mjs` 如何工作

很多团队会引入 `dependency-cruiser` 或整套 ESLint 插件来校验架构边界，但对于一个强调供应链可控的 SDK，我们选择用纯 Node.js 24 ESM 编写 [`scripts/check-layers.mjs`](../../scripts/check-layers.mjs)，零第三方依赖、亚秒级完成全库扫描，并在 [`.github/workflows/sdk.yml`](../../.github/workflows/sdk.yml) 中置于 `npm test` 之前执行。

它的核心由五段流水线组成：

1. **手写词法扫描器（`tokenize`）：** 安全剥离单行/多行注释、字符串、含嵌套 `${...}` 的模板字面量，并用前驱 token 启发式区分正则字面量与除法运算符，避免把注释或字符串里的 `import(...)` 误报成真实依赖。
2. **四类导入提取（`parseImports`）：** 精确区分静态运行时 `import`、静态 `export ... from` 重导出、动态 `import()` 以及纯类型导入（`import type`、内联 `{ type A }`、`import('...').Type`、`typeof import(...)`）。同时正确识别 `import type from './mod.js'` 这类名为 `type` 的运行时默认导入。
3. **NodeNext 路径解析与分区归类：** 将 TypeScript ESM 的 `.js` 相对路径映射回 `.ts`/`.js`/`.mts`/`.mjs` 源文件，拦截指向 `src/` 之外或不存在文件的悬空导入，以及 `src/` 下未归入 8 个层级目录或 4 个根入口的散落文件。
4. **Tarjan SCC + 规范基本环枚举（`findCycles`）：** 先对运行时边（静态 + 动态）跑 Tarjan 强连通分量和 Johnson 风格 DFS，再对全量边（含 `import type`）跑第二遍并去重，从而把 `runtimeCycles` 与 `typeCycles` 分开报告，且每条环都精确标注每一步的边类型（`runtime` / `dynamic` / `type`）。
5. **裸包名边界检查：** 记录所有非相对路径的 import 说明符，禁止在 `src/runtime/dsh-adapter/**` 与 `src/native.ts` 之外导入 `@deepseek-ai/*`。

守卫本身由 [`test/layers.test.mjs`](../../test/layers.test.mjs) 反向验证——使用临时目录夹具覆盖词法边界、自环、动态导入环、纯类型环、跨层违规、根入口违规、`runner-isolation` / `knowledge-sync-no-adapters` 以及 CLI 退出码和 `--json` 输出。在仓库根目录可直接复验：

```sh
npm run check:layers
node --test test/layers.test.mjs
```

通过时输出精确统计：

```text
PASS: Architecture layering check passed (203 files, 937 internal imports, 0 violations).
```

## 诚实的工程权衡

这套方案不是免费的午餐，落地前需要接受三项现实成本：

- **前期开发摩擦略增：** 你不能再随手从 `orchestration` 跨柱导入 `knowledge` 里的内部辅助函数，必须思考它属于 L0 契约还是 L3 组合层。这在初期会多花几分钟，但能省掉后期数天的解耦返工。
- **手写词法分析器的边界：** `scripts/check-layers.mjs` 针对标准 TypeScript / ESM 相对导入设计，不追踪动态拼接路径的 `import(variable)` 或 CommonJS `require()`。我们在规范上要求所有内部模块一律使用静态或字面量 ESM 导入，以换取零依赖和毫秒级检查速度。
- **子路径导出的维护纪律：** 公开了 `./runtime`、`./gateway`、`./postgres` 等子路径后，内部文件移动必须保持各层 `index.ts` 桶导出稳定，避免破坏按子路径导入的下游应用。

对于承载模型密钥隔离、多点权限复核与持久化审批的企业级 SDK 而言，把架构边界变成机器可验证的 CI 门禁，比在文档里写十页规范更可靠——低层永远不可能悄悄拉入高层或测试入口，每一次安全评审都可以按层收敛。
