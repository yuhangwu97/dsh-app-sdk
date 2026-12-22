<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK"></a>
</p>

<p align="center"><strong>TypeScript SDK for enterprise AI agents on DeepSeek Harness: host-authorized tools, human approvals with receipt recovery, verified knowledge and DSH plugins.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.11.0"><img src="https://img.shields.io/badge/npm-v0.11.0-0ea5e9?style=flat-square" alt="npm v0.11.0"></a>
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748b?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.zh-CN.md">中文</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/">Website</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/node-api.md">Docs</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/llms.txt">llms.txt</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/README.md">Examples</a> ·
  <a href="https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CHANGELOG.md">Changelog</a>
</p>

## Create an agent in five lines

`createAgent` is the Layer 1 API: host-owned instructions and tools, one model, no gateway. The SDK core supports **Node.js 22+**; the DSH-backed runtime used by `createAgent` with `scripted`/DeepSeek models and DSH plugins requires **Node.js 24.9+** (recommended). The example needs `DEEPSEEK_API_KEY` on the server.

```js
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
const lookup = tool({ name: 'lookup_order', description: 'Get order status', input: z.object({ id: z.string() }), output: z.object({ status: z.string() }), authorize: (who, { id }) => who.tenant === 'local' && id === 'A41', execute: async () => ({ status: 'shipped' }) })
const agent = createAgent({ instructions: 'Answer using order data only.', tools: [lookup], requiredTools: ['lookup_order'], model: 'deepseek' })
const result = await agent.run('Has order A41 shipped?')
console.log(result.text, result.receipts) // shipped [ 'lookup_order' ]
```

`run()` uses the local principal `{ tenant: 'local', user: 'local' }`. In a service, pass the verified session as the second argument (`agent.run(input, who)`) and check it in `authorize`. `instructions`, the `'deepseek'` model shorthand, optional `who`, `agent.stream()` and `agent.generate(input, { output })` are in this branch (`feat/v1.0-foundation`: version `0.12.0` release candidate, not yet on npm). Published `0.11.0` uses object models and a required `who`: see the [Node.js guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/node-api.md) or the [agent guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/agent-guide.md).

## Packages

