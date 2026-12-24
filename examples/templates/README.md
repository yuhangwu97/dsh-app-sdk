# Start your application · 应用模板

In a generated directory, install dependencies with `npm install --ignore-scripts` and run `npm start`. Use the matching command for the template you generated. The scripts run offline by default. Use a supported Node.js version (`^24.22.3 || >=26.13.1` for the DSH 0.3 runtime, Node 25 unsupported; host mode supports Node.js 22+).

在新生成的目录执行 `npm install --ignore-scripts`并运行 `npm start`。根据创建的模板选择下列命令。默认离线运行，Node.js 需为 `^24.22.3 || >=26.13.1`（DSH 0.3 引擎范围；宿主模式支持 Node.js 22+）。

| Template | Command | Behavior |
| --- | --- | --- |
| hr, finance, inventory, procurement, sales, service | `npm start`, `npm start -- --reject`, `npm start -- --lost-reply` | Query, review and read a receipt for the selected domain. 六个独立业务模板，每个提供查询、审批和回执核对。 |
| **replenishment** (primary) | `npm start` | Start the stock replenishment example. 跨部门补货，更多参数见生成的 README。 |
| **procurement-feishu** (primary) | `npm start -- --memory` (offline demo; also `small`, `reject`, `pending`, `--help`), `npm start` (production: PostgreSQL + ERP + optional Feishu) | Procurement approval with ERP write + Feishu notifications. 离线演示：`buyer`/`finance` 审批 → 回执 `PO-Q-001`/`PO-Q-002`；生产默认要求 `DATABASE_URL`（PostgreSQL 保存检查点/回执，缺失即失败关闭；`--memory`/`--demo`/`PROCUREMENT_FEISHU_DEMO=1` 才用内存）、`PROCUREMENT_ERP_BASE_URL` + `PROCUREMENT_ERP_TOKEN`（缺失即失败关闭，不静默用示例 ERP）、可选 `FEISHU_WEBHOOK_URL`（+`FEISHU_WEBHOOK_SECRET`，尽力而为；离线为 dry-run 卡片预览）。含 `compose.yaml`/`db/init.sh`/`.env.example`；审计输出是本地摘要，不是签名审计日志，没有 lost-reply 模式。详见 [procurement-feishu 指南](procurement-feishu.md)、[ERP 30 分钟接入](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/erp-integration-30min.zh-CN.md)。 |
| office | `npm start` or `npm start -- --reject` | Run leave, budget and inventory queries and approve or decline a reservation. 查看假期、预算和库存，仓管审批预留申请。 |
| enterprise | `npm start` with `DSH_SESSION_TOKEN` | Local workbench and knowledge API. See the generated README for optional DeepSeek, business API and DSH plugins. 本机工作台与知识 API，模型和插件按需启用。 |
| web | `npm start` | Open the printed local URL for offline cited Q&A. 本地浏览器问答、引用与取消。 |
| **returns** (primary) | `npm start -- lost-reply` | Reconcile a lost response by receipt. 也可传 pending、approve 或 reject。 |
| general | `npm start` | Check capabilities with no model key. 启动 DSH 并列出当前插件、工具和技能。 |
| knowledge | `npm start -- 差旅报销` | Quote the best passage with its version. Set HANDBOOK to a local Markdown path to change the source. 替换 Markdown 手册后可以查询自己的资料。 |
| support | `npm start -- A41` or `npm start -- B12` | Look up an order, check eligibility and draft a reply. 订单分别在退货期内和期外。 |
| approval | `npm start`, `npm start -- approve`, `npm start -- reject` | Finance may approve up to CNY 1,000 and reject any amount. 超过 1,000 元的申请仅可驳回，只有批准后才会记账。 |

`dsh-app init approval <dir>` is a deprecated alias for `procurement-feishu` (generates procurement-feishu and prints a deprecated-alias warning); secondary templates emit a fixed stderr warning naming the primary three (`replenishment`, `procurement-feishu`, `returns`), primary templates are silent; `dsh-app init --help` / `dsh-app init <template> --help` list the primary three, `approval -> procurement-feishu` and the 21 other secondary names. `dsh-app init` accepts **25** names (10 base + 6 domain + 9 `pilot-*`); the three primary tiers are `replenishment`, `procurement-feishu` and `returns` (22 secondary; no deletion in 0.13.0) — see [template convergence](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/template-convergence.md). New guides: [ERP 30-minute integration](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/erp-integration-30min.zh-CN.md) · [audit report sample](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/audit-report-sample.md) · [design partners](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/design-partners.md).

The sample templates use synthetic users. The enterprise workbench requires a private local session token. No real money moves. Replace demo sessions with host authentication and memory stores with persistent, tenant-bound adapters before deployment. Keep approval decisions with authorized reviewers.

