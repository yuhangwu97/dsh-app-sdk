# DSH App SDK

**English** · [简体中文](README.zh-CN.md) · [TypeScript](docs/node-api.md) · [Go](clients/go/README.md) · [Python](clients/python/README.md) · [OpenAPI](docs/openapi.json)

Connect [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) to an existing business application. Register tools, index documents and build approval workflows in TypeScript. Call the same agents from Go or Python through a shared HTTP gateway.

**Developer preview `0.1.0-dev.6`** · [MIT](LICENSE) · Independent community project · Install from source. No npm or PyPI release yet.

## Try a return request without an API key

A customer asks the assistant to remember order A41. On the next turn, they ask how long they have left to return it. The workflow reads the policy while a delivery specialist checks the order and calls a calculator plugin.

```sh
git clone https://github.com/yuhangwu97/dsh-app-sdk.git
cd dsh-app-sdk
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node examples/service-team.mjs
```

Expect **4 days remaining** and a citation to `returns#p1`, revision `1`. The terminal shows each step, attempt count and elapsed time. Scripted model responses drive real DSH processes, tools and plugins. [Read the workflow](examples/service-team.mjs) or [inspect the permissions](examples/server.mjs).

Use Node.js 24.9+, npm and about 1 GB of disk space. The host needs subprocesses and loopback sockets. The first install needs access to the npm registry.

## Choose your integration

| Application | Integration | Capabilities |
| --- | --- | --- |
| [TypeScript / Node.js](docs/node-api.md) | In-process SDK | Register tools and plugins, write knowledge, define and resume workflows, serve the gateway |
| [Go](clients/go/README.md) | Standard library client | Five HTTP operations, typed responses, context cancellation and SSE progress |
| [Python](clients/python/README.md) | Standard library client | Five HTTP operations, typed dictionaries, timeouts and SSE progress |
| [Other languages](docs/openapi.json) | Bearer session with JSON or SSE | Implement the [HTTP contract](docs/http.md) or generate a client |

### TypeScript

Save this as `demo.mjs` in the built checkout. Search runs locally without a model. To use it elsewhere, [install the SDK tarball](docs/node-api.md#use-it-in-an-existing-service).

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

**Go 1.22+** · Run `(cd clients/go && go run ./examples/support)`. In your own Go module, run `go get github.com/yuhangwu97/dsh-app-sdk/clients/go@main`. The package name is `dshapp`.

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

## Build a workflow

| Goal | Guides and runnable examples |
| --- | --- |
| Keep documents and reader permissions current | [PDF and Office imports](docs/documents.md) · [Incremental sync](docs/sync.md) · [PostgreSQL and pgvector](docs/postgres.md) |
| Compare retrieval quality | [Hit rate, recall, MRR and access checks](docs/retrieval.md) · [Evaluation example](examples/retrieval.mjs) |
| Review a policy before publishing it | [Publication flow](examples/policy-review.mjs) · [Durable workflows](docs/durable.md) · [Single approval checkpoint](docs/checkpoint.md) |
| Remember a customer preference and delegate tasks | [Scoped memory](docs/memory.md) · [Agent teams](docs/agent-team.md) |
| Control parallel work and retries | [Steps and branches](docs/workflow.md) · [Dependency graphs](docs/dag.md) |
| Reuse or create a DSH plugin | [Install plugins](docs/plugin-catalog.md) · [Market search and plugin template](docs/plugin-development.md) |
| Track usage and bound requests | [Tenant gateway](docs/tenant-gateway.md) · [Shared quotas](docs/quota.md) · [Traces and cost estimates](docs/model-usage.md) |

## Test with a live model

Set the URL and model ID of a local streaming OpenAI-compatible server.

```sh
DSH_APP_BASE_URL=http://127.0.0.1:8080/v1 DSH_APP_MODEL=default_model npm run test:review:live
DSH_APP_BASE_URL=http://127.0.0.1:8080/v1 DSH_APP_MODEL=default_model npm run test:clients:live
```

The second command requires Go and Python. It checks a JSON answer in Go and an SSE answer in Python against two different tenants.

Local Qwen3-1.7B-4bit passed checks for updated citations and revoked access across two tenants. BGE with pgvector ranked the expected passage first for four deliberately paraphrased Chinese queries. These are small integration fixtures. See [retrieval results](docs/retrieval.md) and [model evaluation](docs/live-evaluation.md) for scope and setup. The hosted DeepSeek API has not been tested with live credentials.

Run `npm test` for local regressions and `npm run test:pack` for an independent installation. With Go and Python available, `npm run test:clients` starts a temporary gateway and runs both clients.

**Deployment boundary** · Load reviewed plugins only. Per-request directories, gateway checks and database row policies do not provide OS isolation. Keep mutually untrusted tenants out of this preview. Review runtime isolation, network egress, log redaction, idempotency and data retention before deployment.
