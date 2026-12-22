<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK"></a>
</p>

<p align="center"><strong>Production runtime and community extension hub for DeepSeek Harness (DSH) agents: host-authorized tools, human approvals with receipt recovery, verified knowledge and one-command plugins.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.12.0"><img src="https://img.shields.io/badge/npm-v0.12.0-0ea5e9?style=flat-square" alt="npm v0.12.0"></a>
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

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.12.0
```

```js
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
const lookup = tool({ name: 'lookup_order', description: 'Get order status', input: z.object({ id: z.string() }), output: z.object({ status: z.string() }), authorize: (who, { id }) => who.tenant === 'local' && id === 'A41', execute: async () => ({ status: 'shipped' }) })
const agent = createAgent({ instructions: 'Answer using order data only.', tools: [lookup], requiredTools: ['lookup_order'], model: 'deepseek' })
const result = await agent.run('Has order A41 shipped?')
console.log(result.text, result.receipts) // shipped [ 'lookup_order' ]
```

- Requires `DEEPSEEK_API_KEY` on the server (or `{ script: scripted(...) }` / `cassetteModel(...)` from `@yuhangwu97/dsh-app-sdk/testing` offline).
- `run()` defaults to `{ tenant: 'local', user: 'local' }`; in a service pass a verified principal (`agent.run(input, who)`), stream with `agent.stream(input)`, or get typed output with `agent.generate(input, { output })`.
- **Node.js:** core / host-only mode supports **Node.js 22+**; the DSH-backed runtime (`scripted` / DeepSeek / OpenAI models and DSH plugins) requires **Node.js 24.9+** (recommended).

## Add a DSH plugin, Skill, or MCP server

```sh
npx --no-install dsh-app add plugin dsh-calc-tool@0.1.0 --dry-run   # preview: resolves, writes nothing
npx --no-install dsh-app add plugin dsh-calc-tool@0.1.0 --trust     # after review: installs and probes tools
npx --no-install dsh-app add skill ./skills/returns                 # registers a Skill in dsh.extensions.json
npx --no-install dsh-app add mcp https://mcp.example.com/mcp        # probes tools and writes dsh.extensions.json
```

Load reviewed Skills, plugins, manifests and MCP tools together with one line:

```js
const agent = createAgent({ model: 'deepseek', extensions: './dsh.extensions.json' })
```

Third-party plugin code runs with your OS privileges; always review before `--trust` ([community plugins](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/community.md), [extensions guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/app-extensions.en.md)).

## Three scenarios

<details>
<summary><strong>1. Tool call + conditional human approval with receipt recovery</strong></summary>

Two people, one write. A `refund` tool with `approval: { required: (input) => input.amountCents > 5000, summary, reviewer }` executes small refunds directly and pauses larger ones with `pending_approval` until a second user calls `app.resume(...)`. After a lost reply, reconcile the original receipt (`readReceipt` / `approval.reconcile`) instead of resubmitting.

```sh
node examples/tool-approval.mjs auto      # below threshold: direct execution
node examples/tool-approval.mjs approve   # then run again with reject or lost-reply
```

[Tool approval guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/tool-approval.en.md) · [Durable workflows](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/durable.md) · [Example](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/tool-approval.mjs)
</details>

<details>
<summary><strong>2. Grounded answers from your own knowledge</strong></summary>

`markdownKnowledge` and `askKnowledge` retrieve passages and re-check every passage shown to the model before releasing an answer with citations. Return typed data with `app.generate(session, input, { output })`, or scale to PostgreSQL `FORCE RLS` (`@yuhangwu97/dsh-app-sdk/postgres`) and Dify / RAGFlow adapters.

```sh
node examples/composed.mjs --structured   # { eligible: true, daysLeft: 4 } plus citations
```

[Knowledge API](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/knowledge-api.md) · [Composed apps](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/composed-app.en.md) · [PostgreSQL](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/postgres.md) · [RAG & Dify](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/rag.md)
</details>

<details>
<summary><strong>3. Ship over HTTP/SSE with React, Vue, Go, or Python</strong></summary>

One `const app = await createApp(config)` instance serves `app.handler` (`POST /v1/app`, JSON/SSE). Frontends connect with `@yuhangwu97/dsh-app-client` (`DshChat` for React/Vue, `/vercel` for Vercel AI SDK `useChat`) using a business bearer session only — zero model keys in callers.

```sh
node examples/chat-ui/server.mjs   # open http://127.0.0.1:4318/react or /vue
```

[Chat UI](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/chat-ui.en.md) · [Browser client](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/light-client.en.md) · [Go SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/go/README.md) · [Python SDK](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/python/README.md)
</details>

## Run a full two-stage approval demo offline

No model key or network is needed after install:

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.12.0 dsh-app init replenishment ./restock-agent
cd restock-agent && npm install --ignore-scripts
npm start -- purchase      # two-stage procurement + finance approval -> PO-001
npm start -- lost-reply    # writeCalls: 1, receiptQueries: 1 (no duplicate write)
```

## Packages (`0.12.0`)

| Package | Role | Install |
| --- | --- | --- |
| **`@yuhangwu97/dsh-app-sdk`** | Core runtime (18 root exports), tools, apps, approvals, workflows, `DshError`, `/testing`, `dsh-app` CLI | `npm i --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.12.0` |
| **`@yuhangwu97/dsh-app-studio`** | Optional admin console, connector designer, model gateway/ledger, enterprise verifiers | `npm i --save-exact --ignore-scripts @yuhangwu97/dsh-app-studio@0.12.0` |
| **`@yuhangwu97/dsh-app-plugin-kit`** | `dsh-plugin` CLI (`test`, `report`, `badge`, `matrix`) for DSH plugin authors and CI | `npm i -D --save-exact --ignore-scripts @yuhangwu97/dsh-app-plugin-kit@0.12.0` |
| **`@yuhangwu97/dsh-app-client`** | Zero-dependency Fetch/SSE browser client with React, Vue and Vercel AI SDK adapters | `npm i --save-exact --ignore-scripts @yuhangwu97/dsh-app-client@0.12.0` |

Upgrading from `0.11.0`? Run `npx dsh-app migrate [dir] [--write] [--await]` and read the [migration guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/migration-0.12-to-1.0.md).

## Links

- **Start building:** [Node.js guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/node-api.md) · [Composed apps](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/composed-app.en.md) · [Examples index](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/README.md) · [Host runtime](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/host-runtime.md)
- **Errors, testing & migration:** [Errors (`DshError`)](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/errors.md) · [Offline testing (`dsh-app test`)](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/testing.md) · [Migration guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/migration-0.12-to-1.0.md)
- **For coding agents:** [llms.txt](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/llms.txt) · [`AGENTS.md` snippet](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/agent-guide.md) · [`dsh-app-sdk` Agent Skill](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/skills/dsh-app-sdk/SKILL.md)
- **Ecosystem packages:** [Studio package](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio-package.md) · [Plugin kit](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-kit.md) · [Architecture](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/architecture.md) · [Security](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/SECURITY.md)
- **Project:** [Full English overview](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.en.md) · [中文开发指南](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.zh-CN.md) · [Website](https://yuhangwu97.github.io/dsh-app-sdk/en/) · [Changelog](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CHANGELOG.md) · [MIT License](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/LICENSE)