Knowledge and support use a scripted model by default. Only set USE_DEEPSEEK=1 with a server-side DEEPSEEK_API_KEY if you have approval to send the input and selected passages or tool results to the provider. Online runs may incur charges.

每次启动创建独立样例。上线前应替换身份校验和存储，使用独立的审核人身份，保留幂等键。只有在允许向服务商发送问题、命中的文档或工具结果时，才同时设置 USE_DEEPSEEK=1 和服务端 DEEPSEEK_API_KEY。在线调用可能产生费用。

## Office agent · 办公智能体

`app.mjs` is the application entry. `office-demo.mjs` supplies a local scripted model, synthetic sessions and a loopback business service. Replace the demo module with your server-side authentication, model, durable storage and [gateway bindings](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/business/). Never carry the automatic demo approval into a real deployment.

`app.mjs` 负责组装应用，`office-demo.mjs` 模拟现有业务系统和审批人。接入时用自己的模型、身份校验、持久化存储和[业务网关](https://yuhangwu97.github.io/dsh-app-sdk/docs/business/)替换演示模块。生产审批须由另一位有权用户明确决定。

## DSH runtime package · DSH 运行时包

DSH 模式的生成模板（`general`、`enterprise`）在 `package.json` 的 `optionalDependencies` 中声明 `@yuhangwu97/dsh-app-runtime-dsh`（当前 `0.13.0`，尚未发布；核心不再自带 `@deepseek-ai/*` 可选依赖）。启用 DSH 插件、技能或 DSH 模型前，请与 SDK 一并安装运行时包：`npm install --ignore-scripts @yuhangwu97/dsh-app-runtime-dsh@0.13.0`（发布前可使用本仓库 `dsh-runtime/` 打包的 tarball）。宿主/无 DSH 模式（如 `general` 不带 `DSH_PLUGIN_MANIFEST`/`DSH_APP_*` 的能力检查、`enterprise` 的本机工作台）无需安装运行时包；缺少运行时包的 DSH 模式会失败关闭并提示安装。其它宿主模板不声明该依赖。

The DSH-mode generated templates (`general`, `enterprise`) declare `@yuhangwu97/dsh-app-runtime-dsh` (`0.13.0`, not yet published) in `optionalDependencies`; the core no longer installs the optional `@deepseek-ai/*` packages. Install the runtime package beside the SDK before enabling DSH plugins, skills or DSH models: `npm install --ignore-scripts @yuhangwu97/dsh-app-runtime-dsh@0.13.0` (or use a local `dsh-runtime/` tarball before publication). Host/no-DSH paths (for example `general` capability checks without `DSH_PLUGIN_MANIFEST`/`DSH_APP_*`, and the `enterprise` local workbench) work without it; DSH mode without the package fails closed with an install hint. Host-only templates do not declare it.

## General agent · 通用 Agent

In the generated general project, run these commands after installing the SDK. The first two commands install and execute trusted plugin code. The last command requires a local compatible model service. Omit the question for a local capability check.

在通用项目中安装 SDK 后，先审查要运行的插件，再安装并检查。最后一行需要本机已启动兼容服务，去掉问题即可只检查能力。

```sh
npx --no-install dsh-app plugins install calculator
DSH_PLUGIN_MANIFEST=./plugins.json npm start
DSH_PLUGIN_MANIFEST=./plugins.json DSH_APP_BASE_URL=http://127.0.0.1:8080/v1 DSH_APP_MODEL=default_model npm start -- 'Calculate 157 * 263 using a tool'
```

Set `DSH_SKILL` to one reviewed SKILL.md file or its directory. For official DeepSeek, omit `DSH_APP_BASE_URL`, set `USE_DEEPSEEK=1` and provide `DEEPSEEK_API_KEY` in the server environment. For compatible endpoints, keep credentials in `DSH_APP_API_KEY`. Questions, enabled instructions and tool outputs can reach the selected provider. Calls may incur charges.

`DSH_SKILL` 指向可信 SKILL.md 或所在目录。官方 DeepSeek 模式要移除 `DSH_APP_BASE_URL`，设置 `USE_DEEPSEEK=1` 和服务端 `DEEPSEEK_API_KEY`。兼容服务使用独立的 `DSH_APP_API_KEY`。提问、技能正文和工具结果可能发给模型，在线调用可能产生费用。

Keep the included SDK archive. It matches this generated project. The released npm 0.1.0 predates the app and browser subpaths used here.

请保留脚手架内置的 SDK 压缩包。已发布的 npm 0.1.0 不含这里使用的应用和浏览器入口。
