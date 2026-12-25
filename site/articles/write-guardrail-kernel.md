AI 真正进入生产环境时，最难的从来不是让模型「调一个工具」，而是让它**在并发、重试、断线与多租户并发下安全地执行一次写入**。如果把权限校验、审批状态和幂等控制都绑在某个特定 Agent 框架上，换一套运行时就得重来一遍。

`@yuhangwu97/dsh-app-guardrails` 把这套能力剥离成一个零 DSH 运行时依赖的独立内核：无论上层用 Vercel AI SDK、LangGraph、MCP 还是自研循环，任何写入都必须走完同一条确定性路径：`authorize -> approve -> claim(CAS) -> execute(idempotencyKey) -> reconcile -> receipt/audit`。

## 1. 为什么不能靠 Prompt 和工具描述约束写入？

很多接入方案把「只读还是写入」当成给模型看的提示词，甚至直接信任远端 MCP Server 返回的 `annotations.readOnlyHint`。一旦上游描述漏标、自相矛盾，或者客户端超时后模型自己重试，就可能把本来应该审批的采购单、退款或删库动作重放两遍。

内核在入口就做 Fail-Closed 分类，对应实现见 [`validateTool`](../../guardrails/src/kernel.ts) 与 [`classifyMcpTool`](../../guardrails/src/mcp.ts)：

| 工具声明 | 内核分类 | 准入要求 |
| :--- | :--- | :--- |
| `readOnly: true && destructive !== true` | 只读工具 | `authorize` 通过后直接执行 |
| 其它任意声明（含默认/未声明/矛盾注解） | 写入工具 | 强制要求 `approval.idempotencyKey`，默认需要审批 |
| MCP `readOnlyHint: true && destructiveHint: true` | 写入工具 | 拒绝采信互相矛盾的只读注解，显式按写入处理 |
| 宿主 `writeTools` / `readTools` 显式策略 | 覆盖注解 | 宿主策略优先级高于 MCP 远端声明 |

即使宿主把某个写工具的 `approval.required` 设为返回 `false`，这个工具依然要走完业务幂等键派生、`receiptStore.compareAndSwap` 认领与审计落盘；而且只要 `required` 回调抛出异常或返回非布尔值，内核立即以 `INVALID_INPUT` 拒绝执行，绝不隐式放行。

## 2. Create-Time Schema：`argsHash` 参数绑定与审批防篡改

在幂等键实践里，有一个高频生产事故：**同一把业务幂等键被复用，但参数变了**。比如第一笔请求拿着 `orderId: "ord-100"` 审批了 50 元退款，超时或客户端组装错误后，第二笔请求复用同一个 `idempotencyKey`，却把金额改成了 5000 元。

`createWriteGuardrail` 在规范化入参快照时同步计算 [`argsFingerprint`](../../guardrails/src/kernel.ts)，把参数指纹 `argsHash` 同时写进 `ApprovalRequest` 和持久化 `Receipt`：

1. 调用 `call()` 时，如果同一个 `receiptKey` 已存在回执或待审批请求，先比对 `existing.argsHash !== argsHash`。
2. 一旦检测到同键不同参，直接审计记录 `deny` 并抛出 `GuardrailError('INVALID_INPUT', 'Idempotency key reuse with different arguments')`。
3. 在审批通过准备执行 `executeApproved()` 前再次复核 `existing.argsHash` 与待执行请求的 `argsHash`，防止长耗时审批期间状态漂移。
4. 仅当历史遗留回执本身没有 `argsHash` 字段时才保留向后兼容重放；所有新回执默认强绑定参数指纹。

同时，`decide()` 内置职责分离（Separation of Duties）：同一租户下，发起人 `owner.user` 不能审批自己的请求；跨租户调用、跨租户审批、跨租户查回执或查审计全部 Fail-Closed 拒绝。

## 3. CAS 回执认领与「未知结果」显式对账

