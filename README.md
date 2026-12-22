<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><img src="site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK"></a>
</p>

<p align="center"><strong>TypeScript SDK for enterprise AI agents on DeepSeek Harness: host-authorized tools, human approvals with receipt recovery, verified knowledge and DSH plugins.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.11.0"><img src="https://img.shields.io/badge/npm-v0.11.0-0ea5e9?style=flat-square" alt="npm v0.11.0"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748b?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="README.zh-CN.md">中文</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/">Website</a> ·
  <a href="docs/node-api.md">Docs</a> ·
  <a href="llms.txt">llms.txt</a> ·
  <a href="examples/README.md">Examples</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

## Create an agent in five lines

`createAgent` is the Layer 1 API: host-owned instructions and tools, one model, no gateway. Requires Node.js 24.9+ and `DEEPSEEK_API_KEY` on the server.

```js
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
const lookup = tool({ name: 'lookup_order', description: 'Get order status', input: z.object({ id: z.string() }), output: z.object({ status: z.string() }), authorize: (who, { id }) => who.tenant === 'local' && id === 'A41', execute: async () => ({ status: 'shipped' }) })
const agent = createAgent({ instructions: 'Answer using order data only.', tools: [lookup], requiredTools: ['lookup_order'], model: 'deepseek' })
const result = await agent.run('Has order A41 shipped?')
console.log(result.text, result.receipts) // shipped [ 'lookup_order' ]
```

`run()` uses the local principal `{ tenant: 'local', user: 'local' }`. In a service, pass the verified session as the second argument (`agent.run(input, who)`) and check it in `authorize`. `instructions`, the `'deepseek'` model shorthand, optional `who`, `agent.stream()` and `agent.generate(input, { output })` are in this branch (`feat/v1.0-foundation`: version `0.12.0` release candidate, not yet on npm). Published `0.11.0` uses object models and a required `who`: see the [Node.js guide](docs/node-api.md) or the [agent guide](docs/agent-guide.md).

## Add a DSH community plugin

With this branch (`feat/v1.0-foundation`) built (`npm ci --ignore-scripts && npm run build:core`), preview and then install a pinned plugin. Third-party plugin code runs with your OS privileges, so review it before `--trust`.

```sh
node dist/cli.js add plugin dsh-calc-tool@0.1.0 --dry-run   # preview: resolves, writes nothing
node dist/cli.js add plugin dsh-calc-tool@0.1.0 --trust     # after review: installs and probes tools
```

On npm `0.11.0`, use `dsh-app plugins install dsh-calc-tool@0.1.0 --dry-run` / `--trust` ([community plugins](docs/community.md)); `dsh-app add plugin` is new in this branch. Load the reviewed manifest with `loadPlugins('./plugins.json')` (from `@yuhangwu97/dsh-app-sdk/runtime`) and pass `plugins` to `createAgent({ model, plugins })` or `createApp`. Skills, plugins, manifests and MCP servers can also live in `dsh.extensions.json`: `dsh-app add skill <path>` and `dsh-app add mcp <url|command>` validate entries into that file, and `createAgent({ extensions: './dsh.extensions.json' })` or `loadExtensions('./dsh.extensions.json')` loads them together. Upgrading 0.12 code? Run `dsh-app migrate [dir] [--write] [--await]` and see the [migration guide](docs/migration-0.12-to-1.0.md).

## Three scenarios

Run these from a source checkout after `npm ci --ignore-scripts && npm run build:core`.

<details>
<summary><strong>1. Tool call + human approval with receipt recovery</strong></summary>

Two people, one write. A `refund` tool with `approval: { required: true, reviewer }` pauses with `pending_approval`; a second user calls `app.resume(...)`. After a lost reply, reconcile the original receipt instead of resubmitting.

```sh
node examples/tool-approval.mjs approve   # then run again with reject or lost-reply
```

[Tool approval guide](docs/tool-approval.en.md) · [OpenAPI-generated approval tools](docs/openapi-tools.en.md) · [Durable workflows](docs/durable.md) · [Example](examples/tool-approval.mjs)
</details>

<details>
<summary><strong>2. Grounded answers from your own knowledge</strong></summary>

