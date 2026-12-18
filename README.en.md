<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><img src="site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK · Open-source agent SDK for DeepSeek Harness"></a>
</p>

<p align="center">
  <a href="README.md">中文</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><strong>Website</strong></a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/docs/reference/">API reference</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/preview/plugins/">Plugin directory</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/preview/connect/">Generate a starter</a> ·
  <a href="docs/enterprise-guide.md">Enterprise guide</a> ·
  <a href="LICENSE">MIT</a>
</p>

**DSH App SDK** is an open-source SDK for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). Combine your APIs, knowledge base and existing DSH plugins in one agent. A support agent can look up an order, check the returns policy, calculate the days left and draft a reply.

Import the SDK in **Node.js** or [call a shared gateway](#choose-your-client) from **Go, Python or Java**. Your application keeps control of identity, data access and final approvals.

[DSH ecosystem patterns](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/ecosystem/) · Project skills, task planning, popular plugins and usage

## Quickstart

### Publish a workflow

Download the [enterprise workspace ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip), extract it and use Node.js 24.9+ in the project directory.

```sh
npm install --ignore-scripts
npm run studio -- --port 18874 --app-port 18875
```

Open `http://127.0.0.1:18874/#market`. Sign in as the 云帆科技 administrator. Install 工单分流, compare the two routes in the [canvas](docs/studio.md) and publish. Open the employee page in the release center and try `申请退款`. Copy the request ID, refresh the console and replay the path in 运行调试. The demo simulates model calls and resets on shutdown.

### Automate a published app

Install 会议纪要 with app ID `summary`, publish it and use the demo member `yan`.

1. Save a policy in the [library](docs/vectors.md) and grant both the administrator and employee access. Compare keyword, vector and hybrid results. Add a library retrieval node to the canvas to use those documents in an app.
2. Choose 首层后暂停 on the employee page. Keep the input, credential and request ID, inspect progress, then [resume the workflow](docs/recovery.md). Check which nodes were reused in run history.
3. [Schedule the app](docs/schedules.md), run it once and copy the request ID. Refresh [Webhook deliveries](docs/webhooks.md), match the 204 receipt and pause the schedule.

The local demo hashes terms and verifies webhook signatures in-process. See the [deployment guide](docs/studio-deploy.md) for remote embeddings, incoming triggers and external notifications.

### Trace an expense request

1. Install 申请金额分流 with ID `intake`. [Review the conditions and fallback route](docs/flow-controls.md), publish, then open the [task queue](docs/queue.md).
2. Submit `{"amount":1800}`, `{}` and `{"amount":"pending"}` as separate jobs for `yan` to see the high-value route, human review and dead letter. Filter the [observability center](docs/operations.md) by app and open the failed request ID to find the node.
3. To support policy and claim lookups, [import PDF, DOCX or XLSX and compare passages](docs/library-import.md), or approve 本机单据查询 in the [connector marketplace](docs/connector-market.md), publish 单据状态查询 and enter `A41`.

These examples need no model key. Production workers require shared storage, stable keys and idempotent business tools. Reconcile unknown outcomes before retrying.

### Find a guide

| Task | Start here |
| --- | --- |
| Build an app | [Canvas, branches, loops and subflows](docs/studio.md) · [Agent assignments and coordination](docs/runs.md) |
| Prepare data and tools | [Import documents, preview chunks and inspect search](docs/library.md) · [Install, upgrade and lock plugins](docs/extensions.md) |
| Reuse templates | [Private catalog, JSON exchange and distribution to selected tenants](docs/exchange.md) |
| Distribute a release | [Employee pages, APIs, embeds, canaries and rollback](docs/publishing.md) |
| Sign employees in | [OIDC login, client setup and revocation](docs/sso.md) |
| Call an app from a service | [Issue, scope, rotate and revoke API keys](docs/api-keys.md) |
| Enable model access | [DeepSeek and OpenAI-compatible routes, timeouts and token receipts](docs/model-gateway.md) |
| Connect an organization | [PostgreSQL provisioning, SSO sessions and member directory](docs/onboarding.md) |
| Diagnose and measure | [Trace failures and latency](docs/runs.md) · [Route models and review tokens and estimates](docs/model-center.md) |
| Manage an enterprise | [Seat, app and budget limits, suspension and resumption](docs/publishing.md#tenant-quotas-and-suspension) |

For persistent deployment, stop the demo first to free the default ports. Follow the [Docker guide](docs/studio-deploy.md) in the extracted directory. Configure with `npm run setup`, launch with `npm run deploy` and stop while retaining data with `npm run stop`.

![Conditional ticket routing](docs/assets/studio-canvas.png)

### Run the knowledge workbench

The `enterprise` template creates a Node.js service and a workbench adapted from **native DSH AppFrame components**. Start with local handbook search. No model key is required.

**[Download the workspace ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip)** · [SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip.sha256). Unzip and follow the included README to run the editable React UI and Node.js gateway. The CLI below generates the same project.

Use **Node.js 24.9+** and Bash in an empty directory. Skip the first line in an existing npm project. Generate a separate random token of 64 hex characters in a password manager. Paste it at the hidden prompt and press Enter.

```bash
npm init -y
npm install --ignore-scripts https://yuhangwu97.github.io/dsh-app-sdk/downloads/yuhangwu97-dsh-app-sdk-0.1.0.tgz
npx --no-install dsh-app init enterprise my-service
cd my-service
npm install --ignore-scripts
(read -rs -p "Local workbench token: " token && DSH_SESSION_TOKEN="$token" npm start)
```

Open the [local workbench](http://127.0.0.1:8787/), enter the same `DSH_SESSION_TOKEN` and search for **expenses**. You should see “Submit receipts within 30 days of returning.” Edit `handbook.md` and restart to index your own content.

**To enable Q&A and agent runs**, set `DSH_LIVE_MODEL=1` and supply `DEEPSEEK_API_KEY` on the server, then restart. Model calls may incur charges. The browser only needs the session token.

**Installation source** · The [0.1.0 archive](https://yuhangwu97.github.io/dsh-app-sdk/downloads/yuhangwu97-dsh-app-sdk-0.1.0.tgz) is a rolling build of `main`. Its contents can change at the same URL. Keep the original download, the [SHA256SUMS](https://yuhangwu97.github.io/dsh-app-sdk/downloads/SHA256SUMS) file, the generated SDK archive and the lockfile. The fixed [GitHub dev.11 release](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11) predates the enterprise workbench. Publication to the npm registry is awaiting authorization.

[Connect a ticket API or DSH plugin](examples/templates/enterprise.md) · [Installation and verification](docs/quickstart.md) · [Other templates](examples/templates/README.md)

![Enterprise knowledge workbench](https://yuhangwu97.github.io/dsh-app-sdk/assets/enterprise-workbench.png)

### Try the order tool

Run `npx --no-install dsh-app init support service-desk` where the SDK is installed. In `service-desk`, run `npm install --ignore-scripts` followed by `npm start -- A41`. This example also works in a separate project with the [fixed dev.11 archive](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz).

**Order A41 has four days left.** Look for `"remaining": 4` and `return_window` in `receipts`. Try `npm start -- B12` for an expired return. Leave `USE_DEEPSEEK` unset to run DSH and the order tool locally with sample orders and a scripted model. No API key is required.

Open the generated [`app.mjs`](examples/templates/support.mjs) to replace the sample customer with a verified session and connect your order API. Other [starter templates](examples/templates/README.md) cover knowledge search, a general agent and approvals.

## Reuse DSH packages

Compatible DSH plugins work without a custom adapter. Preview a specific version of a community calculator in an isolated copy of the sample project without session tokens or model credentials.

```sh
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --dry-run
```

> **Review [the package and dependencies](https://www.npmjs.com/package/dsh-calc-tool/v/0.1.0) first.** A dry run only resolves the source. Installation with `--trust`, tool discovery and invocation execute third-party code. Use an isolated worker with restricted filesystem and network access.

```sh
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --trust
npx --no-install dsh-app plugins tools
npx --no-install dsh-app plugins call calc '{"expression":"15 + 27 * sqrt(9)"}'
```

Expect `15 + 27 * sqrt(9) = 96`. The SDK records the version and discovered tools in `plugins.json`. You can also [pin a GitHub commit](docs/community.md#install-from-github) or [load a local package or an official DSH tool](docs/dsh.md).

<a id="10-second-code-showcase"></a>

### Give the agent the calculator

Save this as `calc.mjs` in the same project. Make sure the manifest contains only the reviewed calculator. Supply the API key through your server environment and run `node calc.mjs`. This step sends a request to DeepSeek and may incur charges.

```js
import { createAgent, loadPlugins } from '@yuhangwu97/dsh-app-sdk'

const apiKey = process.env.DEEPSEEK_API_KEY
if (!apiKey) throw new Error('Set DEEPSEEK_API_KEY')

const plugins = await loadPlugins(new URL('./plugins.json', import.meta.url))
const agent = createAgent({ model: { apiKey }, plugins })
const result = await agent.run('Use calc to evaluate 15 + 27 * sqrt(9)', {
  tenant: 'demo', user: 'lin',
})
console.log(result.text, result.executedTools)
```

Inspect `executedTools` to see whether the model called `calc`. In your service, select plugins based on the authenticated caller. Direct plugin calls skip business authorization. [Community plugins](docs/community.md) · [OpenAI-compatible models](docs/live-evaluation.md)

> **New on main** · [`loadApprovedPlugins`](examples/approved-plugins.mjs) selects installed packages by approved version and complete tool inventory. The rolling 0.1.0 build includes this helper, layer-specific package exports and [operational probes](docs/observability.md). The fixed dev.11 archive predates these features.

<a id="four-language-parity"></a>

## Choose your client

| Stack | Integration | Example |
| --- | --- | --- |
| [TypeScript / Node.js 24.9+](docs/node-api.md) | Create agents, register tools or host a gateway | [Order lookup and access checks](examples/templates/support.mjs) |
| [Go 1.22+](clients/go/README.md) | Pass your session with the standard library client | [Support service](clients/go/examples/support/main.go) |
| [Python 3.10+](clients/python/README.md) | Call agents and query knowledge with `Client` | [Support script](clients/python/examples/support.py) |
| [Java 17 / Spring Boot](clients/java/README.md) | Use the Maven client or Spring Boot Starter | [Spring Boot application](clients/java/examples/support) |

The Node.js gateway holds model credentials and checks tenant access. Other languages can use the [HTTP contract](docs/http.md) or [OpenAPI](docs/openapi.json). SSE delivers status, heartbeats and a final response or error. Configure [restart-safe approvals](docs/durable.md) separately on the host. [Client matrix on main](docs/client-compatibility.md)

<a id="core-advantages"></a>
<a id="core-security-boundary"></a>

## Connect your business systems

| Question | Integration |
| --- | --- |
| How do I restrict customers to their own orders? | [Authorized tools](docs/node-api.md) · [Tenant gateway](docs/tenant-gateway.md) · [Organization grants](docs/organization.md) |
| How do I reuse existing knowledge and procedures? | [Dify / RAGFlow](docs/rag.md) · [MCP](docs/mcp.md) · [Agent Skills](docs/skills.md) · [Answer validation](docs/answer-validation.md) |
| How do I check whether a write succeeded after a timeout? | [Durable workflows and receipts](docs/durable.md#reconcile-an-uncertain-step) · [Audit journal](docs/audit.md) |
| What should I verify before rollout? | [Security boundaries](SECURITY.md) · [Isolated deployment](docs/enterprise.md) · [Recorded measurements](docs/production-checks.md) · [Production checks](docs/production.md) |

<a id="deep-dive-documentation"></a>

[Architecture](docs/architecture.md) · [Native DSH client](docs/dsh.md#native-client) · [Build a plugin](docs/plugin-development.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [Issues](https://github.com/yuhangwu97/dsh-app-sdk/issues)
