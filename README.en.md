<p align="center">
  <img src="docs/assets/cover.svg" width="100%" alt="DSH App SDK · Built on DeepSeek Harness for TypeScript, Go, Python and Java">
</p>

<h2 align="center">A framework for enterprise AI agents</h2>

<p align="center">
  <a href="README.md">中文</a> · <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/">Home</a> · <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/docs/quickstart/">Docs</a> · <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/docs/enterprise-guide/">Enterprise guide</a> · <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/articles/">Articles</a> · <a href="https://yuhangwu97.github.io/dsh-app-sdk/en/preview/">Preview ↗</a>
</p>

**DSH App SDK** brings [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) into your existing application. Agents can look up policies, call business APIs and request approval. Your service decides what the current user can see and which actions need human review.

- **Keep your knowledge base.** Search Dify, RAGFlow or an internal index and retain source IDs and document revisions.
- **Use your existing stack.** Embed the SDK in TypeScript or share one gateway across Go, Python and Java services.
- **Reuse DSH plugins.** Search npm and GitHub, pin a release and discover its tool schemas. Compatible plugins need no custom adapter.

**Try online**　[Plugin starters](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/connect/)　·　[Workflow builder](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/workflow/)　·　[App templates](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/templates/)　·　[Batch checks](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/compatibility/)　·　[Private deployment](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/deploy/)

## Can I still return order A41?

A support rep needs a deadline and a policy they can check. The workflow retrieves the policy while a delivery specialist checks the customer's order and calls a calculator plugin. The final step combines both results into a cited draft.

<a href="examples/service-team.mjs">
  <picture>
    <source media="(max-width: 600px)" srcset="docs/assets/returns-en-mobile.svg">
    <img width="100%" alt="Support workflow with parallel policy retrieval and order lookup, a calculation and the cited response" src="docs/assets/returns-en.svg">
  </picture>
</a>

**[GitHub preview v0.1.0-dev.11](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11)** · [Node.js archive](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz) · [SHA-256](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/SHA256SUMS) · npm publication pending.

Run this example from the pinned source with **Node.js 24.9+**. No model key is required. The order is synthetic and the model is scripted. DSH, retrieval, the business tool, plugins and workflow run locally.

```sh
git clone https://github.com/yuhangwu97/dsh-app-sdk.git
cd dsh-app-sdk
git switch --detach v0.1.0-dev.11
npm ci --ignore-scripts
npm run demo:support
```

Look for **4 days left**, a citation to `returns#p1` revision `1`, and the timing, attempt count and status of each step.

[Read the source](examples/service-team.mjs)　·　[Connect your own services](docs/integrations.md)　·　[Install in an existing app](docs/distribution.md)

## Express the workflow in code

This excerpt from the [support example](examples/service-team.mjs) uses a session from the host application. The gateway validates that session. The draft waits for both branches.

```ts
const flow = dag({ concurrency: 2 })
  .node('policy', [], ({ signal }) =>
    gateway.ask(session, 'returns', 'How long is the return window?', signal))
  .node('delivery', [], ({ signal }) =>
    gateway.chat(session, thread, 'How long do I have left?', signal))
  .node('draft', ['policy', 'delivery'], ({ deps }) => ({
    text: deps.policy.answer + ' ' + deps.delivery.text,
    citations: deps.policy.citations,
  }))
```

| Build | Connect | Starter |
| --- | --- | --- |
| Knowledge assistant | [Dify, RAGFlow](docs/rag.md) or [local files](docs/documents.md) with per-user retrieval and citations | [knowledge](examples/templates/knowledge.mjs) |
| Customer support | [Order API](docs/node-api.md), [MCP tools](docs/mcp.md) and a [returns Skill](examples/skills/returns/SKILL.md) | [support](examples/templates/support.mjs) |
| Approval assistant | [Human review](docs/checkpoint.md) and [resumable workflows](docs/durable.md) before recording a decision | [approval](examples/templates/approval.mjs) |
| Custom agent | Your [model](docs/live-evaluation.md), [Skills](docs/skills.md) and [DSH extensions](docs/community.md) | [general](examples/templates/general.mjs) |

From the built checkout, run `node dist/cli.js init knowledge handbook` to create a standalone assistant. Substitute another template and directory to change the application. [Run a template →](examples/templates/README.md)

## Connect an enterprise service

Install the GitHub archive directly in your project and start the console.

```sh
npm install --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz
npx --no-install dsh-app doctor
npx --no-install dsh-app console --demo
```

[Installation details](docs/distribution.md) cover local archives and the command to use after npm publication. This version supports operation grants, answer validation and write recovery. [Enterprise guide](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/enterprise-guide/)

**[Enterprise console](docs/console.md)** · **[Six production checks](docs/production.md)**

Open the printed loopback URL. Manage members, budgets and approvals, review events and import reports using synthetic data. Stop with Ctrl+C. Run `npx --no-install dsh-app verify --production --output production-01` to see missing evidence. With no configuration, all six targets remain pending and the command exits with code 1.

[Enterprise checks](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/acceptance/) · [Industry pilots and connectors](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/pilots/) · [Knowledge test lab](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/quality/)

Generate JSON and standalone HTML in a new directory, exercise nine read-only pilot scenarios or scaffold a finance project. In a built checkout, replace `npx --no-install dsh-app` with `node dist/cli.js`.

```sh
npx --no-install dsh-app verify --enterprise --output checks-01 --json
npx --no-install dsh-app pilot --json
npx --no-install dsh-app init pilot-finance ./expense-pilot
```

Local checks use synthetic data. All six unconfigured target checks remain pending. [Strict checks](docs/verification.md) · [Organization policy](docs/organization.md) · [Connectors](docs/connectors.md) · [Audit](docs/audit.md) · [Budgets](docs/budget.md) · [Knowledge governance](docs/governance.md)

