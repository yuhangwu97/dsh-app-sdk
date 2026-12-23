# Node.js integration guide

For a composed app, start with [application methods](reference.md#typescript-application-methods) or [the order assistant](composed-app.en.md). The examples below use agents and business tools directly.

[Quickstart](../README.en.md) · [中文指南](node-api.zh-CN.md)

[Integration example](integrations.md) · [Dify and RAGFlow](rag.md) · [Skills](skills.md) · [MCP](mcp.md) · [DSH plugins and native client](dsh.md)

## Use it in an existing service

Install `@yuhangwu97/dsh-app-sdk@0.12.0` directly from [npm](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.12.0) in your Node.js 22+ project; running agents with `scripted`/DeepSeek/OpenAI models or DSH plugins uses the DSH-backed runtime and needs Node.js `^24.22.3 || >=26.13.1` (recommended). Offline archives and SHA-256 checksums are in [distribution](distribution.md). `npx --no-install dsh-app doctor` reports `nodeMinimum`, `dshNodeMinimum`, `nodeSupportsDsh` and `warnings`.

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.12.0
npx --no-install dsh-app doctor
npx --no-install dsh-app init
node dsh-example.mjs
```

The CLI creates a standalone knowledge example and refuses to overwrite an existing file. To try a business tool, save the following as `order.mjs` and run `node order.mjs`.

```js
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const lookup = tool({
  name: 'lookup_order',
  description: 'Get the shipping status of an authorized order.',
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ status: z.string() }),
  authorize: (p, args) => p.tenant === 'shop' && p.user === 'lin' && args.id === '41',
  execute: async () => ({ status: 'shipped' })
})

