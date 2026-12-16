<p align="center">
  <img src="docs/assets/cover.svg" width="100%" alt="DSH App SDK · 基于 DeepSeek Harness，支持 TypeScript、Go、Python 和 Java">
</p>

<h2 align="center">企业级 AI Agent 应用开发框架</h2>

<p align="center">
  <a href="README.en.md">English</a> · <a href="https://yuhangwu97.github.io/dsh-app-sdk/">官网</a> · <a href="https://yuhangwu97.github.io/dsh-app-sdk/docs/quickstart/">文档</a> · <a href="https://yuhangwu97.github.io/dsh-app-sdk/docs/enterprise-guide/">企业接入</a> · <a href="https://yuhangwu97.github.io/dsh-app-sdk/articles/">技术文章</a> · <a href="https://yuhangwu97.github.io/dsh-app-sdk/preview/">开发预览 ↗</a>
</p>

**DSH App SDK** 把 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 接进你已有的业务系统。让 Agent 用员工或客户的身份查资料、调接口、发起审批。哪些数据可见、哪些操作要人确认，仍由你的应用决定。

- **已有知识库**　直接检索 Dify、RAGFlow 或内部索引，保留文档来源和版本。
- **已有业务服务**　用 TypeScript 嵌入 SDK，或从 Go、Python、Java 调用同一个网关。
- **已有 DSH 插件**　搜索 npm 和 GitHub，锁定版本后自动发现工具和参数。兼容的插件无需逐个适配。

