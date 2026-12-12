# DSH App SDK

[简体中文](README.zh-CN.md) · [Plugin checks](examples/plugins.json) · [Service example](examples/support.mjs) · [Knowledge example](examples/course.mjs) · [MIT](LICENSE)

Connect **DeepSeek Harness** to a Node.js application. Keep authorization and business logic in your service, check which plugins actually work, and validate citations against documents the current user can read.

Independent TypeScript developer preview `0.1.0-dev.5`. The source and local tarball use `@yuhangwu97/dsh-app-sdk`. No npm release yet.

| Task | Start here |
| --- | --- |
| Build a customer support flow | [Runnable example](examples/service-team.mjs) · [Agents and delegation](docs/agent-team.md) |
| Remember selected facts | [Scoped conversations and preferences](docs/memory.md) |
| Schedule dependent steps | [Typed DAG, retries and execution records](docs/dag.md) |
| Run a live model with DSH | [Local or hosted evaluation](docs/live-evaluation.md) |
| Store documents and decisions | [PostgreSQL and pgvector](docs/postgres.md) · [Approval example](examples/checkpoint.mjs) |
| Track input, output and cached tokens | [Model usage](docs/model-usage.md) |
| Import Markdown and check access | [Index updates](examples/knowledge.mjs) · [Tenant gateway](docs/tenant-gateway.md) |
| Combine business operations | [Parallel reads and branches](docs/workflow.md) |
| Install DSH plugins | [Catalog and native profiles](docs/plugin-catalog.md) · [Compatibility reports](docs/plugin-compatibility.md) |
| Import PDFs and Office files | [Trusted document import](docs/documents.md) |
| Call from another service | [HTTP and SSE](docs/http.md) · [Runnable server](examples/server.mjs) |

## Try it without an API key

Use Node.js 24.9+ and npm. The tested setup is macOS arm64, Node.js 26.13.1, npm 11.20.0 and DSH 0.2.2-rc.5. Allow about 1 GB of disk space, subprocesses and loopback HTTP. Installation requires access to the npm registry.

```sh
git clone https://github.com/yuhangwu97/dsh-app-sdk.git
cd dsh-app-sdk
npm ci --ignore-scripts --no-audit --no-fund
npm run doctor
npm run plugins:report
npm run demo
```

The Agent examples run real DSH subprocesses with local scripted model responses. The support example checks a return policy and produces a `lookup_order` receipt. The course example searches as a student, excludes teacher-only notes and returns the reference `lab-1@3`.

### Check a return across two turns

Run `node examples/service-team.mjs` after building. The host remembers an order ID on request. In the next turn, the workflow checks the return policy and asks a delivery specialist to look up the order. The draft includes a citation and four days remaining. Inspect the [team and plugin configuration](examples/server.mjs) or run the [live model check](docs/agent-team.md) against your loopback server.

## Use it in an existing service

Run `npm pack` in this repository. In a different Node.js project, install the resulting tarball. Use its actual path.

```sh
npm install --ignore-scripts /path/to/yuhangwu97-dsh-app-sdk-0.1.0-dev.5.tgz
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

On local Qwen3-1.7B-4bit, three runs passed 12 checks covering two tenant-specific questions, tool selection and calculator use. See [the setup and limits](docs/live-evaluation.md). The official DeepSeek route has only been tested with HTTP fixtures. To try it, leave the base URL unset, provide `DEEPSEEK_API_KEY` on the server and run `npm run test:live`. This sends synthetic data to the provider and may incur charges.

## Persist knowledge and approval decisions

Pass a tenant-bound PostgreSQL adapter to the same gateway used for in-memory queries. Initialize the [schema and database logins](docs/postgres.md) first. The application owns the pools and authenticates each session.

```js
import { postgresKnowledge, createTenantGateway } from '@yuhangwu97/dsh-app-sdk'

