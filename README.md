<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><img src="https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/main/site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK"></a>
</p>

<p align="center"><strong>TypeScript SDK for enterprise AI agents on DeepSeek Harness: host-authorized tools, human approvals with receipt recovery, verified knowledge and DSH plugins.</strong></p>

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

`createAgent` is the Layer 1 API: host-owned instructions and tools, one model, no gateway.

```js
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
const lookup = tool({ name: 'lookup_order', description: 'Get order status', input: z.object({ id: z.string() }), output: z.object({ status: z.string() }), authorize: (who, { id }) => who.tenant === 'local' && id === 'A41', execute: async () => ({ status: 'shipped' }) })
const agent = createAgent({ instructions: 'Answer using order data only.', tools: [lookup], requiredTools: ['lookup_order'], model: 'deepseek' })
const result = await agent.run('Has order A41 shipped?')
console.log(result.text, result.receipts) // shipped [ 'lookup_order' ]
```

`run()` uses the local principal `{ tenant: 'local', user: 'local' }`; in a service pass the verified session as the second argument (`agent.run(input, who)`) and check it in `authorize`. The core SDK supports **Node.js 22+**; `scripted`/DeepSeek models and DSH plugins (pinned DSH `0.3.0-rc.4`) need **Node.js `^24.22.3 || >=26.13.1`** and `DEEPSEEK_API_KEY` on the server. Upgrading from `0.11.0` or `0.12.0`? Run `dsh-app migrate`; see the [migration guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/migration-0.12-to-1.0.md) and [Node.js guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/node-api.md).

## Install

The core SDK `@yuhangwu97/dsh-app-sdk@0.12.0` is available on npm. Studio, plugin-kit and the browser client are temporarily distributed as versioned [GitHub Release archives](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.12.0) while their first npm publication is pending.

Install only the packages you need. The Release archives retain the same npm package names, versions and import paths. See the [distribution guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/distribution.md) for SHA-256 checks and offline installation.

