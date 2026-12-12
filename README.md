<p align="center">
  <img src="docs/assets/cover.svg" width="100%" alt="DSH App SDK · Built on DeepSeek Harness for TypeScript, Go, Python and Java">
</p>

<h3 align="center">Build agent workflows with your business APIs, trusted knowledge and human approvals</h3>

<p align="center">
  <strong>English</strong>　·　<a href="README.zh-CN.md">简体中文</a>　·　<a href="docs/quickstart.md">Quickstart</a>　·　<a href="docs/openapi.json">API</a>　·　<a href="docs/plugin-development.md">Plugins</a>　·　<a href="https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.7">Download preview</a>
</p>

**DSH App SDK** is an open-source framework for adding AI agents to existing business applications. It connects [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) to the APIs, documents and access policies your services already use.

Give a support agent access to a customer's own orders. Have a knowledge assistant cite the exact policy revision it used. Pause an expense workflow until an authorized reviewer signs off. Your application controls which tools can run, which documents each user can read and which actions require approval.

**Independent community project**　[MIT license](LICENSE)　·　[Developer preview 0.1.0-dev.7](docs/distribution.md)　·　[Deployment boundaries](docs/enterprise.md)

## What goes into one customer answer?

> **Customer**　Remember order A41. How long do I have left to return it?
>
> **Support draft**　Your order arrived 3 days ago. The 7-day return policy gives you **4 more days** to request a return.<br>
> **Source**　`returns#p1`, revision `1`　·　**Tools**　`lookup_order`, `evaluate_expression`

The [support workflow](examples/service-team.mjs) runs two tasks in parallel. One agent retrieves the return policy the customer can read. A delivery specialist checks the order and calls a DSH calculator plugin. The workflow combines the results into a cited draft for a support rep to review.

Try it on Node.js 24.9+ without an API key. The model is scripted and the order is synthetic. The DSH processes, business tool, plugins and workflow all run locally.

```sh
git clone --branch v0.1.0-dev.7 https://github.com/yuhangwu97/dsh-app-sdk.git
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

[Download the offline catalog](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.7/plugin-directory.html)　·　[View test results](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.7/compatibility.json)　·　[Install a plugin](docs/plugin-catalog.md)　·　[Create a plugin](docs/plugin-development.md)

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
