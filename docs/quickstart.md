# Integration quickstart

Use the `0.14.0` release (all six npm packages are live: `@yuhangwu97/dsh-app-sdk`, [`@yuhangwu97/dsh-app-client`](light-client.en.md), [`@yuhangwu97/dsh-app-runtime-dsh`](distribution.md), [`@yuhangwu97/dsh-app-guardrails`](guardrails-package.md), [`@yuhangwu97/dsh-app-studio`](studio-package.md), and [`@yuhangwu97/dsh-app-plugin-kit`](plugin-kit.md)). The core SDK stays lightweight on Node.js 22+, with opt-in DSH runtime packaging, a standalone framework-agnostic write-guardrail kernel, and primary business templates (`replenishment`, `procurement-feishu`, `returns`); see [0.14.0 feature notes](unreleased.md) and [CHANGELOG](../CHANGELOG.md).

<a id="try-v070-with-npm"></a>
## Install the SDK with npm

To connect an existing gateway, install the standalone browser/fetch client directly from npm (`npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-client@0.14.0`) and follow the [client guide](light-client.en.md). The commands below install the core SDK on the server; add `@yuhangwu97/dsh-app-runtime-dsh@0.14.0` when using DSH runtime mode or DSH plugins, and add `@yuhangwu97/dsh-app-studio@0.14.0` as shown in [distribution](distribution.md) for the console or enterprise checks.

Use **Node.js 22+** in an existing npm project (DSH-backed mode requires **Node.js `^24.22.3 || >=26.13.1`**, recommended). In an empty directory, run `npm init -y` first.

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.14.0
npx --no-install dsh-app dev
```

Open the printed loopback URL and click **运行应用** to inspect the tool call, policy citation and reply for order A41. The demo uses synthetic data and a host scripted model without a key. Press Ctrl+C to stop. To [inspect your own app](dev-tools.en.md), pass a trusted local module.

Generate one of the primary `0.14.0` templates (`procurement-feishu`, `replenishment`, or `returns`; secondary templates such as `office` and `enterprise` still generate for compatibility). The generated project includes synthetic auth, approvals, and receipt reconciliation:

```sh
npx --no-install dsh-app init procurement-feishu erp-approval
cd erp-approval
npm install --ignore-scripts
npm start
```

| Next step | Where to start |
| --- | --- |
| Look up an order, cite a policy and return typed fields | [createApp and app.generate](composed-app.en.md), with optional [OpenAPI tools](openapi-tools.en.md) and [write approval](tool-approval.en.md) |
| Reuse extensions | [loadExtensions](app-extensions.en.md) loads Skills, reviewed plugins and business tools at startup |
| Guard writes in Vercel AI SDK, LangGraph, or MCP | Install standalone `@yuhangwu97/dsh-app-guardrails@0.14.0`; see [Guardrails package](guardrails-package.md) |
| Embed chat in an existing page | [React and Vue components](chat-ui.en.md) share the [HTTP/SSE client](composed-app.en.md#createclient) |
| Run work in the background and recover after restart | Configure `scheduler` on [createAppTasks](app-worker.en.md), persist jobs and reconcile delivery receipts |
| Test offline or record model steps | [scripted, `cassetteModel` and `expectToolCall`](testing.md); run `dsh-app test [pattern] [--json]` |
| Handle typed failures | [Errors and `DshError`](errors.md) |
| Assess readiness | Compare [context budgets and evaluations](app-production.en.md), then review [load measurements](app-load.en.md) and [live model answers](app-live.en.md) separately |

Existing `mode` applications and manually claimed tasks keep their APIs. Go and Python clients share the [HTTP v1 contract](client-compatibility.md). See [distribution](distribution.md) for installation by language.

**Upgrading from an older 0.12.x release?** Run `dsh-app migrate [dir] [--write] [--await]` to update root imports to subpath barrels and `await createApp(...)`; see [Migrating from 0.12 to 1.0](migration-0.12-to-1.0.md) and [Migrating from 0.12 to 0.13](migration-0.12-to-0.13.md).

## Run the order assistant from source

Use Node.js `^24.22.3 || >=26.13.1` in a checkout of `main` or the [`v0.14.0` tag](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.14.0) (DSH-backed mode requires the DSH Node range; host-mode core SDK supports Node.js 22+). The example uses synthetic data and a local scripted response. It needs no model key, database or Docker.

```sh
npm ci --ignore-scripts
npm run build
node examples/composed.mjs --structured
```

To collect a reason, review the request and recover a receipt, run `node examples/refund/server.mjs` after building. Open the [local refund page](http://127.0.0.1:4321/) and follow the [refund walkthrough](refund.en.md) to simulate a lost response.

The structured example above returns `{ eligible: true, daysLeft: 4 }` and a citation to `returns#p1`. Replace `--structured` with `--browser` to see the same order through the local HTTP/SSE client.