网络超时或进程崩溃时，最危险的行为是把异常简单映射成「失败」然后让模型重试——下游可能已经扣款成功，只是回包丢了。

内核通过 [`ReceiptStore`](../../guardrails/src/stores.ts)（支持 Memory、File 与 PostgreSQL）的原子 `compareAndSwap` 解决并发与断线边界：

```
approve ──▶ CAS(key, null -> { status: 'pending', revision: 0 })
               │
               ├── CAS 失败 ──▶ 读取已存在回执（completed/failed 直接重放，pending 走对账）
               │
               └── CAS 成功 ──▶ execute(snapshot, { idempotencyKey, receiptKey, requestId })
                                   ├── 正常返回 ──▶ 校验 outputBytes ──▶ CAS 更新为 completed
                                   ├── GuardrailError(knownFailure=true) ──▶ CAS 更新为 failed
                                   └── 未知异常 / 超时 ──▶ 保持 pending + status: 'unknown' + needsReconcile: true
```

- **并发审批不重放**：两个复核人或两次并发请求同时触发 `executeApproved`，只有一个能拿到 `null -> pending` 的 CAS 认领权；另一个立刻读到同一条回执并等待或重放结果。
- **已知失败不盲目重试**：下游明确确认业务失败（`knownFailure: true`）时落盘终态 `failed` 回执，后续重放直接返回终态。
- **未知失败只对账不重提交**：回包丢失时保留 `pending` 占位，只能通过工具提供的只读 `reconcile` 回调或独立的 [`createReconcileWorker`](../../guardrails/src/reconcile.ts) 向宿主查询下游真实状态，不能再次盲目 `execute`。

## 4. MCP 代理、HTTP Sidecar 与 14 项 Write-Safe 一致性验证

除了嵌入式内核，[`@yuhangwu97/dsh-app-guardrails`](../../docs/guardrails-package.md) 还把同样的语义扩展到了进程边界之外：

- **MCP 审批代理（[`guardrails/src/mcp.ts`](../../guardrails/src/mcp.ts)）**：把任意 Stdio 或 HTTP/SSE MCP Server 包装在写护栏内核之后；内置 SSRF 防护（`isBlockedMcpHost` 默认拦截回环地址、内网 IPv4/IPv6 与云厂商元数据主机）、重定向安全校验证、按租户和工具隔离的固定窗口 + 并发限流。
- **HTTP Sidecar 网关（[`guardrails/src/http.ts`](../../guardrails/src/http.ts)）**：提供 `/v1/authorize`、`/v1/approve`、`/v1/execute`、`/v1/reconcile`、`/v1/receipts/:key` 和 `/v1/audit` 严格 JSON 接口；其中 `/v1/execute` 依然强制走审批门禁，绝不暴露裸执行入口，且未配置鉴权器时整站以 `NOT_CONFIGURED` fail closed。
- **14 项 Write-Safe 一致性套件（[`guardrails/src/conformance.ts`](../../guardrails/src/conformance.ts)）**：通过 `runWriteSafeConformance()` 对内核实例、MCP 代理或运行中的 HTTP Gateway 自动验证授权前置、防自批、参数指纹防串改、CAS 并发认领、丢包对账、审计无参数/PII、有界输出、租户隔离和 26 个固定错误码等 14 项不变量，并生成 `write-safe-conformance/v1` 报告与徽章（缺少受控夹具时诚实标记 `skipped`，绝不把跳过当通过）。

相关源码与文档：
- [写护栏内核源码 `guardrails/src/kernel.ts`](../../guardrails/src/kernel.ts)
- [14 项一致性验证源码 `guardrails/src/conformance.ts`](../../guardrails/src/conformance.ts)
- [独立写护栏包文档 `docs/guardrails-package.md`](../../docs/guardrails-package.md)
- [跨框架适配器测试 `guardrails/test/real-frameworks.mjs`](../../guardrails/test/real-frameworks.mjs)
