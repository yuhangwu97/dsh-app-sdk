# Examples

Runnable examples for DSH App SDK, grouped by what they demonstrate. Every example uses synthetic data unless it is marked as live.

## Before you run

- Use **Node.js 22+** for core/host-only use; most examples run the DSH-backed runtime (`scripted` models, DSH plugins), which requires **Node.js `^24.22.3 || >=26.13.1`** (recommended). Run commands from the repository root after building:
  ```sh
  npm ci --ignore-scripts
  npm run build
  ```
- Examples import the built package (`@yuhangwu97/dsh-app-sdk`, its subpaths and `/testing`), so run `npm run build:core` again after core source changes. `npm run build` also builds the Studio package (`npm run build:studio`) and the employee workbench (`build:web`), which the enterprise templates and Studio commands need.
- Studio (console and enterprise verification) lives in the separate `@yuhangwu97/dsh-app-studio` package since `0.12.0`; commands `dsh-app console`, `verify --enterprise|--production`, `diagnose knowledge*` and `init enterprise` require it. See [Studio package](../docs/studio-package.md).
- Plugin-author and CI tooling lives in the separate `@yuhangwu97/dsh-app-plugin-kit` package (`dsh-plugin` CLI, `0.12.0`; built by `npm run build` through `build:plugin-kit`). `dsh-plugin test`/`report` run the DSH-backed runtime (Node.js `^24.22.3 || >=26.13.1` and the installed DSH optional dependencies, pinned at `0.3.0-rc.4`) and execute third-party plugin code; `badge` and `matrix` only read report JSON and work on Node.js 22+. See [Plugin kit](../docs/plugin-kit.md).
- Most examples are **offline**: they use scripted models, in-memory stores and synthetic users. No API key or network is needed.
- Examples that load `examples/plugins.json` (calculator and clock) execute pinned third-party plugin code from `devDependencies`. Examples that install community code require `--trust` after you review the source; third-party plugins run with your OS user's permissions.
- `examples/light-client.mjs` imports `@yuhangwu97/dsh-app-client`, which is a separate package, not a dependency of this repository.
- `openapi-wizard` and `refund/generated` contain outputs that are produced by CLI commands; see the notes in each row.

## Quickstart

| Example | What it shows | Run | Key / network |
| --- | --- | --- | --- |
| [`composed.mjs`](composed.mjs) | Composed order assistant: policy knowledge, order tool, citations and receipts. `--structured` returns a Zod-typed answer; `--browser` exercises HTTP/SSE events. | `node examples/composed.mjs` | No |
| [`support.mjs`](support.mjs) | `createAgent` with a lookup tool, knowledge retrieval, a workflow and the pinned calculator and clock plugins. | `node examples/support.mjs` | No |
| [`stream.mjs`](stream.mjs) | Streaming text from a composed app; offline by default. | `node examples/stream.mjs` | No; live with `USE_DEEPSEEK=1` and `DEEPSEEK_API_KEY` |
| [`workflow.mjs`](workflow.mjs) | Named `workflow()` steps (validate → parallel reads → branch) with a read-only delivery estimate. | `node examples/workflow.mjs` | No |
| [`debug.mjs`](debug.mjs) | App module passed to the local debugger (`dsh-app dev ./examples/debug.mjs`); the entry module is watched and hot-reloaded in place. | `npx --no-install dsh-app dev ./examples/debug.mjs` after building | No |

## DSH plugins & extensions

