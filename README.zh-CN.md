# DSH App SDK 中文开发指南

[在线开发预览](https://yuhangwu97.github.io/dsh-app-sdk/preview/) · [技术文章](https://yuhangwu97.github.io/dsh-app-sdk/articles/) · [项目首页](README.md) · [English](README.en.md) · [快速开始](docs/quickstart.zh-CN.md) · [SDK 下载](docs/distribution.md#中文说明)

从现有服务接入时，先根据技术栈选择调用方式，再按[企业接入指南](https://yuhangwu97.github.io/dsh-app-sdk/docs/enterprise-guide/)核对权限和恢复流程。希望独立运行的团队可以直接[生成应用模板](#从一个业务场景开始)。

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

## 接入已有系统

**[企业管理控制台](docs/console.md)** · **[六项生产验收](docs/production.md)**

**[GitHub 预览版 v0.1.0-dev.11](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11)** · [Node.js 安装包](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz) · [SHA-256](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/SHA256SUMS) · npm 待发布。

使用 Node.js 24.9+，在新目录运行以下命令即可启动演示。要生成运行包，可在停止演示后执行 `npm pack`。

```sh
git clone https://github.com/yuhangwu97/dsh-app-sdk.git
cd dsh-app-sdk
git switch --detach v0.1.0-dev.11
npm ci --ignore-scripts
npm run build
node dist/cli.js console --demo
```

也可以在自己的业务项目中直接安装 GitHub 预览包并启动。[版本说明](docs/distribution.md#中文说明)

```sh
npm install --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz
npx --no-install dsh-app doctor
npx --no-install dsh-app console --demo
```

打开终端给出的本机地址。用演示账号管理成员、设置应用预算、处理审批、查看审计和导入报告。按 Ctrl+C 停止演示。运行 `npx --no-install dsh-app verify --production --output production-01` 查看还缺哪些证据。无配置时六项均为待验，退出码为 1。

[企业验收中心](https://yuhangwu97.github.io/dsh-app-sdk/preview/acceptance/) · [行业试点与连接器](https://yuhangwu97.github.io/dsh-app-sdk/preview/pilots/) · [知识验收实验室](https://yuhangwu97.github.io/dsh-app-sdk/preview/quality/)

以下命令依次生成 JSON 与独立 HTML 报告、运行九个行业的只读用例、创建财务试点项目。若在已构建的源码仓库中运行，将 `npx --no-install dsh-app` 换成 `node dist/cli.js`。

```sh
npx --no-install dsh-app verify --enterprise --output checks-01 --json
npx --no-install dsh-app pilot --json
npx --no-install dsh-app init pilot-finance ./expense-pilot
```

本地检查使用合成数据。未配置的六项目标环境检查保留为待验。[严格验收](docs/verification.md#中文指南) · [组织权限](docs/organization.md) · [连接器](docs/connectors.md) · [审计](docs/audit.md) · [预算和路由](docs/budget.md) · [知识治理](docs/governance.md)

| 已有资产 | 接入方式 | 可验证的结果 |
| --- | --- | --- |
| Dify、RAGFlow、自建 RAG | [知识检索](docs/rag.md#中文说明) | 按权限读取已有数据集，保留文档、片段和内容版本 |
| 企业 API、MCP Server | [业务工具](docs/node-api.zh-CN.md) · [MCP](docs/mcp.md#中文说明) | 指定对模型可见的工具，调用前校验订单等业务权限 |
| 团队操作规范 | [Agent Skills](docs/skills.md#中文说明) | 先列出名称与简介，只加载选中技能的正文 |
| DSH 插件、原生工程 | [通用加载与原生入口](docs/dsh.md#中文说明) | 检查已安装包或本地插件，复杂配置可交给上游客户端 |
| 上线前的检索用例 | [知识库验收台](apps/knowledge-check/README.md) · [下载离线 HTML](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/knowledge-check.html) | 用同一份题单检查未命中、误召回和越权结果 |

[端到端接入示例](docs/integrations.md#中文说明)用 Dify 查询退货政策，按 Skill 指令通过 MCP 查签收天数，再调用 DSH 计算器。测试覆盖无权读取和查询中途撤权。Dify 和 RAGFlow 当前做了本地协议测试，接入真实部署后可运行 `npm run test:rag:live` 核对预期文档。


## 从一个业务场景开始

在安装了 **0.1.0-dev.11** 的项目中选择一条创建命令。模板默认离线运行。复制生成的项目时请保留随附的运行包。旧版 dev.10 不包含操作授权、答案校验和写入对账。

| 应用 | 创建命令 | 改造入口 |
| --- | --- | --- |
| **通用 Agent** | `npx --no-install dsh-app init general my-agent` | 选择插件、Skill 和模型，保留自己的业务入口 |
| **企业知识助手** | `npx --no-install dsh-app init knowledge handbook` | 用自己的 Markdown 手册替换样例，核对答案和引用版本 |
| **智能客服** | `npx --no-install dsh-app init support service-desk` | 将订单查询工具接到已有 API，由业务代码判定退货资格 |
| **审批助手** | `npx --no-install dsh-app init approval expenses` | 接入申请人和审批人的登录身份，只在批准后记账 |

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

[社区接入指南](docs/community.md#中文说明)　·　[下载离线市场](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/plugin-directory.html)　·　[2026-12-13 社区调用记录](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/community-checks.json)　·　[内置插件报告](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/compatibility.json)　·　[开发插件](docs/plugin-development.md#中文说明)

## 深入集成

| 业务问题 | 相关能力 |
| --- | --- |
| 制度修订后，如何让员工查到有权查看的新版本？ | [导入企业资料](docs/documents.md#中文指南) · [增量同步](docs/sync.md) · [混合检索与评测](docs/retrieval.md) |
| 报销制度引用正确，如何发现结论算错了？ | [校验实付金额与报销上限](docs/answer-validation.md#中文说明) · [运行示例](examples/expense-policy.mjs) |
| 如何把复杂任务交给多个 Agent？ | [会话记忆](docs/memory.md#中文指南) · [专家委派](docs/agent-team.md#中文说明) · [并行编排](docs/dag.md#中文说明) |
| 审批过程中服务重启，如何接着执行？ | [持久化工作流](docs/durable.md) · [PostgreSQL 存储](docs/postgres.md#接入指南) |
| 审批后调用超时或批量同步中断，如何避免重复写入？ | [核对下游回执](docs/durable.md#reconcile-an-uncertain-step) · [按批次查询和恢复](docs/sync.md#按批次查询和恢复) |
| 如何控制访问范围和模型用量？ | [多租户网关](docs/tenant-gateway.md#租户网关) · [跨进程配额](docs/quota.md) · [调用追踪](docs/model-usage.md) |

## 验证与部署边界

[提交 26422d4 的验证记录](https://github.com/yuhangwu97/dsh-app-sdk/blob/26422d49ebd9fd980c0d54ed944ac5b20a9128b2/docs/validation/2026-12-16-enterprise.json)中，核心测试 297 项、PostgreSQL 测试 28 项全部通过。[OAuth 示例](https://github.com/yuhangwu97/dsh-app-sdk/blob/26422d49ebd9fd980c0d54ed944ac5b20a9128b2/docs/enterprise-identity.md#中文接入)用本地授权服务器签发服务令牌，在内存知识库和 PostgreSQL 上验证了令牌撤销、移除组织成员和检索中途撤权。组织目录使用模拟数据，员工单点登录和真实目录仍需单独验收。

另一次双网关检查使用角色令牌，在 360 秒内核对 5,368 次授权读取，拒绝 270 次跨租户读取。该结果仅覆盖单机短时低负载运行。

本地 Qwen3 已验证跨租户问答、文档更新和权限撤销。官方 DeepSeek 付费接口仍待实测。已配置服务端密钥时，可用 `npm run test:official` 运行合成数据测试，调用可能产生费用。[模型验证记录](docs/live-evaluation.md) · [负载与恢复实测](docs/production-checks.md)

两个独立容器已通过同名文档、跨租户拒绝、令牌轮换和引用核对。测试使用无外网环境和脚本模型。面向互不信任的客户部署前，仍需验证用户级鉴权、网络出口、插件隔离和数据恢复。[隔离测试与部署说明](docs/enterprise.md#中文说明)

[安装与版本说明](docs/distribution.md#中文说明)分别列出 Node.js SDK 的安装方式、GitHub dev.11 预览文件和 Go 模块标签。Python 和 Java 仍使用 GitHub 文件或源码构建。