| Business question | Where to start |
| --- | --- |
| Can support staff look up policies without editing them? | Map the session to a tenant and user in the [tenant gateway](docs/tenant-gateway.md#recheck-operation-grants). Allow `search` and deny `sync`. |
| What if the citation is right but the reimbursement is wrong? | [Check the answer against the claim](docs/answer-validation.md). The example rejects a reimbursement of 400 yuan for a 350-yuan stay even though the policy allows up to 400. |
| What if an approved request times out or a document import stops? | Check [downstream receipts](docs/durable.md#reconcile-an-uncertain-step) or [batch progress](docs/sync.md#query-and-resume-a-server-side-batch). Resolve uncertain writes before resuming unfinished work. |

## Find a plugin and call its tools

Download the calculator starter for [Go](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/connect/?client=go#dsh-calc-tool%400.1.0) · [Python](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/connect/?client=python#dsh-calc-tool%400.1.0) · [Java](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/connect/?client=java#dsh-calc-tool%400.1.0) · [Node.js](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/connect/?client=node#dsh-calc-tool%400.1.0). Each project uses Node.js 24.9+ to run DSH locally. Install the selected language toolchain, extract the ZIP and review the plugin source, dependencies and inputs. Run `npm run quickstart -- --trust --call` to install, discover the tools and compare the answer with `96`. Inspect the [local report](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/compatibility/) in your browser.

From an [existing SDK project](docs/distribution.md), search the community feeds and preview the pinned package.

```sh
npx --no-install dsh-app plugins search dsh-calc-tool
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --dry-run
```

Review [the package and dependencies](https://www.npmjs.com/package/dsh-calc-tool/v/0.1.0) first. `--trust` runs third-party code. The call below returns `15 + 27 * sqrt(9) = 96` without a model key.

```sh
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --trust
npx --no-install dsh-app plugins tools
npx --no-install dsh-app plugins call calc '{"expression":"15 + 27 * sqrt(9)"}'
```

Share the reviewed `plugins.json` and run `plugins restore --trust` to reinstall the same npm versions or GitHub commits. Community packages have their own dependency trees. The application's dependencies and lockfile stay unchanged.

[Offline directory](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/plugin-directory.html)　·　[GitHub and private indexes](docs/community.md)　·　[Node.js API](docs/community.md#embed-in-a-nodejs-application)

<details>
<summary><strong>View the market and test coverage</strong> · 15,522 searchable community records</summary>

![Offline market with source, category and compatibility filters](docs/assets/plugins-en.png)

The [Awesome DSH Plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) snapshot has 15,322 records with install commands and 200 for browsing only. A listing cannot establish compatibility or safety.

- [Community results from 2026-12-13](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/community-checks.json) cover three npm packages and one GitHub repository. We cleared the installation, restored all four, discovered seven tools and checked four real calls.
- [Bundled catalog results](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/compatibility.json) cover six exact versions, independently and together. See the [native DSH client](docs/dsh.md) for plugins that require custom services or desktop hooks.

</details>

## Test a workflow before rollout

| Goal | How to check |
| --- | --- |
| [Export a workflow](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/workflow/) | Run the graph and choose Node.js, Go, Python or Java. Extract the ZIP and run `npm run quickstart`. Each client uses the local Node.js 24.9+ SDK. |
| [Check multiple plugins](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/compatibility/) | Download the check project, run `npm ci --ignore-scripts` and preview with `npm start`. Review every pin before executing third-party code. [SDK and CLI on main](docs/community.md) · [CI workflow](.github/workflows/plugin-batch.yml) |
| [Deploy privately](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/deploy/) | Start a two-tenant Docker Compose pilot. Test separate credentials, read-only access and retrieval of different content with the same ID. [Runbook](docs/enterprise.md) |

Use commit `26422d4` to run the [OAuth example](https://github.com/yuhangwu97/dsh-app-sdk/blob/26422d49ebd9fd980c0d54ed944ac5b20a9128b2/docs/enterprise-identity.md). It tests revocation during retrieval with a local authorization server and a simulated directory. [Recorded results](https://github.com/yuhangwu97/dsh-app-sdk/blob/26422d49ebd9fd980c0d54ed944ac5b20a9128b2/docs/validation/2026-12-16-enterprise.json) show 297 core and 28 PostgreSQL tests passed. In a separate 360-second low-load check with role tokens, two gateways rejected 270 cross-tenant reads.

## Choose your language

| Integration | Entry point |
| --- | --- |
| [TypeScript / Node.js](docs/node-api.md) | Create agents, connect retrieval, register tools and compose workflows in process |
| [Go](clients/go/README.md) · [Python](clients/python/README.md) | Conditional workflows, document writes and SSE progress. [Go example](clients/go/examples/workflow/main.go) · [Python example](clients/python/examples/workflow.py) |
| [Java 17 / Spring Boot](clients/java/README.md) | Inject a gateway client and pass sessions per request. [Spring example](clients/java/examples/support) |
| [HTTP / OpenAPI](docs/openapi.json) | Call the [HTTP gateway](docs/http.md) and keep model credentials on the server |

**Independent project · [MIT](LICENSE) · [Download the preview](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/#downloads)**

Employee SSO, live Dify and RAGFlow deployments and the paid DeepSeek API still need testing. Verify tenant and plugin isolation, recovery and sustained load on your infrastructure before connecting customer data. [Evaluation](docs/live-evaluation.md) · [Load and recovery results](docs/production-checks.md) · [Deployment guide](docs/enterprise.md) · [Report an issue](https://github.com/yuhangwu97/dsh-app-sdk/issues)