`markdownKnowledge` and `askKnowledge` retrieve passages and re-check every passage shown to the model before releasing an answer with citations. Return typed data with `app.generate(session, input, { output })`, or scale to PostgreSQL `FORCE RLS` and Dify / RAGFlow adapters.

```sh
node examples/composed.mjs --structured   # { eligible: true, daysLeft: 4 } plus citations
```

[Knowledge API](docs/knowledge-api.md) · [Composed apps](docs/composed-app.en.md) · [PostgreSQL](docs/postgres.md) · [RAG and Dify](docs/rag.md) · [Citation validation](docs/answer-validation.md)
</details>

<details>
<summary><strong>3. Ship it over HTTP with React or Vue</strong></summary>

One awaited `createApp` instance (`const app = await createApp(config)`) serves `app.handler` (`POST /v1/app`, JSON/SSE). The browser client calls it with a business bearer session only; `DshChat` renders streaming text, citations, cards and approval prompts.

```sh
node examples/chat-ui/server.mjs   # then open http://127.0.0.1:4318/react or /vue
```

[Chat UI](docs/chat-ui.en.md) · [Browser client](docs/light-client.en.md) · [Gateway API](docs/gateway-api.md) · [Example](examples/chat-ui/server.mjs)
</details>

## Run a full app offline

The published `0.11.0` package includes a two-stage purchase approval demo with synthetic stock and reviewers. No model key or network is needed after install.

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.11.0 dsh-app init replenishment ./restock-agent
cd restock-agent && npm install --ignore-scripts
npm start -- purchase
```

Look for purchase request `PO-001`. Run `npm start -- lost-reply` to see `writeCalls: 1` and `receiptQueries: 1`; the agent checks the original receipt instead of repeating the write. More templates: `dsh-app init office`, `enterprise`, `knowledge`, `support` and others ([template guide](examples/templates/README.md)).

## Versions

| Target | Status | Notes |
| --- | --- | --- |
| `0.11.0` | Published on npm as `latest`, with provenance | `npm install --save-exact @yuhangwu97/dsh-app-sdk@0.11.0`. `createApp`, `createTenantGateway`, tools, approvals, knowledge, DSH plugins and the browser client are available. |
| `feat/v1.0-foundation` (this branch) | **0.12.0 release candidate** (not yet on npm) | Package version `0.12.0`. Adds `createAgent({ instructions })`, `'deepseek'` model shorthand, optional default principal, `agent.stream()` / `agent.generate()`, async unified `createApp` with positional `app.generate(session, input, { output })`, `dsh.extensions.json` plus `dsh-app add skill|mcp|plugin`, `DshError` (18-export root; `AppError` is an alias), the `cassetteModel` / `expectToolCall` testing toolkit with `dsh-app test`, and the rest of the root on subpaths ([migration guide](docs/migration-0.12-to-1.0.md), `dsh-app migrate` codemod). Build from source. |

Go 1.22+ and Python 3.10+ clients: [Go SDK](clients/go/README.md) · [Python SDK](clients/python/README.md) · [HTTP API](docs/http.md) · [Client compatibility](docs/client-compatibility.md).

## Links

- **Start building:** [Node.js guide](docs/node-api.md) · [Composed apps](docs/composed-app.en.md) · [Examples index](examples/README.md) · [API overview](docs/reference.md) · [Host runtime](docs/host-runtime.md)
- **Upgrading 0.12 → 1.0:** [Migration guide](docs/migration-0.12-to-1.0.md)
- **Errors and testing:** [Errors and `DshError`](docs/errors.md) · [Offline testing and `dsh-app test`](docs/testing.md)
- **For coding agents:** [llms.txt](llms.txt) · [Agent guide (`AGENTS.md` snippet)](docs/agent-guide.md) · [`dsh-app-sdk` Agent Skill](skills/dsh-app-sdk/SKILL.md)
- **Architecture and operations:** [Architecture & ADRs](docs/architecture.md) · [Production checks](docs/production.md) · [Security policy](SECURITY.md)
- **Project:** [Full overview (long-form)](README.en.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Code of Conduct](CODE_OF_CONDUCT.md) · [MIT License](LICENSE)

[Website](https://yuhangwu97.github.io/dsh-app-sdk/en/) · [中文 README](README.zh-CN.md) · [Deep-dive articles](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/)