const agent = createAgent({
  tools: [lookup],
  requiredTools: ['lookup_order'],
  model: { script: scripted({ tool: 'lookup_order', args: { id: '41' } }, 'Shipped') }
})
await agent.ready()
const result = await agent.run('Where is order 41?', { tenant: 'shop', user: 'lin' })
console.log(result.receipts) // ['lookup_order']
```

In a service, derive the principal from the authenticated request. Check the target record in `authorize` and pass the supplied abort signal to downstream queries. The model sees only the schema-approved result. A required receipt confirms that the named handler succeeded. Your service must still validate the requested resource, business decision and response.

## Try a live model

With a streaming, tool-capable OpenAI-compatible server on loopback, select its base URL and model ID.

```sh
DSH_APP_BASE_URL=http://127.0.0.1:8080/v1 DSH_APP_MODEL=default_model npm run test:live -- --plugins
```

On local Qwen3-1.7B-4bit, three runs passed 12 checks covering two tenant-specific questions, tool selection and calculator use. See [the setup and limits](live-evaluation.md). The official DeepSeek route has only been tested with HTTP fixtures. To try it, leave the base URL unset, provide `DEEPSEEK_API_KEY` on the server and run `npm run test:live`. This sends synthetic data to the provider and may incur charges.

## Persist knowledge and approval decisions

Pass a tenant-bound PostgreSQL adapter to the same gateway used for in-memory queries. Initialize the [schema and database logins](postgres.md) first. The application owns the pools and authenticates each session.

```js
import { postgresKnowledge } from '@yuhangwu97/dsh-app-sdk/postgres'
import { createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'

const knowledge = postgresKnowledge({ tenant: 'school', reader: schoolReadPool })
const gateway = createTenantGateway({
  authenticate: session => sessionStore.validate(session),
  tenants: [{ tenant: 'school', knowledge, agent: { model: schoolModel } }]
})
const result = await gateway.ask(sessionId, 'submission', 'Where do I submit the lab?')
```

Pass an embedding model to enable hybrid retrieval. The [local database evaluation](postgres.md#local-evaluation) covers four Chinese paraphrases and two tenant-specific answers from a local model. For a human decision between workflow steps, combine [approvalCheckpoint](checkpoint.md) and `postgresCheckpointStore`. A second process can resume a pending review. A claimed action with an unknown outcome requires reconciliation.

## Import a document and serve answers

After installing the SDK, install only the parser dependencies you need. For Word and Excel, use `npm install --save-exact fflate@0.8.4 saxes@6.0.0`. For text-based PDFs, install `pdfjs-dist@6.5.438`. [Import a trusted document](documents.md) into either knowledge store.

```js
import { readFile } from 'node:fs/promises'
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { importDocument } from '@yuhangwu97/dsh-app-sdk/knowledge'
const knowledge = markdownKnowledge()
await importDocument(knowledge, {
  tenant: 'school', id: 'lab', revision: '1', readers: ['lin'],
  filename: 'lab.docx', data: await readFile('./lab.docx')
})
```

Use the index with your tenant gateway. To try a complete example from the source checkout, run `npm run serve -- --plugins`. The [HTTP adapter](http.md) supports `POST /v1/run`, `/v1/search`, `/v1/ask`, `/v1/chat` and `/v1/team`. SSE sends progress, heartbeats and a final response or error. The server withholds model drafts until the gateway finishes its checks.

## Check plugins before use

Use `npx --no-install dsh-app plugins search dsh-calc-tool` to [find, install and invoke community plugins](community.md) from npm or GitHub. The examples below use the bundled catalog.

The [catalog](plugin-catalog.md) includes six tested plugins. Review the packages and probes first. From the npm project where you installed the SDK, install exact versions and generate a manifest.

```sh
npx --no-install dsh-app plugins search
npx --no-install dsh-app plugins install calculator clock --dry-run
npx --no-install dsh-app plugins install calculator clock
npx --no-install dsh-app plugins report plugins.json --markdown
```

For supported pinned bundles already installed in a plain DSH `sdk-minimal` profile, use [loadProfilePlugins](plugin-catalog.md#reuse-an-existing-dsh-profile). For a project manifest, save this module next to `plugins.json`.

```js
import { createAgent } from '@yuhangwu97/dsh-app-sdk'
import { loadPlugins } from '@yuhangwu97/dsh-app-sdk/runtime'
const plugins = await loadPlugins(new URL('./plugins.json', import.meta.url))
console.log(await createAgent({ plugins }).ready())
```

A failed check returns a nonzero exit code. `PLUGIN_CAPABILITY_MISSING` means an expected package, version, tool or marker was unavailable. `UNEXPECTED_TOOL` means an undeclared tool appeared. `MISSING_RECEIPT` means a required business call or the configured probe result was absent. See [the CLI tests](../test/cli.test.mjs) for failure cases.

`ready()` checks the aggregate tool list and message markers in a separate local run. It caches success on the agent instance. The CLI additionally exercises each declared probe. Recreate the agent after changing plugins. This preview supports single-entry plugins. The CLI requires Node-resolvable package entries and exported package metadata. Web-only and multi-service bundles are outside the tested scope.

## API and limits

| Entry point | Behavior |
| --- | --- |
| `createAgent` | Each run gets its own DSH process, temporary home, workspace and local tool bridge. Timeout defaults to 60 seconds per invocation. Slash commands are rejected. |
| `createAgentTeam` | One supervisor delegates to authorized specialists with a shared model call budget. |
| `createMemory` | Bounded conversations and user preferences in memory or PostgreSQL. The host selects writes. |
| `dag<I>()` | Dependency scheduling, bounded concurrency, explicit retry policies for idempotent reads and per-node execution records. |
| `estimateTokenCost` | Apply host-supplied token rates to [reported usage](model-usage.md). Missing data can produce a null estimate. |
| `tool` | Scalar arguments, host-side Zod validation and an authorization callback. Results are limited to 64,000 JSON bytes. |
| `workflow<I>()` | Typed steps, bounded parallel reads and conditional branches. Exceptions stop the sequence. Use an explicit approval checkpoint between steps. No automatic retries. |
| `postgresKnowledge` | Revision-checked Markdown writes, database row policies, optional exact vector search and reranking. The application supplies the pools and embedding function. |
| `workflow({ durable })` (low-level `durableWorkflow`) | [Versioned steps and approval gates](durable.md) with a separate retry operation for explicitly idempotent failures; `workflow({ durable })` is the fluent builder, `durableWorkflow` the low-level `/orchestration` export. |
| `syncKnowledge` | [Preview or commit updates](sync.md) with a trusted source ID and revision preconditions. |
| `evaluateRetrieval` | [Compare search results](retrieval.md) with labeled passage IDs and permission checks. |
| `createTenantQuota` | [Limit requests](quota.md) across gateways sharing a checkpoint store. |
| `approvalCheckpoint` | Pause, authorize a reviewer and conditionally resume. Choose in-memory or PostgreSQL storage. |
| `createTenantGateway` | Resolve identity from a server session. Pin each tenant’s model, tools, plugins, knowledge and concurrency limit. Exposes `run`, `search`, `ask` and optional `chat` and `team` capabilities. |
| `markdownKnowledge` | In-memory section and paragraph search with Han character pairs, per-document permissions, revision checks and deletion. |
| `textKnowledge` | Tenant and reader filters precede in-memory keyword ranking. Replace the `Knowledge` interface with an authorized search service for your own index. |
| `askKnowledge` | Checks source numbers, access, revision and text for every supplied passage. Add [`validateAnswer`](tenant-gateway.md#validate-an-answer-against-its-citations) for host-defined checks on the answer and cited text. |

Run `npm test` for the local suite. `npm run test:pack` installs the npm tarball in a temporary consumer project, type-checks the external API and runs the CLI, thirteen offline examples and HTTP requests with installed plugins. The optional `npm run test:postgres` suite requires a dedicated loopback instance. See [test setup](postgres.md#local-evaluation).

### Trust boundary

Use trusted plugins and read-only data. Plugins run in the DSH child process and can access its environment, including temporary tokens for the host model and tool bridges. The long-lived provider key stays in the host configuration. Independent directories and tool filters provide no OS-level tenant isolation. Do not run untrusted plugins or serve mutually untrusted tenants with this preview. Review [upstream safety guidance](https://github.com/deepseek-ai/deepseek-harness/blob/master/SAFETY.md) before deployment.
