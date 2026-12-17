<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/"><img src="site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK · 基于 DeepSeek Harness 的开源 Agent SDK"></a>
</p>

<p align="center">
  <a href="README.en.md">English</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/"><strong>官网</strong></a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/preview/plugins/">插件目录</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/preview/connect/">生成示例项目</a> ·
  <a href="README.zh-CN.md">中文开发指南</a> ·
  <a href="LICENSE">MIT</a>
</p>

**DSH App SDK** 是基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的开源 SDK。用它把业务 API、知识库和现有 DSH 插件接到同一个 Agent。例如，客服 Agent 可以查询订单、核对退货政策、调用计算器，再起草回复。

在 **Node.js** 服务里直接导入 SDK，或让 **Go、Python、Java** 服务[调用同一个网关](#四语言能力一览)。业务系统继续管理用户身份、数据权限和最终审批。

## 快速开始

用 **Node.js 24.9+** 和 npm，在空目录运行。已有 npm 项目可以只执行第二行来安装 SDK。当前安装源是 [GitHub 预览版 dev.11](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11)，npm 公共包尚未发布。[校验文件与安装说明](docs/distribution.md#中文说明)

```sh
npm init -y
npm install --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz
npx --no-install dsh-app init support service-desk
cd service-desk
npm install --ignore-scripts
npm start -- A41
```

**订单 A41 还剩 4 天可退。** 输出中的 `remaining` 为 `4`，`receipts` 包含 `return_window`。换成 `npm start -- B12` 看已过期的订单。DSH 和订单工具在本机执行。请保持 `USE_DEEPSEEK` 未设置，使用示例订单和脚本模型，无需 API 密钥。

打开生成的 [`app.mjs`](examples/templates/support.mjs)，把示例身份换成已验证的登录会话，把订单查询换成自己的 API。也可以从[知识助手、通用 Agent 或审批模板](README.zh-CN.md#从一个业务场景开始)开始。

## 复用 DSH 开源包

兼容的 DSH 插件可以直接加载。以社区计算器为例，可继续使用上面的示例项目，先预览版本。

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

> **主分支新增** · [`loadApprovedPlugins` 示例](examples/approved-plugins.mjs)按批准的包版本与完整工具清单加载插件。该接口、多模块子路径和[运维探针](docs/observability.md)需要从 `main` 构建，均未包含在上面的 dev.11 安装包中。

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
