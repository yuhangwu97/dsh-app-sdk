<p align="center">
  <img src="docs/assets/cover.svg" width="100%" alt="DSH App SDK · Built on DeepSeek Harness for TypeScript, Go, Python and Java">
</p>

<h2 align="center">An open-source framework for enterprise AI agent applications</h2>

<p align="center">
  <strong>English</strong>　·　<a href="README.zh-CN.md">简体中文</a>　·　<a href="docs/quickstart.md">Quickstart</a>　·　<a href="docs/openapi.json">API</a>　·　<a href="docs/plugin-development.md">Plugins</a>　·　<a href="https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.8">Download preview</a>
</p>

**DSH App SDK** brings [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) into your application. Build agents and workflows in TypeScript, or call one shared gateway from Go, Python and Java.

Keep your existing Dify, RAGFlow or internal search index. Connect order and ticket systems through business APIs or MCP. Load operating procedures from `SKILL.md`, reuse DSH plugins and keep session checks and permissions in your service.

**Independent community project**　[MIT license](LICENSE)　·　[Developer preview 0.1.0-dev.8](docs/distribution.md)　·　[Deployment boundaries](docs/enterprise.md)

## Start with a general agent

Use Node.js 24.9+. These commands install the GitHub preview and a calculator plugin, start DSH and check the registered tools. The plugin runs locally. No model key is required.

```sh
npm exec --yes --ignore-scripts --package=https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.8/yuhangwu97-dsh-app-sdk-0.1.0-dev.8.tgz -- dsh-app init general my-agent
cd my-agent
npm install --ignore-scripts
npx --no-install dsh-app plugins install calculator
DSH_PLUGIN_MANIFEST=./plugins.json npm start
```

Look for `sdk-minimal` and `evaluate_expression`. Follow the [template guide](examples/templates/README.md) to connect a local model or DeepSeek, then try `DSH_PLUGIN_MANIFEST=./plugins.json npm start -- "Use a tool to calculate 157 * 263"`. For an existing application, [install the SDK directly](docs/distribution.md).

## Connect your stack