| Example | What it shows | Run | Key / network |
| --- | --- | --- | --- |
| [`app-extensions.mjs`](app-extensions.mjs) | `loadExtensions` loads a Skill, an approved plugin manifest and an MCP tool into `createApp`. | `node examples/app-extensions.mjs --trust` | No; requires reviewing and trusting the local plugin |
| [`approved-plugins.mjs`](approved-plugins.mjs) | `loadApprovedPlugins` allow-list and `callPluginTool` against `./plugins.json`. | copy into a trusted project with `dsh-calc-tool@0.1.0` installed and a reviewed `plugins.json`, then `node approved-plugins.mjs --trust` | No; runs third-party plugin code |
| [`community.mjs`](community.mjs) | Installs and calls four pinned community plugins from npm and GitHub, then restores the manifest. | `node examples/community.mjs --trust` | **Yes** — npm/GitHub network; runs third-party code |
| [`plugins.mjs`](plugins.mjs) | Loads `plugins.json` (calculator and clock) for other examples; not a standalone demo. | imported by `support.mjs`, `policy-review.mjs`, `live.mjs` | No |
| [`plugin-kit/`](plugin-kit/README.md) | Two community manifests ([`calculator.json`](plugin-kit/calculator.json), [`clock.json`](plugin-kit/clock.json)) with generated `reports/*.json`, `badges/*.svg` and `matrix.html` from `dsh-plugin test/report/badge/matrix` against the pinned DSH `0.3.0-rc.4`; verifies the pinned calculator and clock plugins. | `npx --no-install dsh-plugin test examples/plugin-kit/calculator.json` · `npx --no-install dsh-plugin matrix --dir examples/plugin-kit/reports` | No *(local DSH; runs pinned third-party plugin code)* |
| [`skills/returns/SKILL.md`](skills/returns/SKILL.md) | Example Agent Skill used by `app-extensions.mjs` and `integrations.mjs`. | loaded by examples | No |
| `plugins.json`, `installed-plugins.json`, `community-plugins.json`, `dsh-plugins.json`, `plugin-batch.json` | Plugin manifests and batch inputs for the examples and CLI; the official `dsh-plugins.json` entries (`dsh-tool-todo`, `dsh-time-context`) are pinned at `0.3.0-rc.4`. | — | — |

## Approvals & durable

| Example | What it shows | Run | Key / network |
| --- | --- | --- | --- |
| [`tool-approval.mjs`](tool-approval.mjs) | Conditional refund approval: `auto` executes below the threshold directly; larger refunds need an independent reviewer; `lost-reply` reconciles the receipt (`summary`/`reconcile` aliases). | `node examples/tool-approval.mjs auto\|approve\|reject\|lost-reply` | No |
| [`openapi-approval.mjs`](openapi-approval.mjs) | Generated OpenAPI refund POST that waits for approval; `lost-reply` reconciles the original receipt. | `node examples/openapi-approval.mjs [approve\|reject\|lost-reply]` | No *(loopback HTTP stand-in)* |
| [`checkpoint.mjs`](checkpoint.mjs) | `approvalCheckpoint` pause, resume and status with owner and reviewer principals. | `node examples/checkpoint.mjs` | No |
| [`durable.mjs`](durable.mjs) | `workflow({ durable })` with an approval gate, CAS claims, explicit retry and receipt reconciliation using the memory store. | `node examples/durable.mjs` | No |
| [`policy-review.mjs`](policy-review.mjs) | Approval-gated publish of a knowledge revision after review. | `node examples/policy-review.mjs` | No |
| [`audit.mjs`](audit.mjs) | Audit journal covering a read and an approval, with integrity checks. | `node examples/audit.mjs` | No |
| [`dag.mjs`](dag.mjs) | DAG with retry limited to an idempotent read and per-node trace. | `node examples/dag.mjs` | No |
| [`business/office.mjs`](business/office.mjs) | Office preset covering HR, finance, inventory, procurement, sales and support with review and receipts. | `node examples/business/office.mjs approve\|reject\|lost-reply` | No |
| [`business/fulfillment.mjs`](business/fulfillment.mjs) | After-sales desk where each write has its own review and service receipt. | `node examples/business/fulfillment.mjs` | No |
| [`business/identity.mjs`](business/identity.mjs) | Directory-backed employee identity, roles and resource access. | `node examples/business/identity.mjs` | No |
| [`business/http.mjs`](business/http.mjs) | `businessHttp`/`businessTools` against a loopback HR service with a scripted model. | `node examples/business/http.mjs` | No *(loopback)* |

## Knowledge, memory & RAG

