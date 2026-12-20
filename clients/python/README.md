# Python SDK

[中文说明](#中文说明) · [Gateway contract](https://github.com/yuhangwu97/dsh-app-sdk/blob/v0.7.0/docs/http.md) · [In-process example](https://github.com/yuhangwu97/dsh-app-sdk/blob/v0.7.0/clients/python/examples/inprocess.py) · [Gateway example](https://github.com/yuhangwu97/dsh-app-sdk/blob/v0.7.0/clients/python/examples/support.py)

[DSH App SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/v0.7.0/README.md) is an open-source framework for enterprise AI agent applications built on DeepSeek Harness. The Python package targets **Python 3.10+** with **zero external runtime dependencies** (standard library only) and supports two first-class operating modes:

1. **In-Process Mode (zero Node.js, sync & `asyncio` + optional local DSH bridge)**: define strictly validated business tools, run a pure-Python tool-calling agent loop (`DeepSeekModel`, `OpenAIModel`, `ScriptedModel`), search tenant/ACL-scoped Markdown knowledge with Han bigram tokenization and TOCTOU-verified citations, and execute durable approval workflows with CAS checkpoints and receipt reconciliation—all directly in Python, plus an optional loopback `DSHBridgeServer` for isolated local DSH plugin subprocesses.
2. **HTTP Gateway Mode**: connect synchronously (`Client`) or asynchronously (`AsyncDshClient`) to a running Node.js gateway over HTTPS/SSE with operational probes, partial-conflict knowledge sync, and `X-Request-Id` correlation.

## Install v0.7.0

Install the Python client from the repository tag in your virtual environment. This release does not publish to PyPI.

```sh
python3 -m pip install 'dsh-app-sdk @ git+https://github.com/yuhangwu97/dsh-app-sdk.git@v0.7.0#subdirectory=clients/python'
```

| Version | Capabilities | Required services | Examples |
| --- | --- | --- | --- |
| [v0.1.0](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.1.0/clients/python) | Sync and async HTTP/SSE clients, local workflow orchestration and gateway knowledge sync | Running DSH gateway for remote calls | [Support and publishing examples at the release tag](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.1.0/clients/python/examples) |
| [v0.7.0](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.7.0/clients/python) | Includes `run_app`, `ask_question`, in-process tools, Agent, knowledge, durable workflows and the optional DSH bridge | Running gateway for HTTP calls. Scripted local agents run offline. Direct model adapters require a model endpoint. The bridge requires a local DSH subprocess. | [Gateway Q&A](examples/ask.py), [offline Agent](examples/inprocess.py) |

To try the unreleased v0.11.0 candidate, run `python3 -m pip install ./clients/python` in a virtual environment from the root of a local candidate checkout. Use a gateway built from the same revision.

## Mode 1: In-Process Agent SDK

From the root of a `v0.7.0` checkout, install the local package and run the offline example:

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

lin = Principal(tenant="shop", user="lin")

lookup_order = tool(
    name="lookup_order",
    description="Look up an order belonging to the caller's tenant.",
    input_schema={
        "type": "object",
        "properties": {"order_id": {"type": "string", "minLength": 1}},
        "required": ["order_id"],
        "additionalProperties": False,
    },
    authorize=lambda who, data: who.tenant == "shop",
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
result = agent.run("Check order A41", lin)
# result = await agent.arun("Check order A41", lin)
print(result.text, result.receipts, result.model_calls, result.usage)
```

- `Principal(tenant, user)` and `identity()` reject blank identities with `AppError("DENIED")`.
- `tool(...)` compiles a bounded JSON Schema subset (max depth 4, max 32 keys/object, max 64 total keys, closed objects), supports both sync and `async` `authorize` / `execute`, runs TOCTOU `check_access` before and after execution, caps output at 64 KB, and never leaks internal exception details.
- `OpenAIModel` enforces HTTPS and a server-side API key outside loopback (`127.0.0.1`, `::1`, `localhost`).
- `ScriptedModel` enables deterministic offline CI and unit testing.
- Built-in adapters validate explicit completion reasons. For older gateways that omit this field, the existing text or tool-call behavior is preserved. Truncated, refused, filtered, null or unrecognized completions raise `AppError("INVALID_OUTPUT")` before the Agent accepts text or invokes tools from that turn. Existing custom models can keep their default completion behavior.

**Direct model receipts (current source).** Pass `strict_receipts=True` to `DeepSeekModel` or `OpenAIModel` to check each response before accepting text or invoking tools in `run` and `arun`. Missing `usage` raises `AppError("MISSING_RECEIPT")`. A missing or unexpected `model`, invalid counts, inconsistent totals or output above the request limit raise `AppError("INVALID_OUTPUT")`. The expected ID defaults to the requested model. For a versioned alias, pass the complete allowlist with `response_models=("approved-model-v2",)`. An explicit list always enforces ID checks.

By default, older endpoints may omit the model ID or usage. If any turn lacks usable counts, `result.usage` is `None`. If only a cache read count is missing, `cacheReadTokens` is `None`. Messages input includes cache reads and writes. Chat Completions already includes cache hits in prompt tokens, including DeepSeek hits.

### Optional local DSH loopback bridge (`DSHBridgeServer`)

When integrating a local DSH plugin subprocess, `DSHBridgeServer` binds an ephemeral `127.0.0.1:0` server with per-run UUID bearer tokens for `/invoke` (dispatching straight into Python `tool.invoke`) and a model proxy so real model API keys never leave Python:

```python
from dsh_app_sdk import DSHBridgeServer

with DSHBridgeServer([lookup_order], model, lin, max_model_calls=8) as bridge:
    child_env = bridge.child_env()      # APP_BRIDGE, APP_TOKEN, APP_MODEL_TOKEN (no real API key)
    patch = bridge.patch_config()       # Disables shell/fs tools and mounts business-tools
```

### In-process knowledge & cited Q&A

```python
from dsh_app_sdk import ask_knowledge, markdown_knowledge  # async: aask_knowledge

kb = markdown_knowledge()
kb.upsert(
    {
        "tenant": "shop",
        "id": "returns-policy",
        "revision": "rev-1",
        "readers": ["lin"],
        "markdown": "# Return Policy\n\nItems may be returned within 30 days. 退货期限为30天。",
    }
)

answer = ask_knowledge(
    agent=qa_agent,
    knowledge=kb,
    query="退货期限",
    question="How long do I have to return an item?",
    principal=lin,
    validate_answer=lambda cand: "30 days" in cand.answer,
)
print(answer["answer"], answer["citations"])
```

- `markdown_knowledge()` enforces tenant + reader ACLs, optimistic `expected_revision` checks (`DocumentRevisionConflict` / `REVISION_CONFLICT`), and Han bigram + Unicode word tokenization matching TypeScript `keywords()`.
- `ask_knowledge` / `aask_knowledge` validates strict JSON citations and performs TOCTOU `reload()` / `assert_sources()` rechecks both after model generation and after `validate_answer`.

### In-process durable approvals & receipt reconciliation

```python
from dsh_app_sdk import MemoryCheckpointStore, Review, durable_workflow

store = MemoryCheckpointStore(tenant="shop")
flow = (
    durable_workflow("order-refund", "1", store, authorize=lambda a: a["owner"].tenant == "shop")
    .step("prepare", lambda data, ctx: {"order_id": data["order_id"], "amount": data["amount"]})
    .approval("manager", lambda state, review: review["reviewer"].user == "manager-bob")
    .step("refund", issue_refund, reconcile_on_error=True, read_receipt=read_refund_receipt)
)

p1 = flow.start("run-41", {"order_id": "A41", "amount": 99}, lin)
p2 = flow.review("run-41", lin, Review(step="manager", reviewer=bob, decision="approve"))
p3 = flow.reconcile("run-41", lin, {"step": "refund", "attempt": 1})
output = flow.result("run-41", lin)
```

Every `durable_workflow` method also has an `asyncio` counterpart (`astart`, `areview`, `aresume`, `aretry`, `areconcile`, `astatus`, `aresult`), computes a SHA-256 `plan` digest and deterministic `idempotency_key`, persists state via thread-safe CAS, and rechecks historical approvals on every load/resume.

---

## Mode 2: HTTP Gateway Client & Local Workflows

### Composed applications

Connect to a host that exposes `POST /v1/app`. Pass the base URL without `/v1` and a raw session token. The original six gateway operations remain available on their own routes.

Both `Client.run_app(question)` and `await AsyncDshClient.run_app(question)` use JSON. Pass `on_event=handler` to request SSE. The async client awaits async handlers in order. Handle `ClientError` even after HTTP 200. Check `result["status"]` before reading `text` for a completed run or `runId` for pending approval.

Start `node examples/app-server.mjs` from the built repository root. In another terminal at the root, run [the example](examples/composed.py) with `PYTHONPATH=clients/python python3 clients/python/examples/composed.py`. Add `--async` for asyncio or `--json` to skip streaming. See [client compatibility](../../docs/client-compatibility.md).

For background tasks, use the Python client and gateway from the same `main` commit with `POST /v1/tasks` mounted. Save the `taskId` before `start_task` and use `task_status` with the original ID after a disconnect. `AsyncDshClient` uses the same methods with `await`. The clients never resend the submission automatically. TypeScript provides `watch` for polling. See the [task client guide](../../docs/task-client.en.md).

### Conversations, forms, and business cards

Use a gateway with `POST /v1/conversations` enabled. Both clients expose the same methods and accept optional `request_id=`. Use `await` with `AsyncDshClient`. `list_conversations()` returns recent thread IDs in `threads`. Full-thread read, send, answer, cancel and review return a `ConversationSnapshot` with `thread` and `turns`. Each call sends one request.

```python
from uuid import uuid4
from dsh_app_sdk import Client, validate_conversation_answers

client = Client(base_url, applicant_session, cards=True)
thread, turn_id = "returns-A41", str(uuid4())
# Persist both IDs before the first send.
client.send_conversation(thread, "Apply for a refund", turn_id=turn_id)
```

After a disconnect or an uncertain write, use `read_conversation_turn(thread, turn_id)` under the applicant's session. It returns one matching turn or `None` if the turn was absent from that snapshot. Delivery may still be uncertain. Never automatically resubmit the write. Use `read_conversation(thread)` for the full authorized thread.

A scoped read rejects extra turns or a mismatched ID. Successful send, answer and cancel responses must include the requested turn, and send must echo the original input. A mismatch raises `ClientError` with code `INVALID_RESPONSE`. The [CLI](examples/conversations.py) command `turn THREAD TURN` prints a single turn or JSON `null`. It requires a gateway supporting scoped reads and never falls back to reading the whole thread.

```python
turn = client.read_conversation_turn(thread, turn_id)

def submit_form(turn_id, question, user_answers):
    answers = validate_conversation_answers(question, user_answers)
    return client.answer_conversation(thread, turn_id, answers, question_id=question["id"])
```

For a turn with status `waiting_input`, pass its `question` and the values the user entered to `submit_form`. Use a list for multiselect, `"true"` for a confirmed checkbox, and an attachment reference for a file. The gateway validates the current question and authorizes the submission. `cancel_conversation(thread, turn_id)` requests cancellation.

A separate authorized reviewer can call `review_conversation(thread, turn_id, "approve", owner=applicant_id)` after confirming the decision. The gateway denies self-review and returns an empty `turns` list to the reviewer. The applicant can refresh the original thread with their own session.

`cards=True` requests gateway-approved cards on conversations and `run_app`. Conversation turns, completed JSON results, and the SSE `run.finish` result can include `cards`. Each `run_app` card must match a tool receipt. The default is `cards=False`.

### Office inbox

The `main` source supports `POST /v1/inbox` on a gateway with the office inbox enabled. Use the order's `runId`, for example from a `pending_approval` result of `run_app`. `Client` calls these methods directly. `AsyncDshClient` uses the same signatures with `await`. Each method accepts an optional keyword `request_id` for request correlation.

| Method | Session and use |
| --- | --- |
| `list_inbox(*, view=None, cursor=None, limit=None)` | List eligible pending orders, the requester's own orders (`"mine"`), or orders previously reviewed by this user (`"handled"`). Returns an `InboxPage`. The gateway defaults to `"pending"` and `20` when `view` and `limit` are omitted. |
| `get_inbox(run_id)` | Read the original order using a session authorized to view it. |
| `review_inbox(run_id, decision, *, comment=None, expected_revision=None)` | An eligible approver can explicitly choose `"approve"` or `"reject"`. The last reviewer can request `"reconcile"` when execution awaits a receipt. |
| `assign_inbox(run_id, assignee, *, expected_revision=None)` | An eligible approver transfers a pending order to another eligible approver. |
| `withdraw_inbox(run_id, *, expected_revision=None)` | The requester withdraws their own pending order. |

The four order methods return an `InboxItem`. Pass a returned `cursor` to the next list call with the same view, even when `items` is empty. A page without a cursor ends the scan.

Pass the displayed item's optional `revision` as `expected_revision` to bind a review, assignment, or withdrawal to that version. The SDK omits `expectedRevision` when the argument is `None`, including for items from older gateways that omit `revision`.

```python
order = client.get_inbox(run_id)
# After the approver confirms their decision on this displayed order and stage:
client.review_inbox(order["runId"], decision, expected_revision=order.get("revision"))
```

If the gateway returns `409 REVISION_CONFLICT`, read the original order again and ask the authorized user to confirm the action against the refreshed order before submitting it.

If a write response is lost, limit recovery to reading the original order and its history with `get_inbox(run_id)`. Reconciliation looks up the receipt for the recorded execution attempt. Resending would issue another write request. The SDK sends each call once and leaves review decisions to the authorized approver.

### Original gateway operations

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
| `run_app(question, on_event=handler)` | `AppOutcome` with status `completed` or `pending_approval`. Omit `on_event` for JSON. |
| `run(input)` | `RunResult` with `text`, `receipts`, `executedTools`, `modelCalls` and `usage` |
| `chat(thread, input)` | `RunResult` for the specified conversation |
| `team(input)` | `RunResult` from the configured team |
| `search(query, limit=5)` | `list[Passage]` containing `id`, `revision` and `text`. Limit is 1 to 50. |
| `ask(query, question)` | `Answer` containing `answer` and `citations` with source IDs and revisions |
| `ask_question(question, *, query=None)` | `Answer`, using the question as the query by default |
| `sync(changes, dry_run=False, report_partial=False)` | `SyncReport` with counts and one result per document |
| `healthz()` / `readyz()` | `bool` (`True` on 200 `ok`/`ready`, `False` on 503 `unhealthy`/`not_ready`) |
| `metrics(token=None)` | Prometheus exposition `str` from `GET /metrics` (optional Bearer token) |

Each of the six original POST methods accepts `on_status` / `on_event` for SSE progress (`"processing"` or `"heartbeat"`) and `request_id` for `X-Request-Id` correlation. Both clients refuse redirects, limit plain HTTP and demo tokens to loopback, and never retry requests.

### Minimal knowledge Q&A

Set `DSH_APP_URL` and `DSH_APP_SESSION` for a running gateway with access to your returns policy. From a `v0.7.0` checkout, install the source as shown above for the in-process example, then run the [Q&A example](examples/ask.py).

```sh
python3 clients/python/examples/ask.py
```

In an async service, use the same method inside an async context manager.

```python
async with AsyncDshClient(url, session) as client:
    answer = await client.ask_question("How long do I have to return an order?")
```

Pass `query=` for a distinct search query. Both wrappers forward the existing SSE callbacks and request ID to `ask`. Use `ask(query, question)` with v0.1.0.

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

[DSH App SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/v0.7.0/README.zh-CN.md) 是基于 DeepSeek Harness 的开源企业级 AI Agent 应用开发框架。Python SDK 面向 **Python 3.10+**，保持**零外部运行时依赖**（纯标准库），同时支持**进程内模式（In-Process Mode）**与**HTTP 网关模式（HTTP Gateway Mode）**：

在虚拟环境中从仓库 `v0.7.0` 标签安装 Python 客户端。本版未发布到 PyPI。

```sh
python3 -m pip install 'dsh-app-sdk @ git+https://github.com/yuhangwu97/dsh-app-sdk.git@v0.7.0#subdirectory=clients/python'
```

体验未发布的 v0.11.0 候选时，在虚拟环境中从本地候选源码根目录执行 `python3 -m pip install ./clients/python`，并使用同一提交构建的网关。

### 模式一：纯 Python 进程内 Agent SDK

进程内工具、Agent、本地知识库、持久化工作流和可选 DSH 桥接适用于 `v0.7.0` 源码。离线脚本模型无需外部服务，直连模型需配置模型端点，桥接需本地 DSH 子进程。

也可在 `v0.7.0` 源码根目录安装本地包并运行离线示例，无需启动网关。

```sh
python3 -m pip install ./clients/python
python3 clients/python/examples/inprocess.py
```

- **身份与受权业务工具（`runtime.py`）**：`Principal(tenant, user)` 与 `identity()` 拒绝空身份（`AppError("DENIED")`）；`tool(...)` 支持同步与异步 `authorize` / `execute`，严格校验有界 JSON Schema（最大深度 4、单对象最多 32 键、总计最多 64 键、禁止开放对象），执行前后双向 TOCTOU `check_access` 复核，输出上限 64 KB，零异常细节泄露。
- **进程内模型与 Agent 运行时（`agent.py`）**：内置 `DeepSeekModel`、`OpenAIModel`（非回环地址强制 HTTPS 与服务端密钥）与 `ScriptedModel`（离线确定性测试）。`create_agent(...)` 提供同步 `agent.run(...)` 与异步 `await agent.arun(...)`，在纯 Python 进程内执行工具调用循环、白名单校验、`required_tools` 回执校验、`max_model_calls` 上限与超时/取消控制。
- **模型完成原因**。旧网关完全省略完成原因字段时沿用原有逻辑。内置模型遇到截断、过滤、拒答、显式空值或未知的完成原因时抛出 `AppError("INVALID_OUTPUT")`，本轮文本与工具调用均被丢弃。既有自定义模型可沿用原先的默认行为。
- **直连模型回执（当前源码）**。在 `DeepSeekModel` 或 `OpenAIModel` 传入 `strict_receipts=True`，`run` 与 `arun` 每轮采纳文本或执行工具前核验回执。缺少 `usage` 抛出 `AppError("MISSING_RECEIPT")`。模型 ID 缺失或不符、计数无效、总量矛盾或输出超限抛出 `AppError("INVALID_OUTPUT")`。默认按请求模型名精确匹配。若供应商返回版本别名，可用 `response_models=("approved-model-v2",)` 指定完整允许列表，设置后始终核验 ID。
- **用量汇总**。默认兼容省略模型 ID 或用量的旧端点。任一轮缺少有效用量时，`result.usage` 为 `None`。仅缺缓存读取数时，`cacheReadTokens` 为 `None`。Messages 输入计入缓存读取和创建，Chat Completions 的输入已含缓存命中，DeepSeek 命中数不重复累加。
- **可选本地 DSH 回环桥接（`DSHBridgeServer`）**：绑定临时 `127.0.0.1:0` 端口与单次运行 UUID Bearer 令牌，暴露 `/invoke`（直接派发至 Python 进程内 `tool.invoke`）及模型代理（真实 API Key 永不离开 Python 进程），与 TypeScript 保持一致的宿主-子进程隔离契约。
- **进程内知识库与带引用问答（`knowledge.py`）**：`text_knowledge` 与 `markdown_knowledge`（租户 + 读者 ACL、乐观 `expected_revision` 冲突检测、与 TypeScript `keywords()` 一致的汉字二元切词 + 词元分词）；`ask_knowledge` / `aask_knowledge` 强制 JSON 引用校验并在生成与自定义校验器后执行 TOCTOU `reload()` / `assert_sources()` 复核。
- **进程内持久化审批与回执对账（`durable.py`）**：线程安全 `MemoryCheckpointStore`（CAS）与 `durable_workflow`（`.step`、`.approval`、`.start`、`.review`、`.resume`、`.retry`、`.reconcile`、`.status`、`.result` 及完整 `a*` 异步方法），内置 SHA-256 `plan` 摘要、确定性 `idempotency_key`、错误留存 `reconcile_on_error` + `read_receipt` 对账，以及恢复时的历史审批复核。

### 模式二：HTTP 网关客户端与本地并行工作流

[组合应用示例](examples/composed.py)连接单独挂载的 `POST /v1/app`。同步使用 `client.run_app(question)`，异步使用 `await client.run_app(question)`。默认请求 JSON，传入 `on_event=handler` 时接收 SSE。收到 `pending_approval` 后将 `runId` 交给宿主审批流程。详见[跨语言调用说明](../../docs/client-compatibility.md#中文说明)。

长任务使用 `main` 同一提交的 Python 客户端和网关，并挂载 `POST /v1/tasks`。调用 `start_task` 前保存 `taskId`，断线后用原 ID 调用 `task_status`，异步调用加 `await`。客户端不会自动重发。持续观察使用 TypeScript 的 `watch`。见[长任务指南](../../docs/task-client.md)。

在仓库根目录启动 Node.js 网关（`npm ci --ignore-scripts --no-audit --no-fund && npm run serve`）后，可运行 `python3 clients/python/examples/support.py` 或 `DSH_APP_SESSION=demo-editor python3 clients/python/examples/workflow.py`：

- **同步与异步网关客户端**。`v0.7.0` 保留 `run`、`chat`、`team`、`search`、`ask`、`sync`、`healthz`、`readyz`、`metrics`，支持 SSE 回调、`X-Request-Id` 关联、`SyncConflictError` 部分回执，拒绝重定向且非回环禁止明文 HTTP。同步 `Client` 与异步 `AsyncDshClient` 都支持 `ask_question(question, *, query=None)`。设置 `DSH_APP_URL` 和 `DSH_APP_SESSION` 后，可用 `v0.7.0` 源码运行 `python3 clients/python/examples/ask.py`。
- **本地并行工作流**：`Workflow` 与 `AsyncWorkflow` 支持不可变链式 `.step(...)`、`.branch(...)`、`.parallel(tasks, concurrency=4)`，遇错级联取消并发出保留 `__cause__` 的 `StepError`。