| Existing asset | Integration | What you can verify |
| --- | --- | --- |
| Dify, RAGFlow or custom retrieval | [Knowledge adapters](docs/rag.md) | Authorize reads and retain document IDs, passage IDs and content revisions |
| Business APIs and MCP servers | [Business tools](docs/node-api.md) · [MCP](docs/mcp.md) | Choose visible tools and check permissions on the requested order |
| Team procedures | [Agent Skills](docs/skills.md) | List metadata first and load selected instructions on demand |
| DSH extensions and profiles | [Plugin loader and native client](docs/dsh.md) | Check installed packages and local plugins or keep upstream patches |
| Retrieval test cases | [Knowledge Check](apps/knowledge-check/README.md#english) · [Offline HTML](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.8/knowledge-check.html) | Check missed documents, unexpected matches and unauthorized results |

The [integration example](docs/integrations.md) combines Dify policy retrieval, a returns Skill, an authorized MCP lookup and a DSH calculator. It tests denial and mid-request revocation. Dify and RAGFlow have local HTTP contract tests. Run `npm run test:rag:live` from the checkout to verify a known document on your deployment.

## What goes into one customer answer?

> **Customer**　Remember order A41. How long do I have left to return it?
>
> **Support draft**　Your order arrived 3 days ago. The 7-day return policy gives you **4 more days** to request a return.<br>
> **Source**　`returns#p1`, revision `1`　·　**Tools**　`lookup_order`, `evaluate_expression`

The [support workflow](examples/service-team.mjs) runs two tasks in parallel. One agent retrieves the return policy the customer can read. A delivery specialist checks the order and calls a DSH calculator plugin. The workflow combines the results into a cited draft for a support rep to review.

Try it on Node.js 24.9+ without an API key. The model is scripted and the order is synthetic. The DSH processes, business tool, plugins and workflow all run locally.

```sh
git clone --branch v0.1.0-dev.8 https://github.com/yuhangwu97/dsh-app-sdk.git
cd dsh-app-sdk
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node examples/service-team.mjs
```

Inspect the citations, timing and attempts for each step in your terminal. To start a standalone project instead, choose an [application template](#start-with-an-application-template).

## One runtime, four languages

![TypeScript integrates in process. Go, Python and Java use an HTTP gateway. The host checks access before DSH calls models and tools.](docs/assets/architecture-en.png)

Your service authenticates each user. The Node.js host manages model credentials, plugin loading and document permissions. Go, Python and Java applications call the same gateway using application sessions.

| Stack | What you can build | Get started |
| --- | --- | --- |
| **TypeScript** | Business tools, document pipelines, parallel workflows and resumable approvals | [Node.js SDK](docs/node-api.md) |
| **Go** | Typed steps, conditional workflows, knowledge writes and context cancellation | [Go SDK](clients/go/README.md) · [Workflow](clients/go/examples/workflow/main.go) |
| **Python** | Document sync and retrieval workflows with progress events over SSE | [Python SDK](clients/python/README.md) · [Workflow](clients/python/examples/workflow.py) |
| **Java 17** | Spring Boot services with an injected gateway and per-request credentials | [Java SDK](clients/java/README.md) · [Spring example](clients/java/examples/support) |
| **Other languages** | Integrations using the shared HTTP contract | [OpenAPI 3.1](docs/openapi.json) · [HTTP guide](docs/http.md) |

Go and Python workflows run in the calling process. Use server-side durable workflows to resume after a restart. Java supports six synchronous JSON operations. The host must explicitly enable document writes and controls the tenant, source and readers.

## Start with an application template

Run one command from the built checkout. Each template creates a standalone project and runs offline after installation.

| Application | Create it | Make it yours |
| --- | --- | --- |
| **General agent** | `node dist/cli.js init general my-agent` | Choose plugins, a Skill and a model for your own use case |
| **Knowledge assistant** | `node dist/cli.js init knowledge handbook` | Supply a Markdown handbook and verify cited revisions |
| **Customer support** | `node dist/cli.js init support service-desk` | Connect your order API and keep eligibility rules in your service |
| **Approval assistant** | `node dist/cli.js init approval expenses` | Authenticate the applicant and reviewer separately, then record approved expenses |

For the handbook example, look up the travel expense policy in the included Chinese sample.

```sh
cd handbook
npm install --ignore-scripts
npm start -- 差旅报销
```

[Standalone installation](docs/quickstart.md)　·　[Use your own documents](examples/templates/README.md)　·　[Publish after approval](examples/policy-review.mjs)

## Explore the DSH plugin ecosystem

Filter the offline directory by keyword, category and test status. Inspect pinned versions, registered tools and install commands without executing plugin code.

[![Offline directory showing a pinned calculator version, install command and compatibility report](docs/assets/plugins-en.png)](docs/plugin-development.md)

The screenshot uses a community snapshot with **8,154 entries**. The **six plugins** in the SDK catalog passed individual and combined checks in the recorded environment. Compatibility results apply to the tested versions. Review third-party code before executing it.

[Download the offline catalog](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.8/plugin-directory.html)　·　[View test results](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.8/compatibility.json)　·　[Install a plugin](docs/plugin-catalog.md)　·　[Create a plugin](docs/plugin-development.md)

## Integration guides

| Question | Explore |
| --- | --- |
| How do I keep policy answers current and permission-aware? | [File imports](docs/documents.md) · [Incremental sync](docs/sync.md) · [Retrieval quality](docs/retrieval.md) |
| How do I delegate parts of a task? | [Scoped memory](docs/memory.md) · [Agent teams](docs/agent-team.md) · [Parallel workflows](docs/dag.md) |
| How can approvals survive a service restart? | [Durable workflows](docs/durable.md) · [PostgreSQL storage](docs/postgres.md) |
| How do I manage access and usage? | [Tenant gateway](docs/tenant-gateway.md) · [Shared quotas](docs/quota.md) · [Traces and cost estimates](docs/model-usage.md) |

## Validation and deployment boundaries

Local Qwen3 tests covered answers across tenants, document updates and permission revocation. The official DeepSeek endpoint still needs live verification. With a server-side key, `npm run test:official` sends synthetic requests that may incur charges. [Model evaluation](docs/live-evaluation.md)

Two independent workers passed same-ID document, foreign-token rejection, token rotation and citation tests with external networking disabled and a scripted model. Before serving mutually untrusted customers, validate per-user authentication, network egress, plugin isolation and data recovery. [Isolation test and deployment guide](docs/enterprise.md)

Preview builds are distributed through GitHub releases and versioned Go tags. Publication to npm, PyPI and Maven Central is pending.