To use this build in another service, run `npm pack --ignore-scripts` at the SDK root and install the resulting archive from the service with `npm install /absolute/path/to/package.tgz`. Record the Git commit since a source build can share a version number with a release.

Start with [composition](composed-app.en.md), then choose a method from the [application methods](reference.md#typescript-application-methods). For a single operation, keep the [explicit mode](app.md). The workbench and pinned packages below have their own versions.

**Prefer a workbench?** Start a local workbench, find the expense deadline and replace the sample handbook. No model key, database or Docker required. Already have a Node.js project? [Choose your integration](#choose-your-integration).

## Create an enterprise workbench

Use **Node.js `^24.22.3 || >=26.13.1`** (required for the DSH-backed workbench demo; the core SDK supports Node.js 22+), npm and about 1 GB of free space. Run `node -v` and `npm -v` in the terminal you plan to use. The first install needs registry access.

1. [Download the workspace ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip) and extract it. Look for the directory containing `app.mjs`, `handbook.md` and `package.json`.
2. Open a terminal there and install dependencies. The ZIP includes the compiled frontend and local SDK archive. Keep `dsh-app-sdk-*.tgz` in place and skip the CLI generation step.

```sh
npm install --ignore-scripts
```

### Set the session token and start

Generate **64 random hexadecimal characters** with your password manager. Save the token for the browser. Run one of the following commands, paste the token at the hidden prompt and press Enter. Never enter your model key here.

**Bash or zsh on macOS and Linux**

```bash
(
  printf 'Local workbench token: '
  IFS= read -rs token || exit 1
  printf '\n'
  DSH_SESSION_TOKEN="$token" npm start
)
```

**PowerShell 7.1+ on Windows**. Use a fresh terminal. This removes the variable on exit.

```powershell
& {
  $env:DSH_SESSION_TOKEN = Read-Host "Local workbench token" -MaskInput
  try { npm.cmd start } finally { Remove-Item Env:DSH_SESSION_TOKEN }
}
```

Keep the terminal open when it prints `http://127.0.0.1:8787 · local search`. Press Ctrl+C to stop. Repeat the startup command to restart.

### Find the first source

1. Type `http://127.0.0.1:8787/` into the address bar on the same machine. Use the printed port if you changed it.
2. Select **连接工作台** (Connect), enter the same token and select **连接**. The top button changes to **断开连接** (Disconnect). The knowledge panel under **工作上下文 → 知识库** lists six chapters.
3. Keep **知识检索** (Search) selected and send **expenses**. Find “Submit receipts within 30 days of returning.” Select **来源 · handbook#p1** to read the source and expand **引用版本** to inspect its revision. A drawer opens on narrow screens.

You have verified local authentication, retrieval and source display. Q&A and agent runs are locked by default. Reloading or disconnecting clears this tab’s history.

## Replace the sample handbook

Stop the service. Append this public example to `handbook.md` next to `app.mjs` and save the file.

```markdown
# Visitor registration

Visitors register at the first-floor reception desk with their booking number.
```

Restart, refresh the browser, connect again and search for **registration**. The presence of “first-floor reception desk” in the results confirms the in-memory index has changed. Give each section a level-one heading and a body. The sidebar preview is limited to 24 chapters and 32 KiB. Search can retrieve content beyond this preview.

### Connect your own service

| Goal | Where to edit |
| --- | --- |
| Change branding, shortcuts or side panels | Change the name in `web/workbench.jsx` and edit the icons, tasks and theme in `web/workspace.jsx` and `web/theme.css`. [Rebuild the UI](workspace.md) and restart |
| Customize conversations and results | Edit `web/workbench.jsx`. Keep citations and access failure handling |
| Add ticket lookup or a calculator plugin | Review ticket grants, tool names and pins in `business.mjs`. See [business connectors](connectors.md) |
| Replace sign-in and reader access | Update `authenticate`, tenant configuration and document readers in `app.mjs`. Scope the chapters and text returned by `/session` to each user |

The example maps one token to a local operator who can read the entire handbook. Keep the service private and implement [identity and operation grants](enterprise-identity.md) before onboarding real employees.

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| Install reports `ENOENT` or a missing TGZ | Restore the original SDK archive next to `package.json`. Run install from that directory |
| `Set DSH_SESSION_TOKEN` | Repeat the hidden prompt command. Enter 64 hex characters without quotes or spaces |
| `EADDRINUSE` | Run `export PORT=8788` or `$env:PORT = '8788'` in PowerShell before starting. Open the updated URL |
| Page unreachable or HTTP 403 | Type the printed address directly on the host computer. Keep `127.0.0.1` and its port. The server rejects `localhost` |
| Sign-in denied | Use the token supplied at startup. If lost, restart with a new one |
| Old handbook still appears | Edit the file next to `app.mjs`, restart, reconnect and search for a short keyword from the heading |

## Choose your integration

The following paths are alternatives to the ZIP. Already running the workbench? [Explore business examples](#build-a-workflow).

### TypeScript

Install `@yuhangwu97/dsh-app-sdk@0.14.0` directly from [npm](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.14.0) in an existing npm project. In a fresh directory run `npm init -y` first. Offline archives and checksums are listed in [distribution](distribution.md).

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.14.0
```

For in-process search, save the following as `demo.mjs`. Running `node demo.mjs` should print the seven-day return policy. [Node.js API](node-api.md)

```js
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { syncKnowledge } from '@yuhangwu97/dsh-app-sdk/knowledge'

const index = markdownKnowledge()
await syncKnowledge(index, {
  tenant: 'shop',
  source: 'help-center',
  changes: [{ op: 'upsert', id: 'returns', markdown: 'Returns within 7 days of delivery.' }]
})
const hits = await index.search('returns', { tenant: 'shop', user: 'lin' })
console.log(hits[0].text)
```

### Verify and retain the archive

If you download the workspace ZIP or an offline TGZ instead of installing from npm, compare the [ZIP checksum](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip.sha256) or [TGZ checksum](https://yuhangwu97.github.io/dsh-app-sdk/downloads/SHA256SUMS) before installation and keep the original download, [source commit](https://yuhangwu97.github.io/dsh-app-sdk/downloads/SOURCE_COMMIT) and generated `package-lock.json`. See [version management](distribution.md).

## Start from a template

Install the core SDK and [`@yuhangwu97/dsh-app-studio`](studio-package.md) directly from npm in the parent project, then use the CLI to create an enterprise workbench. Choose a directory that does not yet exist.

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.14.0 @yuhangwu97/dsh-app-studio@0.14.0
npx --no-install dsh-app init enterprise my-service
cd my-service
npm install --ignore-scripts
```

From `my-service`, [set the session token and start](#set-the-session-token-and-start). For new projects prefer primary templates (`replenishment`, `procurement-feishu`, `returns`), or choose `general`, `knowledge`, `support` or `approval` in a new folder. [Template guide](../examples/templates/README.md) · [Template convergence](template-convergence.md)

### Try a return request without an API key

With the `support` template, install dependencies in the generated project and run `npm start -- A41`. Expect **4 days remaining**. Try `B12` for an expired order. [Multi-agent version](../examples/service-team.mjs)

### Go and Python

The local workbench enables `POST /v1/search` by default. Send `{"query":"expenses"}` with `Content-Type: application/json` and `Authorization: Bearer <session token>`. The response array contains `text`, `id` and `revision` for each passage. Continue with [Go](../clients/go/README.md) (in-process or gateway), [Python](../clients/python/README.md) (in-process or gateway), or [HTTP](http.md).

### Publish knowledge from a service

The template syncs the handbook on startup. Authorize writes separately for continuous updates. See [incremental sync](sync.md) and [deployment boundaries](enterprise.md).

### Browse plugins

Review package provenance, versions and tools in the [community plugin guide](community.md). Invoke approved tools in an isolated worker.

## Build a workflow

- Connect knowledge sources with [Dify / RAGFlow](rag.md) or [document imports](documents.md), then [evaluate retrieval](retrieval.md).
- Coordinate [parallel steps](dag.md), [human approvals](checkpoint.md) and [recovery](durable.md).
- Plan an [enterprise pilot](enterprise-guide.md), configure the [tenant gateway](tenant-gateway.md) and [track usage](model-usage.md).

### Test with a live model

After getting approval to send questions, documents and tool results to the model provider, configure `DSH_LIVE_MODEL=1` and `DEEPSEEK_API_KEY` on the server. Restart and reconnect. Select **知识问答** (Q&A), ask “When are travel expense receipts due?” and compare the answer with its citations. Model calls may incur charges. Keep the model key on the server. [Model evaluation](live-evaluation.md)