| Package (all `0.12.0`) | What it is |
| --- | --- |
| `@yuhangwu97/dsh-app-sdk` (core, this package) | Agents, tools, composed apps, knowledge, approvals, gateway APIs, plugins, pilots and the `dsh-app` CLI |
| `@yuhangwu97/dsh-app-studio` | Console, tenant/publishing services, connector design, model gateway/ledgers, queues/schedules/webhooks, enterprise/production verifiers and the employee workbench; needed by `dsh-app console`, `verify --enterprise`, `verify --production`, `diagnose knowledge*` and `init enterprise` |
| `@yuhangwu97/dsh-app-plugin-kit` | `dsh-plugin` CLI for plugin authors and CI: `test`, `report`, `badge`, `matrix` |
| `@yuhangwu97/dsh-app-client` | Zero-dependency Fetch/SSE browser client with React, Vue and Vercel AI SDK adapters |

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.12.0 https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-studio-0.12.0.tgz
npm install --save-dev --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-plugin-kit-0.12.0.tgz
npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-client-0.12.0.tgz
```

`dsh-app doctor --json` reports `nodeMinimum` (`>=22`), `dshNodeMinimum` (`^24.22.3 || >=26.13.1`) and DSH availability. The core tarball ships `dist`, `examples/templates`, five example manifests (`examples/plugins.json`, `examples/community-plugins.json`, `examples/dsh-plugins.json`, `examples/dsh-connectors.json`, `examples/mcp-presets.json`), `examples/course.mjs`, `skills/dsh-app-sdk/SKILL.md`, `README.md`, `LICENSE` and `llms.txt`; docs, apps and other examples live in this [repository](https://github.com/yuhangwu97/dsh-app-sdk) and on the [documentation site](https://yuhangwu97.github.io/dsh-app-sdk/en/). Details: [Studio package](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio-package.md) · [Plugin kit](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-kit.md) · [Distribution](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/distribution.md).

## What you get

| Need | Use | Docs |
| --- | --- | --- |
| One agent with host tools | `createAgent`, `tool`, `z`; `agent.stream()` / `agent.generate(input, { output })` | [Agents](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/agent-api.md) · [Node.js](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/node-api.md) |
| Composed app, HTTP/SSE, knowledge, memory | `await createApp(...)` → `DshApp`; `app.generate(session, input, { output })`; `createTenantGateway` | [Composed apps](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/composed-app.en.md) · [Presets](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/app-presets.en.md) |
| Durable workflows and approvals | `workflow({ durable })`, `createAgentTeam`, conditional `approval.required` with receipts/`reconcile` | [Workflows](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/durable-workflow.md) · [Tool approval](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/tool-approval.md) |
| Skills, MCP servers, reviewed plugins | `dsh.extensions.json`; `dsh-app add plugin\|skill\|mcp`; `--trust --config` registers a plugin; `extensions` on `createAgent`/`createApp` | [Extensions](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/app-extensions.en.md) · [Community plugins](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/community.md) · [MCP](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/mcp.md) |
| Typed errors and offline tests | `DshError` (26 codes); `cassetteModel`/`recordModel`/`replayModel`/`expectToolCall`; `dsh-app test`. Record once from `'deepseek'`, OpenAI-compatible or host model; replay keyless (host-mode only, no DSH plugins) | [Errors](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/errors.md) · [Testing](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/testing.md) |
| Capabilities: web, notifications, DSH plugin adoption | `@yuhangwu97/dsh-app-sdk/capabilities`: read-only host `web_search`/`web_fetch`, signed webhook/Feishu notifications, tool-capable DSH plugin adoption under `dsh.capabilities.json` with deterministic host aliases for colliding plugin tools (`<prefix>_<original>`, `_2` suffix; native web keeps names; policy/CLI use the alias); `dsh-app capabilities list\|tools\|call\|enable\|disable`; Studio **Capabilities** admin page; P2: `approval` write tools (`reviewer`/`reconcile`/`summary` + `createApp` approvals), enterprise `policyStore` (file/memory/PostgreSQL CAS, `postgresHaPool`/Patroni), per-tenant `quota`, best-effort `audit` events, `dsh-app connectors list` (7 profile-level DSH connectors), P3 `examples/mcp-presets.json` (20 docs-only unverified presets); `dsh-app connectors install` wrapper and global quota limiter remain remaining; Studio policy editor + capability audit view implemented (local file policy; no Postgres policy store wiring; raw JSON editor; audit covers only capabilityNotify/capabilityPolicy; expectedRevision exact) | [Capabilities](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/capabilities.md) |
| Local debug loop | `dsh-app dev [./debug.mjs]` watches the entry module and hot-reloads its default-export target in place (same origin/token; a failed reload keeps the previous target) | [Local debugger](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/dev-tools.en.md) |
| Studio console and workbench | `dsh-app console --demo`, `init enterprise`, `verify --enterprise\|--production`; workbench vendors MIT frame pieces (`THIRD_PARTY_NOTICES.md`) | [Studio package](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio-package.md) · [Console](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/console.md) |
| Go, Python, HTTP | In-process Go/Python SDKs and the `/v1/app` HTTP/SSE contract | [Go](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/go/README.md) · [Python](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/python/README.md) · [Client compatibility](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/client-compatibility.md) |
| Architecture and package surface | 5 layers (200 files, 917 imports); 18 root runtime exports; 61 `exports` entries = root + 15 subpaths (including `/capabilities`) + `./package.json` + 44 explicit `./internal/<path>.js` bridge entries (no wildcard; not public API) | [Architecture](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/architecture.md) · [Security](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/SECURITY.md) |

Run a full app offline (templates ship a demo and scripted model; no key or database):

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.12.0 dsh-app init replenishment ./restock-agent
cd restock-agent && npm install --ignore-scripts
npm start -- purchase
```

`enterprise` needs Studio installed; see [templates](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/templates/README.md) and [examples](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/examples/README.md).

## Versions

`0.12.0` is the current release for all four packages. The core SDK is on npm with provenance; first npm publication of Studio, plugin-kit and the browser client is pending. `0.11.0` and earlier used the larger root entrypoint, bundled Studio in core and shipped the browser client as a release archive; see the [migration guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/migration-0.12-to-1.0.md).

## Links

- **Start building:** [Quickstart](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/quickstart.md) · [Capabilities layer](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/capabilities.md) · [Agent guide for coding agents](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/agent-guide.md) · [DSH plugins](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/dsh.md) · [Plugin development](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-development.md) · [HTTP gateway](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/http.md)
- **Operations:** [Studio package](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/studio-package.md) · [Production checks](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/production.md) · [Security policy](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/SECURITY.md)
- **Project:** [Full overview (long-form)](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.en.md) · [Changelog](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CHANGELOG.md) · [Contributing](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CONTRIBUTING.md) · [MIT License](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/LICENSE)

[Website](https://yuhangwu97.github.io/dsh-app-sdk/en/) · [中文 README](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/README.zh-CN.md) · [Deep-dive articles](https://yuhangwu97.github.io/dsh-app-sdk/en/articles/)
