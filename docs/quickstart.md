# Integration quickstart

[Overview](../README.en.md) · [中文指南](quickstart.zh-CN.md) · [Downloads](distribution.md)

## Create an enterprise workbench

The `enterprise` template creates a Node.js service and a workbench adapted from **native DSH AppFrame components**. Start with local handbook search. No model key is required.

**[Download the workspace ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip)** · [SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip.sha256). Unzip and follow the included README to run the editable React UI and Node.js gateway. The CLI below generates the same project.

Use **Node.js 24.9+** and Bash in an empty directory. Skip the first line in an existing npm project. Generate a separate random token of 64 hex characters in a password manager. Paste it at the hidden prompt and press Enter.

```bash
npm init -y
npm install --ignore-scripts https://yuhangwu97.github.io/dsh-app-sdk/downloads/yuhangwu97-dsh-app-sdk-0.1.0-dev.12.tgz
npx --no-install dsh-app init enterprise my-service
cd my-service
npm install --ignore-scripts
(read -rs -p "Local workbench token: " token && DSH_SESSION_TOKEN="$token" npm start)
```

Open the [local workbench](http://127.0.0.1:8787/), enter the same `DSH_SESSION_TOKEN` and search for **expenses**. You should see “Submit receipts within 30 days of returning.” Edit `handbook.md` and restart to index your own content.

**To enable Q&A and agent runs**, set `DSH_LIVE_MODEL=1` and supply `DEEPSEEK_API_KEY` on the server, then restart. Model calls may incur charges. The browser only needs the session token.

[Workbench setup, authorization and API](../examples/templates/enterprise.md) · [Enterprise pilot guide](enterprise-guide.md)

### Verify and retain the archive

**Installation source** · The [dev.12 archive](https://yuhangwu97.github.io/dsh-app-sdk/downloads/yuhangwu97-dsh-app-sdk-0.1.0-dev.12.tgz) is a rolling build of `main`. Its contents can change at the same URL. Keep the original download, the [SHA256SUMS](https://yuhangwu97.github.io/dsh-app-sdk/downloads/SHA256SUMS) file, the generated SDK archive and the lockfile. The fixed [GitHub dev.11 release](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11) predates the enterprise workbench. Publication to the npm registry is awaiting authorization.

Download the archive and checksum file into the same directory. Replace the online install with the command below. Installation runs only if the digest matches. Once installed, continue with `npx --no-install dsh-app init enterprise my-service`.

```bash
shasum -a 256 -c SHA256SUMS && npm install --ignore-scripts ./yuhangwu97-dsh-app-sdk-0.1.0-dev.12.tgz
```

### Connect your own service

- `app.mjs` binds to `127.0.0.1` and maps the session token to one local operator. Before adding users, replace the session validator, tenant and operation grants, and document reader assignments.
- `business.mjs` includes opt-in examples for a read-only ticket API and a DSH plugin. Review the record grants, tool list and fields sent to the model.
- To develop from source, run `npm ci --ignore-scripts`, `npm run build` and `node dist/cli.js init enterprise my-service` in a checkout of `main`. Continue from `cd my-service` above.

## Start from a template

The four CLI templates below also work with the [fixed GitHub dev.11 release](distribution.md). Use a separate npm project. No model key is required. If you already have the rolling build installed, skip the first line.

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
