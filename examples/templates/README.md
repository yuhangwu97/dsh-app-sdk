# Start your application · 应用模板

In a generated directory, install dependencies with `npm install --ignore-scripts` (or install directly from npm with `npm install @yuhangwu97/dsh-app-sdk`) and run `npm start`. Use the matching command for the template you generated. The scripts run offline by default. Use a supported Node.js version (24.9+).

在新生成的目录执行 `npm install --ignore-scripts`（或直接从 npm 安装 `npm install @yuhangwu97/dsh-app-sdk`）并运行 `npm start`。根据创建的模板选择下列命令。默认离线运行，Node.js 需为 24.9 或更高版本。

| Template | Command | Behavior |
| --- | --- | --- |
| enterprise | `npm start` with `DSH_SESSION_TOKEN` | Local workbench and knowledge API. See the generated README for optional DeepSeek, business API and DSH plugins. 本机工作台与知识 API，模型和插件按需启用。 |
| general | `npm start` | Check capabilities with no model key. 启动 DSH 并列出当前插件、工具和技能。 |
| knowledge | `npm start -- 差旅报销` | Quote the best passage with its version. Set HANDBOOK to a local Markdown path to change the source. 替换 Markdown 手册后可以查询自己的资料。 |
| support | `npm start -- A41` or `npm start -- B12` | Look up an order, check eligibility and draft a reply. 订单分别在退货期内和期外。 |
| approval | `npm start`, `npm start -- approve`, `npm start -- reject` | Finance may approve up to CNY 1,000 and reject any amount. 超过 1,000 元的申请仅可驳回，只有批准后才会记账。 |

The sample templates use synthetic users. The enterprise workbench requires a private local session token. No real money moves. Replace demo sessions with host authentication and memory stores with persistent, tenant-bound adapters before deployment. Keep approval decisions with authorized reviewers.

Knowledge and support use a scripted model by default. Only set USE_DEEPSEEK=1 with a server-side DEEPSEEK_API_KEY if you have approval to send the input and selected passages or tool results to the provider. Online runs may incur charges.

每次启动创建独立样例。上线前应替换身份校验和存储，使用独立的审核人身份，保留幂等键。只有在允许向服务商发送问题、命中的文档或工具结果时，才同时设置 USE_DEEPSEEK=1 和服务端 DEEPSEEK_API_KEY。在线调用可能产生费用。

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

Install or upgrade `@yuhangwu97/dsh-app-sdk` directly from npm (`npm install @yuhangwu97/dsh-app-sdk`). For offline or air-gapped environments, generated projects also include a local `dsh-app-sdk-*.tgz` runtime archive — verify its SHA-256 checksum and keep it with the project if installing from the local tarball.

可直接通过 npm 安装或升级 SDK（`npm install @yuhangwu97/dsh-app-sdk`）。在离线或内网环境下，生成的项目仍会附带本地 `dsh-app-sdk-*.tgz` 运行包；如需使用本地离线包，请核对 SHA-256 校验值并随项目保留。
