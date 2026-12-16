# Integration quickstart

[Overview](../README.en.md) · [中文指南](quickstart.zh-CN.md) · [Downloads](distribution.md)

## Start from a template

Use the [GitHub dev.11 archive](distribution.md) with Node.js 24.9+. npm publication is pending. No model key is required.

```sh
npm install --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz
npx --no-install dsh-app init knowledge handbook
cd handbook
npm install --ignore-scripts
npm start -- 差旅报销
```

| Template | First run | Adapt it |
| --- | --- | --- |
| [general](../examples/templates/general.mjs) | `npm start` checks registered capabilities | Select plugins, instructions and a model endpoint |
| [knowledge](../examples/templates/knowledge.mjs) | Retrieve the 30-day expense policy and its revision | Point `HANDBOOK` at local Markdown and pass your own search term |
| [support](../examples/templates/support.mjs) | `npm start -- A41` returns 4 days left. `B12` is expired. | Connect your order service and keep authorization in the tool |
| [approval](../examples/templates/approval.mjs) | Start pending. Try `npm start -- approve` or `npm start -- reject`. | Authenticate the reviewer and persist checkpoints |

Replace `knowledge handbook` with `general my-agent`, `support service-desk` or `approval expenses` and enter the corresponding directory. Each run starts with fresh sample data. [Template guide](../examples/templates/README.md)

## Try a return request without an API key

A customer asks the assistant to remember order A41. On the next turn, they ask how long they have left to return it. The workflow reads the policy while a delivery specialist checks the order and calls a calculator plugin.

```sh
git clone https://github.com/yuhangwu97/dsh-app-sdk.git
cd dsh-app-sdk
git switch --detach v0.1.0-dev.11
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node examples/service-team.mjs
```

Expect **4 days remaining** and a citation to `returns#p1`, revision `1`. The terminal shows each step, attempt count and elapsed time. Scripted model responses drive real DSH processes, tools and plugins. [Read the workflow](../examples/service-team.mjs) or [inspect the permissions](../examples/server.mjs).

Use Node.js 24.9+, npm and about 1 GB of disk space. The host needs subprocesses and loopback sockets. The first install needs access to the npm registry.

## Choose your integration

| Application | Integration | Capabilities |
| --- | --- | --- |
| [TypeScript / Node.js](node-api.md) | In-process SDK | Register tools and plugins, write knowledge, define and resume workflows, serve the gateway |
| [Go](../clients/go/README.md) | Standard library client | Local workflows, knowledge writes, six HTTP operations, typed responses, context cancellation and SSE progress |
| [Python](../clients/python/README.md) | Standard library client | Local workflows, knowledge writes, six HTTP operations, typed dictionaries, timeouts and SSE progress |
| [Java 17 / Spring Boot](../clients/java/README.md) | Maven client and starter | Six synchronous JSON operations, auto-configuration, per-request sessions |
| [Other languages](openapi.json) | Bearer session with JSON or SSE | Implement the [HTTP contract](http.md) or generate a client |

### TypeScript

