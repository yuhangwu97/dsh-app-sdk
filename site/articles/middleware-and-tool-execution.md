在构建 Agent 运行时的时候，研发团队往往会同时遇到两类截然相反的诉求：一边希望模型调用和工具执行拥有丰富的横切能力（重试、缓存、脱敏、降级、并行执行、流式进度）；另一边又必须守住一条红线——**任何中间件或并发调度器，都不能把受审批保护的写入变成「静默重试」或「绕过审批的并发直调」**。

`dsh-app-sdk` 把这两部分拆成两个彼此配合、边界清晰的无副作用边界模块：[`src/runtime/middleware.ts`](../../src/runtime/middleware.ts) 与 [`src/runtime/tool-execution.ts`](../../src/runtime/tool-execution.ts)。

## 1. 写入工具为什么默认关闭 `retry` 和 `cache`？

在普通的 HTTP 客户端里，给所有请求包一层 `retry()` 和 `cache()` 是常见做法；但在 Agent 工具链里，如果模型把一个写入工具也包进可重试中间件，哪怕工具内部有校验，外层自动重放依然极易破坏幂等边界。

[`wrapTool`](../../src/runtime/middleware.ts) 在选项解析阶段就显式区分了只读与写入语义：

- **默认按写入分类**：只要没有显式传入 `readOnly: true`，`wrapTool(tool, ...)` 就把工具视为写操作。
- **审批工具禁止降级为只读**：若 `tool.requiresApproval === true` 且传入 `readOnly: true`，直接抛出 `Approval-gated tools must be write-classified`。
- **`retry` / `cache` 自动失活**：写入分类工具上的通用 `retry()` 和 `cache()` 默认处于 inactive 状态（除非显式声明这是读工具），而 `timeout`、`validate`、`redact`、`metrics`、`mock` 依然正常工作，且外层中间件不会替换原工具自带的 `authorize`、审批流与回执契约。

同样为了防止配置失控，所有内置策略都带有硬上限常量：

| 策略常量 | 上限 / 默认值 | 说明 |
| :--- | :--- | :--- |
| `MIDDLEWARE_MAX_RETRIES` | `5` | 仅对只读或显式允许写重试的幂等调用生效 |
| `MIDDLEWARE_MAX_BACKOFF_MS` | `5000 ms` | 退避上限 |
| `MIDDLEWARE_DEFAULT_TIMEOUT_MS` / `MAX` | `15_000` / `60_000 ms` | 工具与模型超时窗口 |
| `MIDDLEWARE_MAX_CACHE_ENTRIES` / `TTL` | `1000` 条 / `3_600_000 ms` | 有界内存缓存（默认 TTL `30_000 ms`） |

在模型侧，[`wrapModel`](../../src/runtime/middleware.ts) 对应提供 `fallback`、`routing`、`retryModel`、`cacheModel`、`repairJson`、`metricsModel` 与 `timeoutModel`，把多模型灾备与结构化输出修复从业务逻辑里剥离出来。

## 2. 有界并发与流式事件：`executeTools` 与 `streamTools`

单步里模型经常一次发出多个独立 tool call（例如同时查库存、查客户信誉、查物流状态）。如果全部串行会拖慢首响；如果无限制 `Promise.all`，一旦上游发来几十个调用就可能把连接池打满或内存打爆。

[`executeTools`](../../src/runtime/tool-execution.ts)（别名 `runTools`）与异步生成器 [`streamTools`](../../src/runtime/tool-execution.ts)（别名 `executeToolStream`）统一收敛了批量调用的边界参数：

- **调用数量与并发度硬上限**：单批最多接收 `TOOL_EXECUTION_MAX_CALLS = 64` 个调用，并发度 `concurrency` 上限 `TOOL_EXECUTION_MAX_CONCURRENCY = 8`（默认 `1` 顺序执行）。
- **单工具超时与整批总截止时间**：单工具超时上限 `TOOL_EXECUTION_MAX_TIMEOUT_MS = 300_000 ms`，整批总 `deadlineMs` 上限 `TOOL_EXECUTION_MAX_DEADLINE_MS = 600_000 ms`。任意外部 `signal`、`deadlineMs` 或 `continueOnError: false` 触发时，运行中的调用会被中止，尚未开始调度的调用直接按 `'aborted'` / `'skipped'` 收尾。
- **可控的取消宽限期 `abortGraceMs`**：默认 `TOOL_EXECUTION_DEFAULT_ABORT_GRACE_MS = 25 ms`（上限 `1000 ms`），在收到中断信号后给在途异步句柄留出短暂清理窗口，既能回收资源，又不会被挂死 Promise 无限拖住。

## 3. 事件脱敏截断 vs. 调用方完整结果

很多流式执行器都会踩到一个安全坑：为了在 UI 上展示 `tool:progress` 和 `tool:result`，顺手把原始输出和参数全量塞进事件流，结果秘密字段或超大 JSON 通过 SSE 或日志管道泄漏出去。

`streamTools` 对事件通道与直接返回值做了明确的职责拆分：

1. **事件序列**：按单调递增 `seq` 发出 `tool:start`、`tool:progress`、`tool:result`、`tool:error` 与终态 `run:complete`。
2. **进度与负载有界**：每个调用默认最多接收 `TOOL_EXECUTION_DEFAULT_PROGRESS_LIMIT = 32` 条进度（上限 `256`），超出静默忽略；事件内的 `progress` 与 `output` 均经过脱敏和字节截断（默认 `4096` bytes，上限 `65_536` bytes），并如实标记 `outputBytes` 与 `outputTruncated`。
3. **返回给宿主模型的 `ToolExecutionResult` 保留完整输出**：已授权的调用方依然拿得到未经截断的原始结果，不影响后续推理。

## 4. `approvalScope` 防绕过边界

最关键的一条设计约束在 `runOne` 调度前执行：当 `tool.requiresApproval === true` 时，`executeTools` **绝对不会直接退回调用 `tool.invoke()`**。

宿主必须显式传入 `approvalScope`（或函数别名 `executeApproved`），由宿主的审批/回执链路接管这次调用并返回字符串结果；只要缺少 `approvalScope`，即使批处理已经开始，该调用也会直接 fail closed：返回 `status: 'failed'` 与 `error: { code: 'NOT_CONFIGURED' }`，和单工具未配置审批入口时的错误码完全一致。

相关源码与文档：
- [中间件模块 `src/runtime/middleware.ts`](../../src/runtime/middleware.ts)
- [并行与流式工具执行 `src/runtime/tool-execution.ts`](../../src/runtime/tool-execution.ts)
- [中间件指南 `docs/middleware.md`](../../docs/middleware.md)
- [工具执行指南 `docs/tool-execution.md`](../../docs/tool-execution.md)
- [并行与流式测试 `test/tool-parallel-streaming.test.mjs`](../../test/tool-parallel-streaming.test.mjs)
