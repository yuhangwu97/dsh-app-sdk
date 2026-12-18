# Python SDK

[中文说明](#中文说明) · [Gateway contract](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/http.md) · [In-process example](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/python/examples/inprocess.py) · [Gateway example](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/python/examples/support.py)

[DSH App SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.md) is an open-source framework for enterprise AI agent applications built on DeepSeek Harness. The Python package targets **Python 3.10+** with **zero external runtime dependencies** (standard library only) and supports two first-class operating modes:

1. **In-Process Mode (zero Node.js, sync & `asyncio` + optional local DSH bridge)**: define strictly validated business tools, run a pure-Python tool-calling agent loop (`DeepSeekModel`, `OpenAIModel`, `ScriptedModel`), search tenant/ACL-scoped Markdown knowledge with Han bigram tokenization and TOCTOU-verified citations, and execute durable approval workflows with CAS checkpoints and receipt reconciliation—all directly in Python, plus an optional loopback `DSHBridgeServer` for isolated local DSH plugin subprocesses.
2. **HTTP Gateway Mode**: connect synchronously (`Client`) or asynchronously (`AsyncDshClient`) to a running Node.js gateway over HTTPS/SSE with operational probes, partial-conflict knowledge sync, and `X-Request-Id` correlation.

---

## Mode 1: In-Process Agent SDK (zero Node.js)

Run the offline end-to-end example with zero external services:

```sh
python3 -m pip install ./clients/python
python3 clients/python/examples/inprocess.py
```

### Identity, authorized business tools & in-process agent

```python
from dsh_app_sdk import (
    DeepSeekModel,  # or OpenAIModel / ScriptedModel
    Principal,
    create_agent,
    skill,
    tool,
)

alice = Principal(tenant="acme", user="alice")

lookup_order = tool(
    name="lookup_order",
    description="Look up an order belonging to the caller's tenant.",
    input_schema={
        "type": "object",
        "properties": {"order_id": {"type": "string", "minLength": 1}},
        "required": ["order_id"],
        "additionalProperties": False,
    },
    authorize=lambda who, data: who.tenant == "acme",
    execute=lambda data, ctx: {"order_id": data["order_id"], "status": "shipped"},
)

agent = create_agent(
    tools=[lookup_order],
    model=DeepSeekModel(api_key="sk-..."),  # or OpenAIModel("https://...", "gpt-4o", api_key="...")
    required_tools=["lookup_order"],
    skills=[skill("returns", "Order returns", "Always verify order status first.")],
    max_model_calls=8,
    timeout=60.0,
)

# Sync or asyncio:
result = agent.run("Check order A41", alice)
# result = await agent.arun("Check order A41", alice)
print(result.text, result.receipts, result.model_calls, result.usage)
```

- `Principal(tenant, user)` and `identity()` reject blank identities with `AppError("DENIED")`.
- `tool(...)` compiles a bounded JSON Schema subset (max depth 4, max 32 keys/object, max 64 total keys, closed objects), supports both sync and `async` `authorize` / `execute`, runs TOCTOU `check_access` before and after execution, caps output at 64 KB, and never leaks internal exception details.
- `OpenAIModel` enforces HTTPS and a server-side API key outside loopback (`127.0.0.1`, `::1`, `localhost`).
- `ScriptedModel` enables deterministic offline CI and unit testing.

### Optional local DSH loopback bridge (`DSHBridgeServer`)

When integrating a local DSH plugin subprocess, `DSHBridgeServer` binds an ephemeral `127.0.0.1:0` server with per-run UUID bearer tokens for `/invoke` (dispatching straight into Python `tool.invoke`) and a model proxy so real model API keys never leave Python:

```python
from dsh_app_sdk import DSHBridgeServer

with DSHBridgeServer([lookup_order], model, alice, max_model_calls=8) as bridge:
    child_env = bridge.child_env()      # APP_BRIDGE, APP_TOKEN, APP_MODEL_TOKEN (no real API key)
    patch = bridge.patch_config()       # Disables shell/fs tools and mounts business-tools
```

### In-process knowledge & cited Q&A

```python
from dsh_app_sdk import ask_knowledge, markdown_knowledge  # async: aask_knowledge

kb = markdown_knowledge()
kb.upsert(
    {
        "tenant": "acme",
        "id": "returns-policy",
        "revision": "rev-1",
        "readers": ["alice"],
        "markdown": "# Return Policy\n\nItems may be returned within 30 days. 退货期限为30天。",
    }
)

answer = ask_knowledge(
    agent=qa_agent,
    knowledge=kb,
    query="退货期限",
    question="How long do I have to return an item?",
    principal=alice,
    validate_answer=lambda cand: "30 days" in cand.answer,
)
print(answer["answer"], answer["citations"])
```

- `markdown_knowledge()` enforces tenant + reader ACLs, optimistic `expected_revision` checks (`DocumentRevisionConflict` / `REVISION_CONFLICT`), and Han bigram + Unicode word tokenization matching TypeScript `keywords()`.
- `ask_knowledge` / `aask_knowledge` validates strict JSON citations and performs TOCTOU `reload()` / `assert_sources()` rechecks both after model generation and after `validate_answer`.

### In-process durable approvals & receipt reconciliation

```python
from dsh_app_sdk import MemoryCheckpointStore, Review, durable_workflow

store = MemoryCheckpointStore(tenant="acme")
flow = (
    durable_workflow("order-refund", "1", store, authorize=lambda a: a["owner"].tenant == "acme")
    .step("prepare", lambda data, ctx: {"order_id": data["order_id"], "amount": data["amount"]})
    .approval("manager", lambda state, review: review["reviewer"].user == "manager-bob")
    .step("refund", issue_refund, reconcile_on_error=True, read_receipt=read_refund_receipt)
)

p1 = flow.start("run-41", {"order_id": "A41", "amount": 99}, alice)
p2 = flow.review("run-41", alice, Review(step="manager", reviewer=bob, decision="approve"))
p3 = flow.reconcile("run-41", alice, {"step": "refund", "attempt": 1})
output = flow.result("run-41", alice)
```

Every `durable_workflow` method also has an `asyncio` counterpart (`astart`, `areview`, `aresume`, `aretry`, `areconcile`, `astatus`, `aresult`), computes a SHA-256 `plan` digest and deterministic `idempotency_key`, persists state via thread-safe CAS, and rechecks historical approvals on every load/resume.

---

## Mode 2: HTTP Gateway Client & Local Workflows

Start the Node.js gateway from the repository root (`npm ci --ignore-scripts --no-audit --no-fund && npm run serve`), then run:

```sh
python3 clients/python/examples/support.py
```

Supply a gateway base URL without `/v1` and a raw session token without the `Bearer` prefix:

```python
import os
from dsh_app_sdk import AsyncDshClient, Client, GatewayError

client = Client(os.environ["DSH_APP_URL"], os.environ["DSH_APP_SESSION"])
try:
    result = client.ask("returns", "How long do I have?", on_status=print, request_id="req-1")
except GatewayError as exc:
    print(exc.status, exc.code, exc.request_id)
else:
    print(result["answer"], result["citations"], client.last_request_id)
```

For `asyncio` services:

```python
async with AsyncDshClient(url, session) as client:
    ok = await client.readyz()
    result = await client.run("Check order A41", on_event=on_progress, request_id="req-2")
    metrics_text = await client.metrics(token=metrics_token)
```

| Method | Return value |
| --- | --- |
| `run(input)` | `RunResult` with `text`, `receipts`, `executedTools`, `modelCalls` and `usage` |
| `chat(thread, input)` | `RunResult` for the specified conversation |
| `team(input)` | `RunResult` from the configured team |
| `search(query, limit=5)` | `list[Passage]` containing `id`, `revision` and `text`. Limit is 1 to 50. |
| `ask(query, question)` | `Answer` containing `answer` and `citations` with source IDs and revisions |
| `sync(changes, dry_run=False, report_partial=False)` | `SyncReport` with counts and one result per document |
| `healthz()` / `readyz()` | `bool` (`True` on 200 `ok`/`ready`, `False` on 503 `unhealthy`/`not_ready`) |
| `metrics(token=None)` | Prometheus exposition `str` from `GET /metrics` (optional Bearer token) |

Every POST method accepts `on_status` / `on_event` for SSE progress (`"processing"` or `"heartbeat"`) and `request_id` for `X-Request-Id` correlation. Both clients refuse redirects, limit plain HTTP and demo tokens to loopback, and never retry requests.

### Publish knowledge & parallel workflows

```python
from dsh_app_sdk import AsyncWorkflow, KnowledgeChange, SyncConflictError

changes: list[KnowledgeChange] = [
    {"op": "upsert", "id": "travel", "markdown": "Submit expenses within 30 days."},
]
try:
    report = client.sync(changes, report_partial=True)
except SyncConflictError as exc:
    print(exc.status, exc.code, exc.completed, exc.request_id)

flow = (
    AsyncWorkflow()
    .step(normalize_query)
    .branch(needs_docs, fetch_context)
    .parallel({"policy": search_policy, "orders": lookup_orders}, concurrency=4)
    .step(combine_results)
)
answer = await flow.run(initial)
```

### Run offline tests

```sh
cd clients/python && python3 -m unittest discover -s tests -v
```

---

## 中文说明

[DSH App SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.zh-CN.md) 是基于 DeepSeek Harness 的开源企业级 AI Agent 应用开发框架。Python SDK 面向 **Python 3.10+**，保持**零外部运行时依赖**（纯标准库），同时支持**进程内模式（In-Process Mode）**与**HTTP 网关模式（HTTP Gateway Mode）**：

### 模式一：纯 Python 进程内 Agent SDK（零 Node.js，同步与 `asyncio` + 可选本地 DSH 回环桥）

直接运行离线完整示例（无需启动网关）：

```sh
python3 -m pip install ./clients/python
python3 clients/python/examples/inprocess.py
```

- **身份与受权业务工具（`runtime.py`）**：`Principal(tenant, user)` 与 `identity()` 拒绝空身份（`AppError("DENIED")`）；`tool(...)` 支持同步与异步 `authorize` / `execute`，严格校验有界 JSON Schema（最大深度 4、单对象最多 32 键、总计最多 64 键、禁止开放对象），执行前后双向 TOCTOU `check_access` 复核，输出上限 64 KB，零异常细节泄露。
- **进程内模型与 Agent 运行时（`agent.py`）**：内置 `DeepSeekModel`、`OpenAIModel`（非回环地址强制 HTTPS 与服务端密钥）与 `ScriptedModel`（离线确定性测试）。`create_agent(...)` 提供同步 `agent.run(...)` 与异步 `await agent.arun(...)`，在纯 Python 进程内执行工具调用循环、白名单校验、`required_tools` 回执校验、`max_model_calls` 上限与超时/取消控制。
- **可选本地 DSH 回环桥接（`DSHBridgeServer`）**：绑定临时 `127.0.0.1:0` 端口与单次运行 UUID Bearer 令牌，暴露 `/invoke`（直接派发至 Python 进程内 `tool.invoke`）及模型代理（真实 API Key 永不离开 Python 进程），与 TypeScript 保持一致的宿主-子进程隔离契约。
- **进程内知识库与带引用问答（`knowledge.py`）**：`text_knowledge` 与 `markdown_knowledge`（租户 + 读者 ACL、乐观 `expected_revision` 冲突检测、与 TypeScript `keywords()` 一致的汉字二元切词 + 词元分词）；`ask_knowledge` / `aask_knowledge` 强制 JSON 引用校验并在生成与自定义校验器后执行 TOCTOU `reload()` / `assert_sources()` 复核。
- **进程内持久化审批与回执对账（`durable.py`）**：线程安全 `MemoryCheckpointStore`（CAS）与 `durable_workflow`（`.step`、`.approval`、`.start`、`.review`、`.resume`、`.retry`、`.reconcile`、`.status`、`.result` 及完整 `a*` 异步方法），内置 SHA-256 `plan` 摘要、确定性 `idempotency_key`、错误留存 `reconcile_on_error` + `read_receipt` 对账，以及恢复时的历史审批复核。

### 模式二：HTTP 网关客户端与本地并行工作流

在仓库根目录启动 Node.js 网关（`npm ci --ignore-scripts --no-audit --no-fund && npm run serve`）后，可运行 `python3 clients/python/examples/support.py` 或 `DSH_APP_SESSION=demo-editor python3 clients/python/examples/workflow.py`：

- **同步与异步网关客户端**：`Client` 与 `async with AsyncDshClient(...) as client:` 提供 `run`、`chat`、`team`、`search`、`ask`、`sync`、`healthz`、`readyz`、`metrics` 九个方法，支持 SSE 回调、`X-Request-Id` 关联、`SyncConflictError` 部分回执，拒绝重定向且非回环禁止明文 HTTP。
- **本地并行工作流**：`Workflow` 与 `AsyncWorkflow` 支持不可变链式 `.step(...)`、`.branch(...)`、`.parallel(tasks, concurrency=4)`，遇错级联取消并发出保留 `__cause__` 的 `StepError`。