Save this as `demo.mjs` in the built checkout. Search runs locally without a model. To use it elsewhere, [install the SDK tarball](node-api.md#use-it-in-an-existing-service).

```js
import { markdownKnowledge, syncKnowledge } from '@yuhangwu97/dsh-app-sdk'

const index = markdownKnowledge()
await syncKnowledge(index, {
  tenant: 'shop',
  source: 'help-center',
  changes: [{ op: 'upsert', id: 'returns', markdown: 'Returns within 7 days of delivery.' }]
})
const hits = await index.search('returns', { tenant: 'shop', user: 'lin' })
console.log(hits[0].text)
```

### Go and Python

Start the local demo gateway from the repository root. Run clients in a second terminal. The demo session is for synthetic data on loopback only.

```sh
npm run serve -- --plugins
```

**Go 1.22+** · Run `(cd clients/go && go run ./examples/support)`. In your own Go module, run `go get github.com/yuhangwu97/dsh-app-sdk/clients/go@v0.1.0-dev.11`. The package name is `dshapp`.

```go
client, err := dshapp.New("http://127.0.0.1:8787", "demo-session")
if err != nil { log.Fatal(err) }
result, err := client.Ask(context.Background(), "returns", "How long do I have?")
if err != nil { log.Fatal(err) }
fmt.Println(result.Answer, result.Citations)
```

**Python 3.10+** · In a virtual environment, run `python3 -m pip install ./clients/python` and then `python3 clients/python/examples/support.py`.

```python
from dsh_app_sdk import Client

client = Client("http://127.0.0.1:8787", "demo-session")
reply = client.ask("returns", "How long do I have?", on_status=print)
print(reply["answer"], reply["citations"])
```

Both calls return the seven-day policy and a citation. SSE sends progress, heartbeats and a final result or error. The gateway resolves the authenticated session and owns tenant selection, model credentials and tool permissions.

### Publish knowledge from a service

Start `npm run serve -- --editing` in the checkout. In a second terminal try either command below after installing the corresponding client. Each example previews, publishes, searches and removes a document by revision with a separate loopback demo session. The gateway disables writes by default. [Authorization and isolation](enterprise.md)

```sh
(cd clients/go && go run ./examples/workflow)
python3 clients/python/examples/workflow.py
```

Go and Python run conditional workflows in the caller and stop on errors. Use server-side durable workflows for restart recovery. For Java, run `mvn -f clients/java/pom.xml install`, then inject DshGateway in the [Spring Boot example](../clients/java/README.md).

### Browse plugins

Use `npx --no-install dsh-app plugins search dsh-calc-tool` to [find, install and invoke community plugins](community.md) from npm or GitHub. The examples below use the bundled catalog.

Run `node dist/cli.js plugins browse plugins.html` and open the offline directory. Load a local market snapshot and [compatibility report](plugin-development.md) to filter by evidence. Six plugins passed individual and combined checks on the recorded runtime and versions.

## Build a workflow

| Goal | Guides and runnable examples |
| --- | --- |
| Keep documents and reader permissions current | [PDF and Office imports](documents.md) · [Incremental sync](sync.md) · [PostgreSQL and pgvector](postgres.md) |
| Compare retrieval quality | [Hit rate, recall, MRR and access checks](retrieval.md) · [Evaluation example](../examples/retrieval.mjs) |
| Review a policy before publishing it | [Publication flow](../examples/policy-review.mjs) · [Durable workflows](durable.md) · [Single approval checkpoint](checkpoint.md) |
| Remember a customer preference and delegate tasks | [Scoped memory](memory.md) · [Agent teams](agent-team.md) |
| Control parallel work and retries | [Steps and branches](workflow.md) · [Dependency graphs](dag.md) |
| Reuse or create a DSH plugin | [Install plugins](plugin-catalog.md) · [Market search and plugin template](plugin-development.md) |
| Track usage and bound requests | [Tenant gateway](tenant-gateway.md) · [Shared quotas](quota.md) · [Traces and cost estimates](model-usage.md) |

## Test with a live model

Run `npm run test:official` with a server-side `DEEPSEEK_API_KEY` to exercise the official endpoint. It sends synthetic requests that may incur charges.

Set the URL and model ID of a local streaming OpenAI-compatible server.

```sh
DSH_APP_BASE_URL=http://127.0.0.1:8080/v1 DSH_APP_MODEL=default_model npm run test:review:live
DSH_APP_BASE_URL=http://127.0.0.1:8080/v1 DSH_APP_MODEL=default_model npm run test:clients:live
```

The second command requires Go and Python. It checks a JSON answer in Go and an SSE answer in Python against two different tenants.

Local Qwen3-1.7B-4bit passed checks for updated citations and revoked access across two tenants. BGE with pgvector ranked the expected passage first for four deliberately paraphrased Chinese queries. These are small integration fixtures. See [retrieval results](retrieval.md) and [model evaluation](live-evaluation.md) for scope and setup. The hosted DeepSeek API has not been tested with live credentials.

Run `npm test` for local regressions and `npm run test:pack` for an independent installation. With Go and Python available, `npm run test:clients` starts a temporary gateway and runs both clients.

**Deployment boundary** · Load reviewed plugins only. Per-request directories, gateway checks and database row policies do not provide OS isolation. Keep mutually untrusted tenants out of this preview. Review runtime isolation, network egress, log redaction, idempotency and data retention before deployment.