| Example | What it shows | Run | Key / network |
| --- | --- | --- | --- |
| [`knowledge.mjs`](knowledge.mjs) | Markdown knowledge upsert, retrieval and `askKnowledge` with citations. | `node examples/knowledge.mjs` | No |
| [`course.mjs`](course.mjs) | `textKnowledge` + `askKnowledge`; `--live` uses DeepSeek. | `node examples/course.mjs` | No; live with `--live` and `DEEPSEEK_API_KEY` |
| [`retrieval.mjs`](retrieval.mjs) | Retrieval evaluation and `rerankKnowledge` over a small text index. | `node examples/retrieval.mjs` | No |
| [`documents.mjs`](documents.mjs) | `importDocument` into a Markdown index. With no arguments it builds a small Word file in memory; pass a local document path and query to import it. | `node examples/documents.mjs [path] [query]` | No *(non-sample formats use the optional parser packages)* |
| [`sync.mjs`](sync.mjs) | Incremental `syncKnowledge` preview, apply and delete with revisions. | `node examples/sync.mjs` | No |
| [`sync-batch.mjs`](sync-batch.mjs) | Staged `createSyncBatches` with resume and report status. | `node examples/sync-batch.mjs` | No |
| [`memory.mjs`](memory.mjs) | `createMemory` preferences, thread history and `memoryPrompt`. | `node examples/memory.mjs` | No |
| [`expense-policy.mjs`](expense-policy.mjs) | `askKnowledge` with a host `validateAnswer` policy for a synthetic expense claim. | `node examples/expense-policy.mjs` | No |
| [`presets/orders.mjs`](presets/orders.mjs) | `createApp({ preset: 'knowledge' })` with a local Markdown knowledge directory. | `node examples/presets/orders.mjs` | No |
| [`integrations.mjs`](integrations.mjs) | Library module wiring Dify knowledge, an MCP tool and a Skill into `createTenantGateway`; not standalone. | imported by host code | No; the host supplies Dify/MCP clients |

## Production & gateway

| Example | What it shows | Run | Key / network |
| --- | --- | --- | --- |
| [`server.mjs`](server.mjs) | Loopback HTTP gateway with tenant gateway, memory, team and optional plugins. | `node examples/server.mjs [--plugins]` | No *(loopback)*; `--plugins` runs pinned plugin code |
| [`app-server.mjs`](app-server.mjs) | Minimal composed-app HTTP server on `127.0.0.1:4319` for client examples. | `node examples/app-server.mjs` | No *(loopback)* |
| [`light-client.mjs`](light-client.mjs) | Browser client `run`/`stream` against `app-server.mjs`. | `node examples/light-client.mjs [--json]` | No *(loopback)*; requires `@yuhangwu97/dsh-app-client` and `app-server.mjs` |
| [`tenant.mjs`](tenant.mjs) | `createTenantGateway` session isolation across two tenants. | `node examples/tenant.mjs` | No |
| [`usage-monitor.mjs`](usage-monitor.mjs) | Token/cost estimation, thresholds and alerts from gateway traces. | `node examples/usage-monitor.mjs` | No |
| [`organization.mjs`](organization.mjs) | Organization policy and directory lookup with role-based visibility. | `node examples/organization.mjs` | No |
| [`connectors.mjs`](connectors.mjs) | `readConnector` with a local enterprise-service stand-in and revoked-reader check. | `node examples/connectors.mjs` | No |
| [`openapi-tools.mjs`](openapi-tools.mjs) | `openapi()` generates filtered read-only tools from an OpenAPI spec and invokes them through a loopback server. | `node examples/openapi-tools.mjs` | No |
| [`app-production.mjs`](app-production.mjs) | Context budget, `createAppTasks`, evaluations and version comparison with scripted models. | `node examples/app-production.mjs` | No |
| [`app-worker.mjs`](app-worker.mjs) | Background task worker with lease, observe and lost-reply modes. | `node examples/app-worker.mjs` | No; `--postgres` needs PostgreSQL (`PGHOST`, `PGUSER`, `PGDATABASE`) |
| [`app-load.mjs`](app-load.mjs) | Bounded traffic sampler against a loopback or authorized remote app. | `node examples/app-load.mjs [--seconds 30]` | No *(loopback)*; `--remote` needs an authorized HTTPS deployment and allow flags |
| [`app-live.mjs`](app-live.mjs) | One real provider turn with synthetic data. | `node examples/app-live.mjs --official\|--compatible --allow-paid` | **Yes** — API key or compatible endpoint and network; may incur charges |
| [`live.mjs`](live.mjs) | Live evaluation suite for agents, knowledge and tools. | `node examples/live.mjs [--official]` | **Yes** — `DEEPSEEK_API_KEY` or `DSH_APP_BASE_URL` + `DSH_APP_MODEL`; may incur charges |
| [`pilots.mjs`](pilots.mjs) | Runs the `enterprisePilots` rule examples and reports pass/fail. | `node examples/pilots.mjs [id]` | No |
| [`openapi-wizard/`](openapi-wizard/demo.mjs) | Generated OpenAPI integration demo: invokes the generated `listOrders` tool against a loopback server; `--ui` prints a React/Vue preview. | generate first: `node dist/cli.js add openapi examples/openapi-wizard/orders.json --select listOrders:id,status --output orders-local`, then `node examples/openapi-wizard/demo.mjs` (for `--ui`, generate with `--ui --output orders-ui` first) | No *(loopback)* |
| [`artifact-archive/`](artifact-archive/server.mjs) | Multi-host archive dispatch with model, registry, PostgreSQL and OCI route files. | see the environment variables at the top of `server.mjs` | **Yes** — PostgreSQL and/or OCI registry configuration |

