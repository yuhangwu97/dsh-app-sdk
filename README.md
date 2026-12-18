<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/"><img src="site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK · 基于 DeepSeek Harness 的开源 Agent SDK"></a>
</p>

<p align="center">
  <a href="README.en.md">English</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/"><strong>官网</strong></a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/docs/reference/">接口与方法</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/preview/plugins/">插件目录</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/preview/connect/">生成示例项目</a> ·
  <a href="README.zh-CN.md">中文开发指南</a> ·
  <a href="LICENSE">MIT</a>
</p>

**DSH App SDK** 是基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的开源 SDK。用它把业务 API、知识库和现有 DSH 插件接到同一个 Agent。例如，客服 Agent 可以查询订单、核对退货政策、调用计算器，再起草回复。

在 **Node.js** 服务里直接导入 SDK，或让 **Go、Python、Java** 服务[调用同一个网关](#四语言能力一览)。业务系统继续管理用户身份、数据权限和最终审批。

[复用 DSH 生态方案](https://yuhangwu97.github.io/dsh-app-sdk/docs/ecosystem/) · 项目技能、任务清单、热门插件与工作台用量

## 快速开始

### 发布一个企业应用

[下载企业工作空间 ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip)，解压后在项目目录中使用 Node.js 24.9+ 运行以下命令。

```sh
npm install --ignore-scripts
npm run studio -- --port 18874 --app-port 18875
```

打开 `http://127.0.0.1:18874/#market`，选择云帆科技管理员，安装「工单分流」。在画布里分别试运行「申请退款」和「查物流」，观察命中的路径。发布后，从「发布中心」打开员工页，使用演示成员提交工单。记下请求号，刷新控制台，在「运行调试」中回放本次路径。演示在本机模拟推理，不调用外部模型，退出进程后清空数据。

### 让应用自动运行

用同一个「会议纪要」应用走一遍下面的流程。安装时将应用 ID 设为 `summary`，发布后使用演示成员 `yan`。

1. 在[企业知识库](docs/vectors.zh-CN.md)保存一份制度，勾选管理员和员工。对同一问题比较关键词、向量和混合检索。正式流程需要在画布添加检索节点并选择企业知识库。
2. 打开员工页，选择「首层后暂停」。保留原输入、凭据与请求号，先查询进度，再[从断点恢复](docs/recovery.zh-CN.md)。在运行调试中核对复用的步骤。
3. 为该应用[创建定时任务](docs/schedules.zh-CN.md)，点击「立即运行」。复制请求号，到 [Webhook 集成](docs/webhooks.zh-CN.md) 刷新回执。看到 HTTP 204 后暂停演示任务。

本地向量使用词项哈希，Webhook 在进程内验签。接入外部语义模型、签名触发器与通知目标前，请按[部署指南](docs/studio-deploy.zh-CN.md)配置企业服务。

### 从一笔报销申请查到执行结果

1. 在应用市场安装「申请金额分流」，保留 ID `intake`。[在画布检查条件和异常分支](docs/flow-controls.zh-CN.md)，发布后进入[任务队列](docs/queue.zh-CN.md)。
2. 选择成员 `yan`，用不同任务 ID 分别提交 `{"amount":1800}`、`{}`、`{"amount":"待确认"}`，观察大额分支、人工复核和死信。打开[可观测性中心](docs/operations.zh-CN.md)，按应用筛选，点击失败请求号定位节点。
3. 需要给员工提供制度和单据查询时，可[导入 PDF、DOCX、XLSX 并查看分段变化](docs/library-import.zh-CN.md)，或在[连接器市场](docs/connector-market.zh-CN.md)批准「本机单据查询」，发布「单据状态查询」后输入 `A41`。

上述演示无需模型密钥。生产队列依赖共享存储、稳定密钥和业务幂等。结果未知的任务需先核对原流水。

### 按任务查找文档

| 任务 | 开发指南 |
| --- | --- |
| 编排应用 | [自由画布、分支、循环与子流程](docs/studio.zh-CN.md) · [多 Agent 分工与汇总](docs/runs.zh-CN.md) |
| 准备知识与工具 | [上传文档、预览分段、调试检索](docs/library.zh-CN.md) · [安装、升级和锁定插件](docs/extensions.zh-CN.md) |
| 复用模板 | [私有市场、JSON 导入导出与跨企业分发](docs/exchange.zh-CN.md) |
| 交付给员工 | [员工网页、API、门户嵌入、灰度与回滚](docs/publishing.zh-CN.md) |
| 员工单点登录 | [登记 OIDC 客户端、绑定成员和撤销会话](docs/sso.zh-CN.md) |
| 后端调用应用 | [签发、轮换和撤销限定成员与应用的 API Key](docs/api-keys.zh-CN.md) |
| 接入模型网关 | [配置 DeepSeek 或 OpenAI 兼容服务、并发限制和用量回执](docs/model-gateway.zh-CN.md) |
| 接入组织目录 | [PostgreSQL 开户、SSO 会话校验与组织目录](docs/onboarding.zh-CN.md) |
| 排查与核算 | [定位失败节点与耗时](docs/runs.zh-CN.md) · [切换模型、核对 Token 与预估费用](docs/model-center.zh-CN.md) |
| 管理企业 | [席位、应用数、预算上限与暂停恢复](docs/publishing.zh-CN.md#管理企业配额与暂停) |

需要持久化部署时，先退出占用默认端口的演示进程。按 [Docker 部署指南](docs/studio-deploy.zh-CN.md)在解压目录执行 `npm run setup` 配置环境，用 `npm run deploy` 启动。`npm run stop` 停止服务并保留数据。

![工单分流的条件路径和复核节点](docs/assets/studio-canvas.png)

### 启动企业知识工作台

用 `enterprise` 模板生成一个 Node.js 服务和基于 **DSH AppFrame 原生组件** 改造的工作台。默认只在本机检索手册，无需模型密钥。

**[直接下载工作空间 ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip)** · [SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip.sha256)。解压后按项目中的 README 启动，已包含可编辑的 React 前端、Node.js 网关和 SDK 归档。也可用下面的命令生成同一个项目。

准备 **Node.js 24.9+** 和 Bash。在空目录运行以下命令，已有 npm 项目可跳过第一行。用密码管理器生成独立的 64 位随机十六进制令牌，出现提示时粘贴并按回车，终端不会回显。

```bash
npm init -y
npm install --ignore-scripts https://yuhangwu97.github.io/dsh-app-sdk/downloads/yuhangwu97-dsh-app-sdk-0.1.0.tgz
npx --no-install dsh-app init enterprise my-service
cd my-service
npm install --ignore-scripts
(read -rs -p "Local workbench token: " token && DSH_SESSION_TOKEN="$token" npm start)
```

打开 [本机工作台](http://127.0.0.1:8787/)，输入同一个 `DSH_SESSION_TOKEN`，搜索“报销”。应看到“返程后 30 天内提交发票”。编辑 `handbook.md` 并重启即可换成自己的资料。

**开启问答与智能体**时，在服务端设置 `DSH_LIVE_MODEL=1` 并注入 `DEEPSEEK_API_KEY`，然后重启。模型调用可能产生费用，浏览器只需要会话令牌。

**安装来源** · 官网 [0.1.0 安装包](https://yuhangwu97.github.io/dsh-app-sdk/downloads/yuhangwu97-dsh-app-sdk-0.1.0.tgz) 随 `main` 滚动更新，同一地址的内容可能变化。请保留原始安装包、[SHA256SUMS](https://yuhangwu97.github.io/dsh-app-sdk/downloads/SHA256SUMS)、生成目录中的 SDK 归档和锁文件。[GitHub dev.11](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11) 是固定版本，不含企业工作台。npm 官方仓库发布仍待授权。

[接入工单 API 与 DSH 插件](examples/templates/enterprise.md) · [独立安装与校验](docs/quickstart.zh-CN.md) · [其他应用模板](README.zh-CN.md#从一个业务场景开始)

![企业知识工作台](https://yuhangwu97.github.io/dsh-app-sdk/assets/enterprise-workbench.png)

### 试用订单工具

在已安装 SDK 的目录运行 `npx --no-install dsh-app init support service-desk`，进入 `service-desk` 并执行 `npm install --ignore-scripts`，再运行 `npm start -- A41`。也可在单独项目中使用[固定版 dev.11 安装包](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz)。

**订单 A41 还剩 4 天可退。** 输出中的 `remaining` 为 `4`，`receipts` 包含 `return_window`。换成 `npm start -- B12` 看已过期的订单。DSH 和订单工具在本机执行。请保持 `USE_DEEPSEEK` 未设置，使用示例订单和脚本模型，无需 API 密钥。

打开生成的 [`app.mjs`](examples/templates/support.mjs)，把示例身份换成已验证的登录会话，把订单查询换成自己的 API。也可以从[知识助手、通用 Agent 或审批模板](README.zh-CN.md#从一个业务场景开始)开始。

## 复用 DSH 开源包

兼容的 DSH 插件可以直接加载。以社区计算器为例，在未注入会话令牌和模型密钥的独立环境中，进入示例项目并预览版本。

```sh
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --dry-run
```

> **先审核[插件源码及依赖](https://www.npmjs.com/package/dsh-calc-tool/v/0.1.0)。** 预览只解析来源。带 `--trust` 的安装、工具发现和调用都会执行第三方代码。请在隔离环境运行，限制文件和网络访问。

```sh
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --trust
npx --no-install dsh-app plugins tools
npx --no-install dsh-app plugins call calc '{"expression":"15 + 27 * sqrt(9)"}'
```

预期回执为 `15 + 27 * sqrt(9) = 96`。SDK 将版本和发现的工具写入 `plugins.json`。已有 [GitHub 插件](docs/community.md#install-from-github)可固定到提交，也能[加载本地包或官方 DSH 工具](docs/dsh.md#中文说明)。

<a id="10-秒看懂代码"></a>

### 让 Agent 使用这个插件

在上面的项目里把以下代码保存为 `calc.mjs`。确保清单中只有已审核的计算器。通过服务端环境变量提供密钥，再运行 `node calc.mjs`。这一步会调用 DeepSeek，可能产生费用。

```js
import { createAgent, loadPlugins } from '@yuhangwu97/dsh-app-sdk'

const apiKey = process.env.DEEPSEEK_API_KEY
if (!apiKey) throw new Error('请配置 DEEPSEEK_API_KEY')

const plugins = await loadPlugins(new URL('./plugins.json', import.meta.url))
const agent = createAgent({ model: { apiKey }, plugins })
const result = await agent.run('请用 calc 计算 15 + 27 * sqrt(9)', {
  tenant: 'demo', user: 'lin',
})
console.log(result.text, result.executedTools)
```

查看 `executedTools` 确认模型是否调用了 `calc`。接入企业服务时，宿主需根据已认证用户选择允许的插件。直接调用插件工具不会自动检查业务权限。[插件接入指南](docs/community.md#中文说明) · [OpenAI 兼容模型](docs/live-evaluation.md)

> **主分支新增** · [`loadApprovedPlugins` 示例](examples/approved-plugins.mjs)按批准的包版本与完整工具清单加载插件。官网 0.1.0 滚动构建包含该接口、多模块子路径和[运维探针](docs/observability.md)。固定版 dev.11 不含这些功能。

## 四语言能力一览

| 服务端技术栈 | 如何接入 | 示例 |
| --- | --- | --- |
| [TypeScript / Node.js 24.9+](docs/node-api.zh-CN.md) | 直接创建 Agent、定义工具或托管网关 | [订单查询与工具授权](examples/templates/support.mjs) |
| [Go 1.22+](clients/go/README.md) | 使用标准库客户端传递业务会话 | [客服服务](clients/go/examples/support/main.go) |
| [Python 3.10+](clients/python/README.md) | 通过 `Client` 查询知识和调用 Agent | [客服脚本](clients/python/examples/support.py) |
| [Java 17 / Spring Boot](clients/java/README.md) | 通过 Maven 客户端或 Starter 接入网关 | [Spring Boot 应用](clients/java/examples/support) |

网关由 Node.js 运行，保管模型密钥并检查租户授权。其他语言可使用 [HTTP 协议](docs/http.md#中文说明)或 [OpenAPI](docs/openapi.json)。SSE 提供处理状态、心跳和最终结果。可跨重启恢复的审批流程由宿主[单独编排](docs/durable.md)。[主分支客户端能力矩阵](docs/client-compatibility.md)

<a id="核心优势"></a>
<a id="核心架构边界"></a>

## 接入企业系统

| 要解决的问题 | 接入路径 |
| --- | --- |
| 如何让 Agent 只查自己的订单？ | [业务工具与授权](docs/node-api.zh-CN.md) · [多租户网关](docs/tenant-gateway.md) · [组织权限](docs/organization.md) |
| 如何复用现有知识库和操作手册？ | [Dify / RAGFlow](docs/rag.md) · [MCP](docs/mcp.md) · [Agent Skills](docs/skills.md) · [答案与引用核对](docs/answer-validation.md) |
| 审批后业务接口超时，如何确认是否已写入？ | [持久化工作流与下游回执](docs/durable.md#reconcile-an-uncertain-step) · [审计记录](docs/audit.md) |
| 上线前要验证什么？ | [安全边界](SECURITY.md) · [隔离部署](docs/enterprise.md) · [已有验证记录](docs/production-checks.md) · [目标环境验收](docs/production.md) |

<a id="深入文档导航"></a>

[架构设计](docs/architecture.md) · [原生 DSH 客户端](docs/dsh.md#native-client) · [开发插件](docs/plugin-development.md) · [贡献指南](CONTRIBUTING.md) · [变更日志](CHANGELOG.md) · [反馈问题](https://github.com/yuhangwu97/dsh-app-sdk/issues)