**在线体验**　[多语言插件示例](https://yuhangwu97.github.io/dsh-app-sdk/preview/connect/)　·　[工作流导出](https://yuhangwu97.github.io/dsh-app-sdk/preview/workflow/)　·　[企业应用模板](https://yuhangwu97.github.io/dsh-app-sdk/preview/templates/)　·　[批量测插件](https://yuhangwu97.github.io/dsh-app-sdk/preview/compatibility/)　·　[私有化部署](https://yuhangwu97.github.io/dsh-app-sdk/preview/deploy/)

## 从一个售后问题开始

> 客户问「订单 A41 还能退货吗？」客服需要一条可以核对的答复，附上退货期限和政策原文出处。

<a href="examples/service-team.mjs">
  <picture>
    <source media="(max-width: 600px)" srcset="docs/assets/returns-zh-mobile.svg">
    <img width="100%" alt="订单 A41 的客服工作流。并行检索退货政策、查询订单并用插件计算剩余天数，汇总成带引用的草稿。" src="docs/assets/returns-zh.svg">
  </picture>
</a>

**[GitHub 预览版 v0.1.0-dev.11](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11)** · [Node.js 安装包](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz) · [SHA-256](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/SHA256SUMS) · npm 待发布。

使用 **Node.js 24.9+** 从以下固定提交运行示例，无需模型密钥。示例用合成订单和脚本模型，DSH、检索、业务工具、插件和工作流都在本机运行。

```sh
git clone https://github.com/yuhangwu97/dsh-app-sdk.git
cd dsh-app-sdk
git switch --detach v0.1.0-dev.11
npm ci --ignore-scripts
npm run demo:support
```

运行后会看到剩余 **4 天**、引用 `returns#p1` 第 1 版，以及每一步的耗时、尝试次数和执行状态。

[查看工作流源码](examples/service-team.mjs)　·　[替换成自己的订单接口和知识库](docs/integrations.md#中文说明)　·　[在已有项目安装 SDK](docs/distribution.md#中文说明)

## 把业务逻辑留在自己的代码里

下面是[售后示例](examples/service-team.mjs)里的编排方式。`session` 来自业务登录，`gateway` 负责核验身份。政策查询和订单处理可以并行，两个结果齐备后才生成草稿。

```ts
const flow = dag({ concurrency: 2 })
  .node('policy', [], ({ signal }) =>
    gateway.ask(session, 'returns', '退货期限是多久？', signal))
  .node('delivery', [], ({ signal }) =>
    gateway.chat(session, thread, '这笔订单还剩几天？', signal))
  .node('draft', ['policy', 'delivery'], ({ deps }) => ({
    text: deps.policy.answer + ' ' + deps.delivery.text,
    citations: deps.policy.citations,
  }))
```

| 要做的应用 | 先接入什么 | 可以直接改的模板 |
| --- | --- | --- |
| 企业知识助手 | [Dify、RAGFlow](docs/rag.md#中文说明) 或 [本地文档](docs/documents.md#中文指南)，按用户权限检索并引用原文 | [knowledge](examples/templates/knowledge.mjs) |
| 智能客服 | [订单 API](docs/node-api.zh-CN.md)、[MCP 工具](docs/mcp.md#中文说明) 和 [客服 Skill](examples/skills/returns/SKILL.md) | [support](examples/templates/support.mjs) |
| 审批助手 | [人工审批](docs/checkpoint.md) 和 [可恢复工作流](docs/durable.md)，批准后才执行业务写入 | [approval](examples/templates/approval.mjs) |
| 自定义 Agent | [模型](docs/live-evaluation.md)、[Skills](docs/skills.md#中文说明) 和 [DSH 插件](docs/community.md#中文说明) | [general](examples/templates/general.mjs) |

在已构建的仓库中执行 `node dist/cli.js init knowledge handbook` 生成独立知识助手。其他模板只需换掉模板名和目录名。[运行模板 →](examples/templates/README.md)

## 接入企业系统

在业务项目目录中直接安装 GitHub 预览包并启动控制台。

```sh
npm install --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz
npx --no-install dsh-app doctor
npx --no-install dsh-app console --demo
```

[安装与版本说明](docs/distribution.md#中文说明)列出了本地安装步骤和发布后的 npm 命令。本版支持操作授权、答案校验和写入恢复。[企业接入指南](https://yuhangwu97.github.io/dsh-app-sdk/docs/enterprise-guide/)

**[企业管理控制台](docs/console.md)** · **[六项生产验收](docs/production.md)**

打开终端给出的本机地址。用演示账号管理成员、设置应用预算、处理审批、查看审计和导入报告。按 Ctrl+C 停止演示。运行 `npx --no-install dsh-app verify --production --output production-01` 查看还缺哪些证据。无配置时六项均为待验，退出码为 1。

[企业验收中心](https://yuhangwu97.github.io/dsh-app-sdk/preview/acceptance/) · [行业试点与连接器](https://yuhangwu97.github.io/dsh-app-sdk/preview/pilots/) · [知识验收实验室](https://yuhangwu97.github.io/dsh-app-sdk/preview/quality/)

以下命令依次生成 JSON 与独立 HTML 报告、运行九个行业的只读用例、创建财务试点项目。若在已构建的源码仓库中运行，将 `npx --no-install dsh-app` 换成 `node dist/cli.js`。

```sh
npx --no-install dsh-app verify --enterprise --output checks-01 --json
npx --no-install dsh-app pilot --json
npx --no-install dsh-app init pilot-finance ./expense-pilot
```

本地检查使用合成数据。未配置的六项目标环境检查保留为待验。[严格验收](docs/verification.md#中文指南) · [组织权限](docs/organization.md) · [连接器](docs/connectors.md) · [审计](docs/audit.md) · [预算和路由](docs/budget.md) · [知识治理](docs/governance.md)

| 业务问题 | 接入方式 |
| --- | --- |
| 如何让客服只能查阅制度，不能修改？ | 在[租户网关](docs/tenant-gateway.md#租户网关)按业务会话识别租户和用户，允许 `search`，拒绝 `sync`。 |
| 引用的制度正确，报销金额却算错了？ | 用[业务规则](docs/answer-validation.md#中文说明)核对结论。示例中住宿上限 400 元，实付 350 元，回答 400 元会被拦截。 |
| 审批后接口超时，或批量同步中断了？ | 先查[下游回执](docs/durable.md#reconcile-an-uncertain-step)或[批次进度](docs/sync.md#按批次查询和恢复)，核对后只继续未完成的步骤。 |

## 搜到插件，直接调用

下载计算器示例项目　[Go](https://yuhangwu97.github.io/dsh-app-sdk/preview/connect/?client=go#dsh-calc-tool%400.1.0) · [Python](https://yuhangwu97.github.io/dsh-app-sdk/preview/connect/?client=python#dsh-calc-tool%400.1.0) · [Java](https://yuhangwu97.github.io/dsh-app-sdk/preview/connect/?client=java#dsh-calc-tool%400.1.0) · [Node.js](https://yuhangwu97.github.io/dsh-app-sdk/preview/connect/?client=node#dsh-calc-tool%400.1.0)。解压后用本机 Node.js 24.9+ 运行 DSH，并安装所选语言的工具链。核对插件源码、依赖和参数后，执行 `npm run quickstart -- --trust --call`。项目会安装插件、发现工具，核对计算结果是否为 `96`，并生成[本地检测报告](https://yuhangwu97.github.io/dsh-app-sdk/preview/compatibility/)。

在[已安装 SDK 的项目](docs/distribution.md#中文说明)里试一次。搜索在本地匹配关键词，预演会列出准备安装的版本。

```sh
npx --no-install dsh-app plugins search dsh-calc-tool
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --dry-run
```

审查[源码和依赖](https://www.npmjs.com/package/dsh-calc-tool/v/0.1.0)后再继续。`--trust` 会执行第三方代码。下方直接调用返回 `15 + 27 * sqrt(9) = 96`，无需模型密钥。

```sh
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --trust
npx --no-install dsh-app plugins tools
npx --no-install dsh-app plugins call calc '{"expression":"15 + 27 * sqrt(9)"}'
```

安装记录保存在 `plugins.json`。同事拿到清单后可审查并执行 `plugins restore --trust`，恢复相同的 npm 版本或 GitHub 提交。插件依赖单独存放，保留业务项目的依赖和锁文件。

[下载离线插件市场](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/plugin-directory.html)　·　[GitHub 仓库安装与内网索引](docs/community.md#中文说明)　·　[用代码调用](docs/community.md#embed-in-a-nodejs-application)

<details>
<summary><strong>查看离线市场和实测范围</strong>　15,522 条社区记录可搜索</summary>

![离线市场支持按来源、分类和验证结果筛选，查看版本和复制安装命令](docs/assets/plugins-zh.png)

本版 [Awesome DSH Plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 快照有 15,322 条记录可生成接入命令，另有 200 条仅供浏览。收录不代表兼容或安全认证。

- [2026-12-13 社区调用记录](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/community-checks.json)覆盖 3 个 npm 插件和 1 个 GitHub 插件。清理并恢复后发现 7 个工具，核对了 4 次真实调用。
- [内置目录报告](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/compatibility.json)覆盖 6 款固定版本的单独和组合测试。需要编译、桌面界面或特殊服务的插件可参考[原生 DSH 接入](docs/dsh.md#中文说明)。

</details>

## 上线前，先在本机跑通

| 要验证什么 | 如何操作 |
| --- | --- |
| [工作流能否复用](https://yuhangwu97.github.io/dsh-app-sdk/preview/workflow/) | 试跑后选择 Node.js、Go、Python 或 Java，解压执行 `npm run quickstart`。四种项目共用本机 Node.js 24.9+ SDK。 |
| [插件结果是否符合预期](https://yuhangwu97.github.io/dsh-app-sdk/preview/compatibility/) | 选择插件或编辑清单，下载后执行 `npm ci --ignore-scripts` 和 `npm start` 预演。审查固定版本后再运行第三方代码。[main 分支 SDK 与 CLI](docs/community.md#中文说明) · [CI 检测](.github/workflows/plugin-batch.yml) |
| [租户数据是否隔离](https://yuhangwu97.github.io/dsh-app-sdk/preview/deploy/) | 用 Docker Compose 启动双租户试点，验证同编号文档隔离、跨租户拒绝与只读权限。[部署手册](docs/enterprise.md#中文说明) |

要复现 [OAuth 接入示例](https://github.com/yuhangwu97/dsh-app-sdk/blob/26422d49ebd9fd980c0d54ed944ac5b20a9128b2/docs/enterprise-identity.md#中文接入)，请使用提交 `26422d4`。示例通过本地授权服务器和模拟组织目录验证检索中途撤权。[本轮验证记录](https://github.com/yuhangwu97/dsh-app-sdk/blob/26422d49ebd9fd980c0d54ed944ac5b20a9128b2/docs/validation/2026-12-16-enterprise.json)中，297 项核心测试、28 项 PostgreSQL 测试全部通过。另用角色令牌在双网关上低负载运行 360 秒，拒绝 270 次跨租户读取。

## 选择你的技术栈

| 接入方式 | 开发入口 |
| --- | --- |
| [TypeScript / Node.js](docs/node-api.zh-CN.md) | 直接创建 Agent，组合检索、工具、插件和工作流 |
| [Go](clients/go/README.md) · [Python](clients/python/README.md) | 编写条件工作流、写入知识库、接收 SSE 进度。查看 [Go 示例](clients/go/examples/workflow/main.go) 和 [Python 示例](clients/python/examples/workflow.py) |
| [Java 17 / Spring Boot](clients/java/README.md) | 用 Starter 注入网关客户端，按请求传入业务会话。[Spring 示例](clients/java/examples/support) |
| [HTTP / OpenAPI](docs/openapi.json) | 从其他语言调用 [HTTP 网关](docs/http.md#中文说明)，模型密钥保留在服务端 |

**独立开源项目 · [MIT](LICENSE) · [下载开发预览版](https://yuhangwu97.github.io/dsh-app-sdk/preview/#downloads)**

员工单点登录、真实 Dify 与 RAGFlow 服务、DeepSeek 付费接口仍待联调。接入客户数据前，请在目标环境验证租户与插件隔离、恢复流程和持续负载。[模型实测](docs/live-evaluation.md) · [负载与恢复实测](docs/production-checks.md) · [企业部署指南](docs/enterprise.md#中文说明) · [反馈问题](https://github.com/yuhangwu97/dsh-app-sdk/issues)