## Templates

| Example | What it shows | Run | Key / network |
| --- | --- | --- | --- |
| [`templates/`](templates/README.md) | App templates installed by `dsh-app init`: HR, finance, inventory, procurement, sales, service, replenishment, office, enterprise, web, returns, general, knowledge, support and approval. `init enterprise` requires `@yuhangwu97/dsh-app-studio` from `0.12.0`. | `npx --package=@yuhangwu97/dsh-app-sdk@0.12.0 dsh-app init replenishment ./restock-agent` | No by default; see [templates/README.md](templates/README.md) for per-template commands |
| [`templates/enterprise.mjs`](templates/enterprise.mjs) | Enterprise workbench with knowledge API and local session token. | generated by `dsh-app init enterprise` (requires `@yuhangwu97/dsh-app-studio` on `0.12.0+`) | No; requires `DSH_SESSION_TOKEN` |
| [`templates/extensions.mjs`](templates/extensions.mjs) | `npmExtension` adapter template for host-reviewed extension releases (see [Extensions](../docs/extensions.md)); not imported directly. | adapt in an enterprise project | No *(local artifact cache)* |
| [`templates/configure/`](templates/configure/server.mjs) | Local configuration server for generated projects; credentials stay on the deployment host. | `npm run configure` in a generated project | No *(loopback)* |
| `templates/config-examples/` | Sample connector, knowledge and ticket configuration files used by templates. | — | — |

## UI

| Example | What it shows | Run | Key / network |
| --- | --- | --- | --- |
| [`chat-ui/`](chat-ui/server.mjs) | React and Vue `DshChat` demo with streaming, citations, business cards and approval prompts. | `node examples/chat-ui/server.mjs`, then open `http://127.0.0.1:4318/react` or `/vue` | No *(loopback)*; uses installed React/Vue/esbuild |
| [`refund/`](refund/server.mjs) | Refund flow with generated React UI, approval inbox, reload recovery and lost-reply receipt reconciliation. | `node examples/refund/server.mjs [--lost-reply]`, then open `http://127.0.0.1:4321/` | No *(loopback)* |
| [`task-ui/`](task-ui/server.mjs) | Background task recovery UI with `useDshTask` and reload-safe pages. | `node examples/task-ui/server.mjs`, then open `http://127.0.0.1:4320/` | No *(loopback)* |
| [`openapi-wizard/preview.mjs`](openapi-wizard/preview.mjs) | Module that renders static React and Vue markup for generated OpenAPI views; imported by `demo.mjs --ui`. | run via `node examples/openapi-wizard/demo.mjs --ui` after generating `orders-ui` | No |
| [`refund/generated/`](refund/generated/ui.mjs) | Generated tools and UI consumed by the refund example. | generated output; not standalone | — |

## Related guides

- [README](../README.md) · [Agent guide](../docs/agent-guide.md) · [llms.txt](../llms.txt)
- [Node.js API](../docs/node-api.md) · [Composed apps](../docs/composed-app.en.md) · [Tool approval](../docs/tool-approval.en.md) · [Knowledge API](../docs/knowledge-api.md) · [DSH plugins](../docs/dsh.md) · [Community plugins](../docs/community.md) · [Plugin kit](../docs/plugin-kit.md) · [Plugin compatibility](../docs/plugin-compatibility.md)
- [Template guide](templates/README.md) · [Refund walkthrough](../docs/refund.en.md) · [Chat UI](../docs/chat-ui.en.md)
