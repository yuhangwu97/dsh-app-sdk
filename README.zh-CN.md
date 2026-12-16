<p align="center">
  <img src="docs/assets/cover.svg" width="100%" alt="DSH App SDK 中文开发指南">
</p>

<h1 align="center">DSH App SDK 中文开发指南</h1>

<p align="center">
  <a href="README.md">项目首页</a> ·
  <a href="README.en.md">English</a> ·
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/preview/">在线开发预览</a> ·
  <a href="docs/quickstart.zh-CN.md">快速开始</a> ·
  <a href="docs/architecture.md">架构与 ADR</a> ·
  <a href="SECURITY.md">安全模型</a> ·
  <a href="docs/observability.md">可观测性</a> ·
  <a href="docs/distribution.md#中文说明">SDK 下载</a>
</p>

---

从现有业务服务接入时，先按技术栈选定调用方式，再对照 [企业接入指南](https://yuhangwu97.github.io/dsh-app-sdk/docs/enterprise-guide/) 与 [安全策略](SECURITY.md) 核对权限边界与恢复流程。希望快速独立运行的团队可以直接跳转至 [从一个业务场景开始](#从一个业务场景开始)。

## 零信任运行时与多语言接入

<p align="center">
  <img src="docs/assets/security-boundary.svg" width="100%" alt="DSH App SDK 宿主安全边界、隔离子进程运行时与多语言网关">
</p>

企业服务负责验证登录身份与业务权限；Node.js 宿主统一管理模型密钥、插件清单与知识来源，并通过回环代理与隔离子进程（默认禁用 `persistent-bash`、`persistent-pwsh`、`tool-fs` 等内置工具）通信。Go、Python 与 Java 客户端仅携带业务会话访问网关，无需保存模型密钥。

| 技术栈 | 可以直接做什么 | 接入文档与示例 |
| --- | --- | --- |
| **TypeScript / Node.js** | 注册宿主鉴权工具、管理知识库、编排 DAG 与持久化审批流 | [Node.js SDK](docs/node-api.zh-CN.md) · [15 行快速示例](README.md#30-秒体验核心差异) |
| **Go** | 用类型化步骤和条件分支编排流程、写入文档、通过 `context` 取消调用与接收 SSE | [Go SDK](clients/go/README.md) · [工作流示例](clients/go/examples/workflow/main.go) |
| **Python** | 编写知识同步与权限检索流程，通过 SSE 接收流式进度 | [Python SDK](clients/python/README.md) · [工作流示例](clients/python/examples/workflow.py) |
| **Java 17 / Spring Boot** | 通过 Spring Boot Starter 注入网关客户端，按请求绑定用户会话 | [Java SDK](clients/java/README.md) · [Spring 示例](clients/java/examples/support) |
| **其他语言（HTTP）** | 基于 OpenAPI 3.1 接入已有服务与运维探针（`/healthz`、`/readyz`、`/metrics`） | [OpenAPI 3.1](docs/openapi.json) · [接口约定](docs/http.md#中文说明) · [可观测性](docs/observability.md) |

> **说明**：Go 和 Python 工作流在调用方进程执行，跨进程审批与恢复由服务端持久化工作流负责；Java 当前覆盖六个同步 JSON 接口；知识写入默认关闭，启用后仍由服务端强制指定租户、来源与读者范围。

## 5 层严格单向架构

<p align="center">
  <img src="docs/assets/layers-architecture.svg" width="100%" alt="DSH App SDK 5 层严格单向架构：97 个模块、441 条依赖、0 循环依赖">
</p>

源码严格划分为 `L0 contracts` → `L1 runtime` → `L2 orchestration / knowledge / connectors` → `L3 governance / gateway` → `L4 tooling` 五个层级（97 模块、441 条内部依赖、0 循环依赖），由 `npm run check:layers` 在每次 CI 中强制验证。详见 [架构规范与 ADR](docs/architecture.md) · [贡献指南](CONTRIBUTING.md)。

## 接入已有系统与启动控制台

**[GitHub 预览版 v0.1.0-dev.11](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11)** · [Node.js 安装包](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz) · [SHA-256](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/SHA256SUMS) · npm 待发布。

使用 **Node.js 24.9+**，在源码仓库中构建并启动控制台演示（如需生成本地安装包，停止后运行 `npm pack`）：

```sh
git clone https://github.com/yuhangwu97/dsh-app-sdk.git
cd dsh-app-sdk
git switch --detach v0.1.0-dev.11
npm ci --ignore-scripts
npm run build
node dist/cli.js console --demo
```

或在现有业务项目中直接安装 GitHub 预览包（[安装与版本说明](docs/distribution.md#中文说明)）：

```sh
npm install --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz
npx --no-install dsh-app doctor
npx --no-install dsh-app console --demo
```

打开终端打印的本机地址，使用演示账号管理成员、配置应用预算、处理审批、查看审计日志与导入报告（按 `Ctrl+C` 停止）。执行以下命令跑通离线验收报告、九行业试点或六项生产证据检查（在已构建源码仓库中将 `npx --no-install dsh-app` 替换为 `node dist/cli.js`）：

```sh
npx --no-install dsh-app verify --enterprise --output checks-01 --json
npx --no-install dsh-app verify --production --output production-01   # 未配置真实环境时六项均为待验，退出码 1
npx --no-install dsh-app pilot --json
npx --no-install dsh-app init pilot-finance ./expense-pilot
```

**[企业管理控制台](docs/console.md)** · **[六项生产验收](docs/production.md)** · [企业验收中心](https://yuhangwu97.github.io/dsh-app-sdk/preview/acceptance/) · [行业试点与连接器](https://yuhangwu97.github.io/dsh-app-sdk/preview/pilots/) · [知识验收实验室](https://yuhangwu97.github.io/dsh-app-sdk/preview/quality/) · [严格验收](docs/verification.md#中文指南) · [组织权限](docs/organization.md) · [连接器](docs/connectors.md) · [审计](docs/audit.md) · [预算和路由](docs/budget.md) · [知识治理](docs/governance.md)

| 已有资产 | 接入方式 | 可验证的结果 |
| --- | --- | --- |
| Dify、RAGFlow、自建 RAG | [知识检索](docs/rag.md#中文说明) | 按权限读取已有数据集，保留文档、片段与内容版本 |
| 企业 API、MCP Server | [业务工具](docs/node-api.zh-CN.md) · [MCP](docs/mcp.md#中文说明) | 显式声明对模型可见的工具，调用前校验业务权限并裁剪敏感输出 |
| 团队操作规范 | [Agent Skills](docs/skills.md#中文说明) | 先列出名称与简介，仅加载宿主选中的技能正文，不额外授权限 |
| DSH 插件、原生工程 | [通用加载与原生入口](docs/dsh.md#中文说明) | 校验工具清单与版本锁定，复杂配置可交给上游原生客户端 |
| 上线前检索题单 | [知识库验收台](apps/knowledge-check/README.md) · [离线 HTML](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/knowledge-check.html) | 用统一题单核对未命中、误召回与越权结果 |

[端到端接入示例](docs/integrations.md#中文说明) 串联了 Dify 退货政策查询、Skill 指导下的 MCP 签收天数查询与 DSH 计算器插件，并覆盖无权读取与查询中途撤权测试。Dify 与 RAGFlow 当前通过本地协议测试；接入真实服务后请运行 `npm run test:rag:live` 验证预期文档。

## 从一个业务场景开始

在安装了 **0.1.0-dev.11** 的项目中选择任意模板创建独立应用（模板默认离线运行；复制项目时请保留随附运行包；旧版 `dev.10` 不包含操作授权、答案校验与写入对账）：

| 应用模板 | 创建命令 | 改造入口 |
| --- | --- | --- |
| **通用 Agent** | `npx --no-install dsh-app init general my-agent` | 选择插件、Skill 和模型，保留自己的业务入口 |
| **企业知识助手** | `npx --no-install dsh-app init knowledge handbook` | 替换为企业 Markdown 手册，核对答案与引用版本 |
| **智能客服** | `npx --no-install dsh-app init support service-desk` | 将订单工具接入已有 API，由宿主业务代码判定资格 |
| **审批助手** | `npx --no-install dsh-app init approval expenses` | 接入申请人与审批人登录身份，仅在批准并对账后记账 |

以知识助手为例，进入生成目录并查询差旅报销规定：

```sh
cd handbook
npm install --ignore-scripts
npm start -- 差旅报销
```

[独立安装与模板指南](docs/quickstart.zh-CN.md) · [替换自己的资料](examples/templates/README.md) · [审批通过后发布知识](examples/policy-review.mjs)

## 复用 DeepSeek Harness 插件

搜索 npm 包与 GitHub 仓库，锁定版本或提交号至 `plugins.json`。团队成员审查清单后可执行 `plugins restore --trust` 恢复一致版本；插件拥有独立依赖树，不污染业务项目锁文件，亦支持企业内网 DSH 索引。

[![中英文离线插件目录，可按来源、分类和验证状态筛选并复制命令](docs/assets/plugins-zh.png)](docs/community.md#中文说明)

| 本版实测范围 | 结果 |
| --- | --- |
| [社区目录](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 快照 | 15,522 条可检索，15,322 条可生成安装命令（收录不代表兼容或安全认证） |
| [社区插件调用](examples/community.mjs) | 3 个 npm 插件 + 1 个 GitHub 插件完成安装、清理与恢复，发现 7 个工具，核对 4 次真实调用 |
| [SDK 内置目录](docs/plugin-catalog.md#项目接入) | 6 款固定版本分别通过单独与组合测试 |

[社区接入指南](docs/community.md#中文说明) · [下载离线市场](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/plugin-directory.html) · [2026-12-13 社区调用记录](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/community-checks.json) · [内置插件报告](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/compatibility.json) · [开发插件](docs/plugin-development.md#中文说明)

## 深入集成速查

| 业务问题 | 相关能力与文档 |
| --- | --- |
| 制度修订后，如何让员工只查到有权查看的新版本？ | [导入企业资料](docs/documents.md#中文指南) · [增量同步](docs/sync.md) · [混合检索与评测](docs/retrieval.md) |
| 报销制度引用正确，如何发现金额结论算错了？ | [校验实付金额与报销上限](docs/answer-validation.md#中文说明) · [运行示例](examples/expense-policy.mjs) |
| 如何把复杂任务拆给多个 Agent 并行处理？ | [会话记忆](docs/memory.md#中文指南) · [专家委派](docs/agent-team.md#中文说明) · [DAG 并行编排](docs/dag.md#中文说明) |
| 审批等待期间服务重启，如何无缝恢复？ | [持久化工作流](docs/durable.md) · [PostgreSQL 存储](docs/postgres.md#接入指南) |
| 审批后下游超时或批量同步中断，如何避免重复写入？ | [核对下游回执](docs/durable.md#reconcile-an-uncertain-step) · [按批次查询和恢复](docs/sync.md#按批次查询和恢复) |
| 如何控制租户访问范围、模型用量与线上可观测性？ | [多租户网关](docs/tenant-gateway.md#租户网关) · [跨进程配额](docs/quota.md) · [调用追踪](docs/model-usage.md) · [可观测性与探针](docs/observability.md) |

## 验证与部署边界

- **自动化核心验证**：`npm run check:layers` 通过（97 模块、441 依赖、0 循环）；`npm test` 415 项全部通过；`npm run test:pack` 覆盖打包安装、CLI、5 套模板与 20 个示例。
- **OAuth 撤权与多租户隔离**：[提交 `26422d4` 的验证记录](https://github.com/yuhangwu97/dsh-app-sdk/blob/26422d49ebd9fd980c0d54ed944ac5b20a9128b2/docs/validation/2026-12-16-enterprise.json) 涵盖 297 项核心测试与 28 项 PostgreSQL `FORCE RLS` 测试；[OAuth 示例](https://github.com/yuhangwu97/dsh-app-sdk/blob/26422d49ebd9fd980c0d54ed944ac5b20a9128b2/docs/enterprise-identity.md#中文接入) 使用本地授权服务器与模拟目录验证了令牌撤销、移除成员与检索中途撤权。双网关 360 秒角色令牌低负载测试核对 5,368 次授权读取，拒绝 270 次跨租户读取。
- **模型与私有化边界**：本地 Qwen3 已验证跨租户问答、文档更新与撤权；官方 DeepSeek 付费接口仍待实测（配置服务端密钥后可运行 `npm run test:official`，可能产生费用）。双容器 Docker Compose 试点已通过同名文档隔离、跨租户拒绝、令牌轮换与引用核对（无外网 + 脚本模型）。面向真实生产与互不信任的第三方插件部署前，请务必在目标环境完成真实 SSO/IdP、容器/OS 隔离、网络出口策略、持久负载与灾备恢复验证。

[安全策略](SECURITY.md) · [架构与 ADR](docs/architecture.md) · [模型验证记录](docs/live-evaluation.md) · [负载与恢复实测](docs/production-checks.md) · [隔离测试与部署说明](docs/enterprise.md#中文说明) · [变更日志](CHANGELOG.md) · [贡献指南](CONTRIBUTING.md) · [安装与版本说明](docs/distribution.md#中文说明)