const knowledge = postgresKnowledge({ tenant: 'school', reader: schoolReadPool })
const gateway = createTenantGateway({
  authenticate: session => sessionStore.validate(session),
  tenants: [{ tenant: 'school', knowledge, agent: { model: schoolModel } }]
})
const result = await gateway.ask(sessionId, 'submission', 'Where do I submit the lab?')
```

Pass an embedding model to enable hybrid retrieval. The [local database evaluation](docs/postgres.md#local-evaluation) covers four Chinese paraphrases and two tenant-specific answers from a local model. For a human decision between workflow steps, combine [approvalCheckpoint](docs/checkpoint.md) and `postgresCheckpointStore`. A second process can resume a pending review. A claimed action with an unknown outcome requires reconciliation.

## Import a document and serve answers

After installing the SDK, install only the parser dependencies you need. For Word and Excel, use `npm install --save-exact fflate@0.8.4 saxes@6.0.0`. For text-based PDFs, install `pdfjs-dist@6.5.438`. [Import a trusted document](docs/documents.md) into either knowledge store.

```js
import { readFile } from 'node:fs/promises'
import { importDocument, markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
const knowledge = markdownKnowledge()
await importDocument(knowledge, {
  tenant: 'school', id: 'lab', revision: '1', readers: ['lin'],
  filename: 'lab.docx', data: await readFile('./lab.docx')
})
```

Use the index with your tenant gateway. To try a complete example from the source checkout, run `npm run serve -- --plugins`. The [HTTP adapter](docs/http.md) supports `POST /v1/run`, `/v1/search`, `/v1/ask`, `/v1/chat` and `/v1/team`. SSE sends progress, heartbeats and a final response or error. The server withholds model drafts until the gateway finishes its checks.

## Check plugins before use

The [catalog](docs/plugin-catalog.md) includes five tested plugins. Review the packages and probes first. From the npm project where you installed the SDK, install exact versions and generate a manifest.

```sh
npx --no-install dsh-app plugins search
npx --no-install dsh-app plugins install calculator clock --dry-run
npx --no-install dsh-app plugins install calculator clock
npx --no-install dsh-app plugins report plugins.json --markdown
```

For supported pinned bundles already installed in a plain DSH `sdk-minimal` profile, use [loadProfilePlugins](docs/plugin-catalog.md#reuse-an-existing-dsh-profile). For a project manifest, save this module next to `plugins.json`.

```js
import { createAgent, loadPlugins } from '@yuhangwu97/dsh-app-sdk'
const plugins = await loadPlugins(new URL('./plugins.json', import.meta.url))
console.log(await createAgent({ plugins }).ready())
```

A failed check returns a nonzero exit code. `PLUGIN_CAPABILITY_MISSING` means an expected package, version, tool or marker was unavailable. `UNEXPECTED_TOOL` means an undeclared tool appeared. `MISSING_RECEIPT` means a required business call or the configured probe result was absent. See [the CLI tests](test/cli.test.mjs) for failure cases.

`ready()` checks the aggregate tool list and message markers in a separate local run. It caches success on the agent instance. The CLI additionally exercises each declared probe. Recreate the agent after changing plugins. This preview supports single-entry plugins. The CLI requires Node-resolvable package entries and exported package metadata. Web-only and multi-service bundles are outside the tested scope.

## API and limits

| Entry point | Behavior |
| --- | --- |
| `createAgent` | Each run gets its own DSH process, temporary home, workspace and local tool bridge. Timeout defaults to 60 seconds per invocation. Slash commands are rejected. |
| `createAgentTeam` | One supervisor delegates to authorized specialists with a shared model call budget. |
| `createMemory` | Bounded conversations and user preferences in memory or PostgreSQL. The host selects writes. |
| `dag<I>()` | Dependency scheduling, bounded concurrency, explicit retry policies for idempotent reads and per-node execution records. |
| `estimateTokenCost` | Apply host-supplied token rates to [reported usage](docs/model-usage.md). Missing data can produce a null estimate. |
| `tool` | Scalar arguments, host-side Zod validation and an authorization callback. Results are limited to 64,000 JSON bytes. |
| `workflow<I>()` | Typed steps, bounded parallel reads and conditional branches. Exceptions stop the sequence. Use an explicit approval checkpoint between steps. No automatic retries. |
| `postgresKnowledge` | Revision-checked Markdown writes, database row policies, optional exact vector search and reranking. The application supplies the pools and embedding function. |
| `approvalCheckpoint` | Pause, authorize a reviewer and conditionally resume. Choose in-memory or PostgreSQL storage. |
| `createTenantGateway` | Resolve identity from a server session. Pin each tenant’s model, tools, plugins, knowledge and concurrency limit. Exposes `run`, `search`, `ask` and optional `chat` and `team` capabilities. |
| `markdownKnowledge` | In-memory section and paragraph search with Han character pairs, per-document permissions, revision checks and deletion. |
| `textKnowledge` | Tenant and reader filters precede in-memory keyword ranking. Replace the `Knowledge` interface with an authorized search service for your own index. |
| `askKnowledge` | Checks the model's source numbers against retrieved passages, then rechecks access, revision and text for every supplied passage. A valid citation does not prove every claim in the answer. |

Run `npm test` for the local suite. `npm run test:pack` installs the npm tarball in a temporary consumer project, type-checks the external API and runs the CLI, nine offline examples and HTTP requests with installed plugins. The optional `npm run test:postgres` suite requires a dedicated loopback instance. See [test setup](docs/postgres.md#local-evaluation).

### Trust boundary

Use trusted plugins and read-only data. Plugins run in the DSH child process and can access its environment, including temporary tokens for the host model and tool bridges. The long-lived provider key stays in the host configuration. Independent directories and tool filters provide no OS-level tenant isolation. Do not run untrusted plugins or serve mutually untrusted tenants with this preview. Review [upstream safety guidance](https://github.com/deepseek-ai/deepseek-harness/blob/master/SAFETY.md) before deployment.