- **`@yuhangwu97/dsh-app-sdk`** (this package): the core runtime — agents, tools, apps, knowledge, approvals, gateway APIs, plugins, pilots and the `dsh-app` CLI. `0.11.0` is published on npm; `0.12.0` is the release candidate on this branch. The npm tarball ships `dist`, `examples/templates`, `examples/plugins.json`, `examples/community-plugins.json`, `examples/dsh-plugins.json`, `examples/course.mjs`, `README.md`, `LICENSE` and `llms.txt`; docs, apps and other examples live in the [GitHub repository](https://github.com/yuhangwu97/dsh-app-sdk) and on the [documentation site](https://yuhangwu97.github.io/dsh-app-sdk/en/).
- **`@yuhangwu97/dsh-app-studio`** (separate package, `0.12.0` release candidate): the admin console, tenant/publishing services, connector design, model gateway/budgets/ledgers, queues/schedules/webhooks, and enterprise/production verifiers. It ships `dist`, `console` and `enterprise-web`, and depends on the exact same core version. `dsh-app console`, `verify --enterprise`, `verify --production`, `diagnose knowledge*` and `init enterprise` load Studio dynamically and print an install hint if it is missing.
- **`@yuhangwu97/dsh-app-plugin-kit`** (separate package, `0.12.0` release candidate): the `dsh-plugin` CLI and programmatic helpers for plugin authors and CI. `dsh-plugin test` verifies a plugin manifest or an installed profile, `report` prints JSON or Markdown, `badge` renders an SVG status badge and `matrix` combines reports into a self-contained HTML compatibility matrix across DSH and SDK versions. It ships `dist`, `README.md` and `LICENSE`, and depends on the exact same core version.
- **`@yuhangwu97/dsh-app-client`** (separate package, standalone browser client): the zero-dependency Fetch/SSE client with React, Vue and Vercel AI SDK adapters, also re-exported as `@yuhangwu97/dsh-app-sdk/client`.

```sh
# 0.12.0 release candidate (not yet on npm); build from this branch until the release is published
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.12.0 @yuhangwu97/dsh-app-studio@0.12.0
npm install --save-dev --save-exact --ignore-scripts @yuhangwu97/dsh-app-plugin-kit@0.12.0
```

Console and enterprise imports now come from `@yuhangwu97/dsh-app-studio` instead of `@yuhangwu97/dsh-app-sdk/tooling`; plugin authors and CI run `npx --no-install dsh-plugin test ./plugins.json --report report.json`, then `dsh-plugin badge` / `dsh-plugin matrix`. See the [Studio package guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio-package.md), [plugin kit guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-kit.md) and [migration guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/migration-0.12-to-1.0.md).

**Node.js requirements:** all packages support **Node.js 22+** for core/host-only use (no DSH runtime). The DSH-backed runtime — `scripted` / DeepSeek / OpenAI models, DSH plugins and `dsh-plugin` verification — requires **Node.js 24.9+**, which is recommended; on Node.js 22 npm skips the optional DSH packages with `EBADENGINE`. `dsh-app doctor` works without optional DSH and reports `nodeMinimum`, `dshNodeMinimum`, `nodeSupportsDsh` and `warnings` (plus `dshInstalled`, `client`, `runtime` and `profile`).

## Add a DSH community plugin

With this branch (`feat/v1.0-foundation`) built (`npm ci --ignore-scripts && npm run build:core`), preview and then install a pinned plugin. Third-party plugin code runs with your OS privileges, so review it before `--trust`.

```sh
node dist/cli.js add plugin dsh-calc-tool@0.1.0 --dry-run   # preview: resolves, writes nothing
node dist/cli.js add plugin dsh-calc-tool@0.1.0 --trust     # after review: installs and probes tools
```

On npm `0.11.0`, use `dsh-app plugins install dsh-calc-tool@0.1.0 --dry-run` / `--trust` ([community plugins](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/community.md)); `dsh-app add plugin` is new in this branch. Load the reviewed manifest with `loadPlugins('./plugins.json')` (from `@yuhangwu97/dsh-app-sdk/runtime`) and pass `plugins` to `createAgent({ model, plugins })` or `createApp`. Skills, plugins, manifests and MCP servers can also live in `dsh.extensions.json`: `dsh-app add skill <path>` and `dsh-app add mcp <url|command>` validate entries into that file, and `createAgent({ extensions: './dsh.extensions.json' })` or `loadExtensions('./dsh.extensions.json')` loads them together. Upgrading 0.12 code? Run `dsh-app migrate [dir] [--write] [--await]` and see the [migration guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/migration-0.12-to-1.0.md).

## Three scenarios

Run these from a source checkout after `npm ci --ignore-scripts && npm run build:core`.

<details>
<summary><strong>1. Tool call + human approval with receipt recovery</strong></summary>

Two people, one write. A `refund` tool with `approval: { required: (input) => input.amountCents > 5000, summary, reviewer }` executes small refunds directly; larger ones pause with `pending_approval` and a second user calls `app.resume(...)`. After a lost reply, reconcile the original receipt instead of resubmitting (`readReceipt` / `approval.reconcile` / `reconcile` alias).

```sh
node examples/tool-approval.mjs auto      # below threshold: direct execution
node examples/tool-approval.mjs approve   # then run again with reject or lost-reply
```

[Tool approval guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/tool-approval.en.md) · [OpenAPI-generated approval tools](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/openapi-tools.en.md) · [Durable workflows](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/durable.md) · [Example](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/tool-approval.mjs)
</details>

<details>
<summary><strong>2. Grounded answers from your own knowledge</strong></summary>

`markdownKnowledge` and `askKnowledge` retrieve passages and re-check every passage shown to the model before releasing an answer with citations. Return typed data with `app.generate(session, input, { output })`, or scale to PostgreSQL `FORCE RLS` and Dify / RAGFlow adapters.

```sh
node examples/composed.mjs --structured   # { eligible: true, daysLeft: 4 } plus citations
```

[Knowledge API](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/knowledge-api.md) · [Composed apps](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/composed-app.en.md) · [PostgreSQL](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/postgres.md) · [RAG and Dify](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/rag.md) · [Citation validation](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/answer-validation.md)
</details>

<details>
<summary><strong>3. Ship it over HTTP with React or Vue</strong></summary>

One awaited `createApp` instance (`const app = await createApp(config)`) serves `app.handler` (`POST /v1/app`, JSON/SSE). The browser client calls it with a business bearer session only; `DshChat` renders streaming text, citations, cards and approval prompts.

```sh
node examples/chat-ui/server.mjs   # then open http://127.0.0.1:4318/react or /vue
```

[Chat UI](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/chat-ui.en.md) · [Browser client](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/light-client.en.md) · [Gateway API](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/gateway-api.md) · [Example](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/chat-ui/server.mjs)
</details>

## Run a full app offline

The published `0.11.0` package includes a two-stage purchase approval demo with synthetic stock and reviewers. No model key or network is needed after install.

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.11.0 dsh-app init replenishment ./restock-agent
cd restock-agent && npm install --ignore-scripts
npm start -- purchase
```

Look for purchase request `PO-001`. Run `npm start -- lost-reply` to see `writeCalls: 1` and `receiptQueries: 1`; the agent checks the original receipt instead of repeating the write. More templates: `dsh-app init office`, `knowledge`, `support` and others ([template guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/templates/README.md)); `dsh-app init enterprise` also requires `@yuhangwu97/dsh-app-studio`.

## Versions

| Target | Status | Notes |
| --- | --- | --- |
| `0.11.0` | Published on npm as `latest`, with provenance | `npm install --save-exact @yuhangwu97/dsh-app-sdk@0.11.0`. `createApp`, `createTenantGateway`, tools, approvals, knowledge, DSH plugins and the browser client are available. Studio (`console`, enterprise verification, `apps/console`) still shipped inside this release; from `0.12.0` it is the separate `@yuhangwu97/dsh-app-studio` package. |
| `feat/v1.0-foundation` (this branch) | **0.12.0 release candidate** (not yet on npm) | Package version `0.12.0`. Adds `createAgent({ instructions })`, `'deepseek'` model shorthand, optional default principal, `agent.stream()` / `agent.generate()`, async unified `createApp` with positional `app.generate(session, input, { output })`, `dsh.extensions.json` plus `dsh-app add skill|mcp|plugin`, `DshError` (18-export root; `AppError` is an alias), the `cassetteModel` / `expectToolCall` testing toolkit with `dsh-app test`, the Studio console/enterprise split into `@yuhangwu97/dsh-app-studio` (0.12.0), slimmer core npm contents (no docs/apps), and the rest of the root on subpaths ([migration guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/migration-0.12-to-1.0.md), `dsh-app migrate` codemod). Build from source. |

Go 1.22+ and Python 3.10+ clients: [Go SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/go/README.md) · [Python SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/python/README.md) · [HTTP API](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/http.md) · [Client compatibility](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/client-compatibility.md).

## Links

- **Start building:** [Node.js guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/node-api.md) · [Composed apps](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/composed-app.en.md) · [Examples index](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/README.md) · [API overview](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/reference.md) · [Host runtime](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/host-runtime.md)
- **Upgrading 0.12 → 1.0:** [Migration guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/migration-0.12-to-1.0.md)
- **Errors and testing:** [Errors and `DshError`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/errors.md) · [Offline testing and `dsh-app test`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/testing.md)
- **For coding agents:** [llms.txt](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/llms.txt) · [Agent guide (`AGENTS.md` snippet)](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/agent-guide.md) · [`dsh-app-sdk` Agent Skill](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/skills/dsh-app-sdk/SKILL.md)
- **Studio package:** [Studio package guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio-package.md) · [Console and canvas](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio.md) · [Enterprise verification](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/verification.md)
- **Plugin authors & CI:** [Plugin kit guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-kit.md) · [Plugin compatibility reports](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-compatibility.md) · [Build a plugin](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-development.md)
- **Architecture and operations:** [Architecture & ADRs](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/architecture.md) · [Production checks](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/production.md) · [Security policy](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/SECURITY.md)
- **Project:** [Full overview (long-form)](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.en.md) · [Changelog](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CHANGELOG.md) · [Contributing](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CONTRIBUTING.md) · [Code of Conduct](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CODE_OF_CONDUCT.md) · [MIT License](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/LICENSE)

[Website](https://yuhangwu97.github.io/dsh-app-sdk/en/) · [中文 README](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.zh-CN.md) · [Deep-dive articles](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/)
