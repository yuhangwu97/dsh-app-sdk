<p align="center">
  <img src="docs/assets/cover.svg" width="100%" alt="DSH App SDK · 基于 DeepSeek Harness，支持 TypeScript、Go、Python 和 Java">
</p>

<h2 align="center">企业级 AI Agent 应用开发框架</h2>

<p align="center">
  <a href="README.md">English</a>　·　<strong>简体中文</strong>　·　<a href="docs/quickstart.zh-CN.md">快速开始</a>　·　<a href="docs/openapi.json">API</a>　·　<a href="docs/community.md#中文说明">社区插件</a>　·　<a href="https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.9">下载预览版</a>
</p>

**DSH App SDK** 基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)。在 TypeScript 中直接组合 Agent、知识库、工具和工作流，或让 Go、Python、Java 服务通过同一个网关调用。

已有 Dify、RAGFlow 或内部检索服务？保留现有索引。已有订单、工单和审批系统？通过业务 API 或 MCP 接入。团队可以把操作规范写成 `SKILL.md`，复用 DSH 开源插件，把登录和业务权限留在自己的系统里。

**独立社区项目**　[MIT 许可证](LICENSE)　·　[开发预览 0.1.0-dev.9](docs/distribution.md#中文说明)　·　[部署与隔离边界](docs/enterprise.md#中文说明)

## 先跑一个通用 Agent

使用 Node.js 24.9+。创建项目，搜索社区插件，预览将要安装的版本。全程无需模型密钥。

```sh
npm exec --yes --ignore-scripts --package=https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.9/yuhangwu97-dsh-app-sdk-0.1.0-dev.9.tgz -- dsh-app init general my-agent
cd my-agent
npm install --ignore-scripts
npx --no-install dsh-app plugins search dsh-calc-tool
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --dry-run
```

审查[插件和依赖](https://www.npmjs.com/package/dsh-calc-tool/v/0.1.0)后再运行以下命令。`--trust` 会在本机执行第三方代码。SDK 自动发现工具和参数，无需为这个插件编写适配器。

```sh
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --trust
npx --no-install dsh-app plugins tools
npx --no-install dsh-app plugins call calc '{"expression":"15 + 27 * sqrt(9)"}'
DSH_PLUGIN_MANIFEST=./plugins.json npm start
```

直接调用返回 `15 + 27 * sqrt(9) = 96`。启动 Agent 后，工具列表中会出现 `calc`。按[模板指南](examples/templates/README.md)接入模型，或在已有项目里[直接调用 SDK](docs/community.md#中文说明)。

## 接入已有系统

| 已有资产 | 接入方式 | 可验证的结果 |
| --- | --- | --- |
| Dify、RAGFlow、自建 RAG | [知识检索](docs/rag.md#中文说明) | 按权限读取已有数据集，保留文档、片段和内容版本 |
| 企业 API、MCP Server | [业务工具](docs/node-api.zh-CN.md) · [MCP](docs/mcp.md#中文说明) | 指定对模型可见的工具，调用前校验订单等业务权限 |
| 团队操作规范 | [Agent Skills](docs/skills.md#中文说明) | 先列出名称与简介，只加载选中技能的正文 |
| DSH 插件、原生工程 | [通用加载与原生入口](docs/dsh.md#中文说明) | 检查已安装包或本地插件，复杂配置可交给上游客户端 |
| 上线前的检索用例 | [知识库验收台](apps/knowledge-check/README.md) · [下载离线 HTML](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.9/knowledge-check.html) | 用同一份题单检查未命中、误召回和越权结果 |

[端到端接入示例](docs/integrations.md#中文说明)用 Dify 查询退货政策，按 Skill 指令通过 MCP 查签收天数，再调用 DSH 计算器。测试覆盖无权读取和查询中途撤权。Dify 和 RAGFlow 当前做了本地协议测试，接入真实部署后可运行 `npm run test:rag:live` 核对预期文档。

## 一笔退货咨询，需要哪些系统协作？

> **客户**　记住我的订单 A41。这个订单还能退几天？
>
> **客服草稿**　这笔订单已签收 3 天，按签收后 7 天内可退的规定，您还有 **4 天** 可以申请退货。<br>
> **依据**　退货政策 `returns#p1`，版本 `1`　·　**工具**　`lookup_order`、`evaluate_expression`

[完整示例](examples/service-team.mjs)把一次咨询拆成两个并行任务。知识助手检索客户有权查看的退货政策，物流助手调用订单系统核对签收时间，再通过 DSH 计算器插件算出剩余天数。工作流汇总答案和引用，生成供客服审核的草稿。

在 Node.js 24.9+ 环境中运行下面的命令。示例使用合成订单和脚本模型，无需 API Key。DSH、业务工具、插件和工作流都会实际执行。

```sh
git clone --branch v0.1.0-dev.9 https://github.com/yuhangwu97/dsh-app-sdk.git
cd dsh-app-sdk
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node examples/service-team.mjs
```

终端会显示两个并行任务的执行时间、重试次数和引用来源。想直接创建新项目，选择下方的[应用模板](#从一个业务场景开始)。

## 一套运行时，接入四种语言

![TypeScript 直接调用 SDK，Go、Python 和 Java 经 HTTP 网关接入。宿主控制身份和权限，DeepSeek Harness 执行模型和工具调用。](docs/assets/architecture-zh.png)

企业服务负责验证登录身份和业务权限。Node.js 宿主管理模型密钥、插件和知识来源。Go、Python 和 Java 可以使用已有业务会话调用同一个网关，客户端无需保存模型密钥。

| 技术栈 | 可以直接做什么 | 接入文档 |
| --- | --- | --- |
| **TypeScript** | 注册业务工具、管理知识库、定义 DAG 与可恢复审批流程 | [Node.js SDK](docs/node-api.zh-CN.md) |
| **Go** | 用类型化步骤和条件分支编排流程，写入文档，通过 Context 取消调用 | [Go SDK](clients/go/README.md) · [工作流](clients/go/examples/workflow/main.go) |
| **Python** | 编写知识同步和检索流程，通过 SSE 接收进度 | [Python SDK](clients/python/README.md) · [工作流](clients/python/examples/workflow.py) |
| **Java 17** | 通过 Spring Boot Starter 注入网关，按请求绑定用户会话 | [Java SDK](clients/java/README.md) · [Spring 示例](clients/java/examples/support) |
| **其他语言** | 基于 HTTP 协议接入已有服务 | [OpenAPI 3.1](docs/openapi.json) · [接口约定](docs/http.md#中文说明) |

Go 和 Python 的流程在调用方进程执行。跨进程审批与恢复由服务端工作流负责。Java 当前支持六个同步 JSON 接口。知识写入默认关闭，启用后仍由服务端指定租户、来源和读者。

## 从一个业务场景开始

在上面构建好的仓库中执行一条命令，即可生成独立项目。模板默认离线运行。

| 应用 | 创建命令 | 改造入口 |
| --- | --- | --- |
| **通用 Agent** | `node dist/cli.js init general my-agent` | 选择插件、Skill 和模型，保留自己的业务入口 |
| **企业知识助手** | `node dist/cli.js init knowledge handbook` | 用自己的 Markdown 手册替换样例，核对答案和引用版本 |
| **智能客服** | `node dist/cli.js init support service-desk` | 将订单查询工具接到已有 API，由业务代码判定退货资格 |
| **审批助手** | `node dist/cli.js init approval expenses` | 接入申请人和审批人的登录身份，只在批准后记账 |

以知识助手为例，进入项目后查询差旅报销规定。

```sh
cd handbook
npm install --ignore-scripts
npm start -- 差旅报销
```

[独立安装与模板指南](docs/quickstart.zh-CN.md)　·　[替换自己的资料](examples/templates/README.md)　·　[审批通过后发布知识](examples/policy-review.mjs)

## 复用 DeepSeek Harness 插件

**搜索 npm 包和 GitHub 仓库，安装后直接调用。** SDK 自动识别工具，保存精确版本或提交号。团队成员拿到项目清单后，可用 `plugins restore --trust` 恢复已审查的社区插件。也支持使用企业内部 DSH 索引。

[![中英文离线插件目录，可按来源、分类和验证状态筛选并复制命令](docs/assets/plugins-zh.png)](docs/community.md#中文说明)

| 这版验证了什么 | 结果 |
| --- | --- |
| [社区目录](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)快照 | 15,522 条可搜索，15,322 条有安装命令。收录和生成命令均不代表兼容性认证 |
| [社区插件调用](examples/community.mjs) | 3 个 npm 插件和 1 个 GitHub 插件安装、清理后恢复，发现 7 个工具，核对 4 个真实调用结果 |
| [SDK 内置目录](docs/plugin-catalog.md#项目接入) | 6 款固定版本分别通过单独和组合测试 |

[社区接入指南](docs/community.md#中文说明)　·　[下载离线市场](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.9/plugin-directory.html)　·　[社区调用记录](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.9/community-checks.json)　·　[内置插件报告](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.9/compatibility.json)　·　[开发插件](docs/plugin-development.md#中文说明)

## 深入集成

| 业务问题 | 相关能力 |
| --- | --- |
| 制度修订后，如何让员工查到有权查看的新版本？ | [导入企业资料](docs/documents.md#中文指南) · [增量同步](docs/sync.md) · [混合检索与评测](docs/retrieval.md) |
| 如何把复杂任务交给多个 Agent？ | [会话记忆](docs/memory.md#中文指南) · [专家委派](docs/agent-team.md#中文说明) · [并行编排](docs/dag.md#中文说明) |
| 审批过程中服务重启，如何接着执行？ | [持久化工作流](docs/durable.md) · [PostgreSQL 存储](docs/postgres.md#接入指南) |
| 如何控制访问范围和模型用量？ | [多租户网关](docs/tenant-gateway.md#租户网关) · [跨进程配额](docs/quota.md) · [调用追踪](docs/model-usage.md) |

## 验证与部署边界

本地 Qwen3 已验证跨租户问答、文档更新和权限撤销。官方 DeepSeek 付费接口仍待实测。已配置服务端密钥时，可用 `npm run test:official` 运行合成数据测试，调用可能产生费用。[模型验证记录](docs/live-evaluation.md)

两个独立容器已通过同名文档、跨租户拒绝、令牌轮换和引用核对。测试使用无外网环境和脚本模型。面向互不信任的客户部署前，仍需验证用户级鉴权、网络出口、插件隔离和数据恢复。[隔离测试与部署说明](docs/enterprise.md#中文说明)

当前通过 GitHub 预览包和 Go 版本标签分发，尚未上架 npm、PyPI 或 Maven Central。
