<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><img src="site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK · Open-source agent SDK for DeepSeek Harness"></a>
</p>

<p align="center">
  <a href="README.md">中文</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/"><strong>Website</strong></a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/preview/plugins/">Plugin directory</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/preview/connect/">Generate a starter</a> ·
  <a href="docs/enterprise-guide.md">Enterprise guide</a> ·
  <a href="LICENSE">MIT</a>
</p>

**DSH App SDK** is an open-source SDK for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). Combine your APIs, knowledge base and existing DSH plugins in one agent. A support agent can look up an order, check the returns policy, calculate the days left and draft a reply.

Import the SDK in **Node.js** or [call a shared gateway](#choose-your-client) from **Go, Python or Java**. Your application keeps control of identity, data access and final approvals.

## Quickstart

Use **Node.js 24.9+** and npm in an empty directory. For an existing npm project, run just the install command on line two. The [dev.11 preview](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11) ships on GitHub. Publication to the npm registry is pending. [Checksums and installation](docs/distribution.md)

```sh
npm init -y
npm install --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz
npx --no-install dsh-app init support service-desk
cd service-desk
npm install --ignore-scripts
npm start -- A41
```

**Order A41 has four days left.** Look for `"remaining": 4` and `return_window` in `receipts`. Try `npm start -- B12` for an expired return. Leave `USE_DEEPSEEK` unset to run DSH and the order tool locally with sample orders and a scripted model. No API key is required.

Open the generated [`app.mjs`](examples/templates/support.mjs) to replace the sample customer with a verified session and connect your order API. Other [starter templates](examples/templates/README.md) cover knowledge search, a general agent and approvals.

## Reuse DSH packages

Compatible DSH plugins work without a custom adapter. From the sample project above, preview the exact version of a community calculator.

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

> **New on main** · [`loadApprovedPlugins`](examples/approved-plugins.mjs) selects installed packages by approved version and complete tool inventory. This helper, layer-specific package exports and [operational probes](docs/observability.md) require a build of `main`. The dev.11 archive above predates these features.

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
