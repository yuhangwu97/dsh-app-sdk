# DSH App SDK 中文开发指南

[项目首页](README.md) · [接入方式](#选择服务端接入方式) · [企业工作台](#创建企业工作台) · [业务示例](#从一个业务场景开始) · [插件](#复用-deepseek-harness-插件) · [部署](#验证与部署边界) · [English](README.en.md)

## 选择版本

- **体验库存补货或办公审批**，使用下方 [npm 0.11.0](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.11.0) 示例。复现旧版示例时，按各节标注的版本安装。
- **按会话和轮次查原单，或恢复 PostgreSQL 计量记录**，请从 `main` 的同一提交构建网关和客户端。见[三语言接口对照](docs/client-compatibility.md#conversations-and-cards)和[计量恢复](docs/postgres-model-ledger.zh-CN.md#查看计量恢复进度)。
- **升级已有 Studio 实例**，先暂停提交，用旧版本处理完队列并核对未决原单。见[更新日志](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CHANGELOG.md)和[升级清单](docs/sdk-rollout.md)。

### 模型与应用管理

- [模型网关](docs/model-gateway.zh-CN.md) · [供应商与路由](docs/model-center.zh-CN.md) · [宿主模型运行时](docs/host-runtime.md#中文说明)
- [Prompt 管理](docs/prompt-center.zh-CN.md) · [回归评测](docs/regressions.zh-CN.md) · [多模型对比](docs/model-evaluation.zh-CN.md) · [应用可观测中心](docs/app-observability.zh-CN.md) · [产品方向](docs/product-directions.zh-CN.md)

<a id="npm-080--智能库存补货"></a>

## 智能库存补货

用 Node.js 24.9+ 在工作目录执行，确保 `restock-agent` 尚未创建。

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.11.0 dsh-app init replenishment ./restock-agent
cd restock-agent
npm install --ignore-scripts
npm start -- purchase
```

[下载可运行的补货 ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-replenishment.zip) · [SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-replenishment.zip.sha256)

在 `restock-agent` 目录中任选下列命令。每次启动都会重置模拟数据，使用本地服务和模拟审批人，无需模型密钥。

| 命令 | 你会看到什么 |
| --- | --- |
| `npm start` | 仓管批准跨仓调拨，返回 `TRANSFER-001` |
| `npm start -- purchase` | 调拨不足，核对报价和预算后，经采购和财务审批生成申请 `PO-001` |
| `npm start -- lost-reply` | 调拨成功后断线，按原单查回执，台账只记录一次写入 |
| `npm start -- chat` | 在原会话查看审批结果和回执 |

[补货流程与恢复](docs/replenishment.md) · [配置连接器](docs/connector-mapping.md) · [生成六类业务智能体](docs/business-templates.md) · [绑定员工身份和权限](docs/office-identity.md) · [审批与待办](docs/inbox.md)

## 办公智能体

通过 `createApp({ preset: 'office', business, ... })` 启用[办公应用预设](docs/business.md)，从人事、财务、库存、采购、销售和工单中选择需要的操作。8 个查询按记录验权，7 个写操作须由另一位用户审批。现有知识库、记忆、长任务和 React / Vue 聊天组件可按需组合。

使用 Node.js 24.9+，生成一个带本机模拟网关的新项目，无需模型密钥。

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.11.0 dsh-app init office ./travel-agent
cd travel-agent
npm install --ignore-scripts
npm start
```

[下载跟随站点更新的 ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-office.zip) · [SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-office.zip.sha256) · [三部门审批](examples/business/office.mjs) · [售后调度](examples/business/fulfillment.mjs)

## 订单退款与旧版接入示例

[订单退款全流程](docs/refund.md) 自 [v0.6.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.6.0) 起提供。

在 [v0.7.0 源码](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.7.0) 根目录用 Node.js 24.9+ 依次运行 `npm ci --ignore-scripts`、`npm run build:core` 和 `node examples/refund/server.mjs`。打开[本地示例](http://127.0.0.1:4321/)，选择订单 A41，填写退款原因后切换到主管审批。回到顾客会话可以查看 ¥299 和回执 `RET-A41-1`。示例使用脚本模型和模拟账本，无需密钥。

| v0.6.0 新增能力 | 入口 |
| --- | --- |
| 一次挂载扩展、存储、任务和会话 | [createApp](docs/refund.md#createapp)、`app.handler`、`app.close()` |
| 主动追问、动态表单和附件引用 | `ctx.ask`、`conversations.prepare`、[uploadFile](docs/chat-ui.md) |
| 最近会话和刷新恢复 | [client.conversations](docs/refund.md#clientconversations)、`DshChat` 的 `persist` |
| 审批、拒绝和原单回执 | [review](docs/tool-approval.md)、[tasks.readResult](docs/task-client.md) |
| 从 OpenAPI 生成 React / Vue 卡片、列表与确认表单 | [dsh-app add openapi --ui](docs/openapi-tools.md) |

复现上方退款示例时，前后端配套使用 v0.7.0。开启 `conversations` 后，受保护的资源需要 `authorize` 逐轮复验，跨进程恢复需要共享持久化存储。

受保护的问答使用 SSE 时，服务端可先发送状态、进度和心跳。权限检查和所需的证据复核通过后，才发送正文和引用。[SSE 事件](docs/runtime-events.md)

[组合式应用与结构化输出](docs/composed-app.md) · [OpenAPI 工具](docs/openapi-tools.md) · [统一事件](docs/runtime-events.md) · [工具审批](docs/tool-approval.md)

[统一加载扩展](docs/app-extensions.md) · [React 与 Vue](docs/chat-ui.md) · [本地调试器](docs/dev-tools.md) · [上下文、长任务与评测](docs/app-production.md) · [多语言契约](docs/client-compatibility.md#中文说明)

[自动调度与恢复](docs/app-worker.md) · [压测记录](docs/app-load.md) · [真实模型验证](docs/app-live.md)

v0.5.0 新增 [独立客户端](docs/light-client.md)、[应用预设](docs/app-presets.md)、[OpenAPI 接入向导](docs/openapi-tools.md#openapi-接入向导)、[前端任务恢复](docs/task-client.md)和[业务卡片](docs/chat-ui.md#业务卡片)。这些接口在 v0.7.0 中继续可用。

v0.2.0 的[单操作应用](docs/app.md)支持知识问答、获权查询、多轮对话和普通任务。v0.3.0 引入组合应用、OpenAPI 工具、统一事件和工具审批。[v0.4.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.4.0) 保留这些接口，新增统一扩展加载、React 和 Vue 聊天组件、本地调试器、上下文预算、长任务调度和评测。此前的跨语言示例使用 Go v0.4.0 和 Python v0.7.0 源码，两者均可连接 `POST /v1/app`。

## 在现有项目中安装

搭配 0.11.0 网关的前端应用可安装同版独立客户端。已使用完整 SDK 的项目可以保留原导入。

```sh
npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.11.0/yuhangwu97-dsh-app-client-0.11.0.tgz
```

在已有 Node.js 24.9+ 项目中安装 SDK，启动离线调试器。

```sh
npm install --save-exact @yuhangwu97/dsh-app-sdk@0.11.0
npx --no-install dsh-app dev
```

打开终端打印的本机地址，点击「运行应用」，查看订单查询的工具事件、引用和模拟用量。内置示例使用脚本模型，无需密钥。接入自己的应用时，参考[本地调试器指南](https://yuhangwu97.github.io/dsh-app-sdk/docs/dev-tools/)。

需要自动领取任务时，在 `createAppTasks` 中显式配置 `scheduler`。跨进程恢复依赖共享持久化存储与宿主的幂等交付。写入结果未知时查原单，只有确认无副作用的只读执行才可开启自动重试。[本机负载记录](docs/app-load.md)和[本机 Qwen 验证](docs/app-live.md)供制定部署验证方案时参考。

[项目首页](README.md) · [English](README.en.md) · [官网](https://yuhangwu97.github.io/dsh-app-sdk/) · [接口与方法](docs/reference.zh-CN.md) · [安装与校验](docs/distribution.md#中文说明) · [架构设计](docs/architecture.md) · [安全模型](SECURITY.md)

按项目现状选择入口。

| 我已经有… | 从这里开始 |
| --- | --- |
| 已有 Node.js 后端 | [运行订单助手](docs/quickstart.zh-CN.md#从源码运行订单助手) · [五项能力速查](docs/reference.zh-CN.md#typescript-应用开发速查) |
| 需要独立工作台 | [创建企业工作台](#创建企业工作台) |
| 已装好的 DSH 包、社区插件或内部扩展 | [选择加载方式](#复用-deepseek-harness-插件) |
| 一个 Go 或 Python 服务 | [选择进程内或网关接入](#选择服务端接入方式) |
| 企业知识库、MCP 服务和业务 API | [接入已有企业资产](#接入已有企业资产) |
| 一个准备上线的应用 | [按手工清单验收目标环境](docs/sdk-rollout.md) |

## 创建企业工作台

### 发布一个企业应用

[下载企业工作空间 ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip)，解压后在项目目录中使用 Node.js 24.9+ 运行以下命令。

```sh
npm install --ignore-scripts
npm run studio -- --port 18874 --app-port 18875
```

打开 `http://127.0.0.1:18874/#market`，选择示例租户 A 管理员，安装「工单分流」。在画布里分别试运行「申请退款」和「查物流」，观察命中的路径。发布后，从「发布中心」打开员工页，使用演示成员提交工单。记下请求号，刷新控制台，在「运行调试」中回放本次路径。演示在本机模拟推理，不调用外部模型，退出进程后清空数据。

### 让应用自动运行

用同一个「会议纪要」应用走一遍下面的流程。安装时将应用 ID 设为 `summary`，发布后使用演示成员 `yan`。

1. 在[企业知识库](docs/vectors.zh-CN.md)保存一份制度，勾选管理员和员工。对同一问题比较关键词、向量和混合检索。正式流程需要在画布添加检索节点并选择企业知识库。
2. 打开员工页，选择「首层后暂停」。保留原输入、凭据与请求号，先查询进度，再[从断点恢复](docs/recovery.zh-CN.md)。在运行调试中核对复用的步骤。
3. 为该应用[创建定时任务](docs/schedules.zh-CN.md)，点击「立即运行」。复制请求号，到 [Webhook 集成](docs/webhooks.zh-CN.md) 刷新回执。看到 HTTP 204 后暂停演示任务。

本地向量使用词项哈希，Webhook 在进程内验签。接入外部语义模型、签名触发器与通知目标前，请按[部署指南](docs/studio-deploy.zh-CN.md)配置企业服务。

### 从一笔报销申请查到执行结果

1. 在应用市场安装「申请金额分流」，保留 ID `intake`。[在画布检查条件和异常分支](docs/flow-controls.zh-CN.md)，发布后进入[任务队列](docs/queue.zh-CN.md)。
2. 选择成员 `yan`，用不同任务 ID 分别提交 `{"amount":1800}`、`{}`、`{"amount":"待确认"}`，观察大额分支、人工复核和死信。打开[可观测性中心](docs/operations.zh-CN.md)，按应用筛选，点击失败请求号定位节点。
3. 用[HTTP 请求设计器和模板市场](docs/http-actions.zh-CN.md)配置 OAuth2、多步联查、条件分支、审批写入和原单查回。发布后可直接通过表单或 API 使用。也可用[可视化连接器设计器](docs/connector-market.zh-CN.md)接入单条或列表 GET。可从 OpenAPI、脱敏 JSON 响应或映射草稿开始，配置分页、字段映射、员工角色与部门权限。在可信范围内可在线发布并同步切换已发布应用，无需重新部署。
4. 需要给员工提供制度和单据查询时，可[导入 PDF、DOCX、XLSX 并查看分段变化](docs/library-import.zh-CN.md)，或在[连接器市场](docs/connector-market.zh-CN.md)批准「本机单据查询」，发布「单据状态查询」后输入 `A41`。

上述演示无需模型密钥。生产队列依赖共享存储、稳定密钥和业务幂等。结果未知的任务需先核对原流水。

### 按任务查找文档

| 任务 | 开发指南 |
| --- | --- |
| 编排应用 | [自由画布、分支、循环与子流程](docs/studio.zh-CN.md) · [多 Agent 分工与汇总](docs/runs.zh-CN.md) |
| 准备知识与工具 | [上传文档、预览分段、调试检索](docs/library.zh-CN.md) · [安装、升级和锁定插件](docs/extensions.zh-CN.md) |
| 复用模板 | [私有市场、JSON 导入导出与跨企业分发](docs/exchange.zh-CN.md) |
| 联调与发布业务连接器 | [测试写入与自动清理、契约修复、历史回归、整组灰度与回滚](docs/http-actions.zh-CN.md#用测试凭据联调再用历史回执灰度发布) |
| 交付给员工 | [员工网页、API、门户嵌入、灰度与回滚](docs/publishing.zh-CN.md) |
| 员工单点登录 | [登记 OIDC 客户端、绑定成员和撤销会话](docs/sso.zh-CN.md) |
| 后端调用应用 | [签发、轮换和撤销限定成员与应用的 API Key](docs/api-keys.zh-CN.md) |
| 接入模型网关 | [配置模型路由、并发限制和用量回执](docs/model-gateway.zh-CN.md) |
| 接入组织目录 | [PostgreSQL 开户、SSO 会话校验与组织目录](docs/onboarding.zh-CN.md) |
| 排查与核算 | [定位失败节点与耗时](docs/runs.zh-CN.md) · [切换模型、核对 Token 与预估费用](docs/model-center.zh-CN.md) |
| 管理企业 | [席位、应用数、预算上限与暂停恢复](docs/publishing.zh-CN.md#管理企业配额与暂停) |

需要持久化部署时，先退出占用默认端口的演示进程。按 [Docker 部署指南](docs/studio-deploy.zh-CN.md)在解压目录执行 `npm run setup` 配置环境，用 `npm run deploy` 启动。`npm run stop` 停止服务并保留数据。

![工单分流的条件路径和复核节点](docs/assets/studio-canvas.png)

### 启动企业知识工作台

用 `enterprise` 模板生成一个 Node.js 服务和基于 **DSH AppFrame 原生组件** 改造的工作台。默认只在本机检索手册，无需模型密钥。

**[直接下载工作空间 ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip)** · [SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip.sha256)。解压后按项目中的 README 启动，已包含可编辑的 React 前端、Node.js 网关和 SDK 归档。也可用下面的命令从 npm 版本生成工作台。

准备 **Node.js 24.9+** 和 Bash。在空目录运行以下命令，已有 npm 项目可跳过第一行。用密码管理器生成独立的 64 位随机十六进制令牌，出现提示时粘贴并按回车，终端不会回显。

```bash
npm init -y
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.8.0
npx --no-install dsh-app init enterprise my-service
cd my-service
npm install --ignore-scripts
(read -rs -p "Local workbench token: " token && DSH_SESSION_TOKEN="$token" npm start)
```

打开 [本机工作台](http://127.0.0.1:8787/)，输入同一个 `DSH_SESSION_TOKEN`，搜索“报销”。应看到“返程后 30 天内提交发票”。编辑 `handbook.md` 并重启即可换成自己的资料。

**开启问答与智能体**时，在服务端设置 `DSH_LIVE_MODEL=1` 并注入 `DEEPSEEK_API_KEY`，然后重启。模型调用可能产生费用，浏览器只需要会话令牌。

**安装来源** · 上面使用 [npm v0.8.0](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.8.0) 生成工作台。官网工作空间 ZIP 随站点源码构建，具体提交见 [SOURCE_COMMIT](https://yuhangwu97.github.io/dsh-app-sdk/downloads/SOURCE_COMMIT)。历史 [v0.1.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0) 已包含企业工作台与全部 5 层子路径导出。离线归档与 SHA-256 校验清单见[分发说明](docs/distribution.md#中文说明)。

在 [`app.mjs`](examples/templates/enterprise.mjs) 中接入业务登录会话、租户与权限，在 [`business.mjs`](examples/templates/business.mjs) 中配置只读工单工具和经审核的插件。默认令牌只对应一个本机操作者。接入真实用户前请先替换示例身份与授权规则。[接口与环境变量](examples/templates/enterprise.md)

## 从一个业务场景开始

在安装了 `@yuhangwu97/dsh-app-sdk@0.8.0` 的目录中选择模板，目标目录需尚未创建。生成后进入项目目录执行 `npm install --ignore-scripts` 再启动。

| 应用模板 | 创建命令 | 改造入口 |
| --- | --- | --- |
| **办公智能体** | `npx --no-install dsh-app init office travel-agent` | 对接业务网关、权限策略和审批人 |
| **企业工作台** | `npx --no-install dsh-app init enterprise my-service` | 替换资料、接入用户会话、只读业务工具和 DSH 插件 |
| **通用 Agent** | `npx --no-install dsh-app init general my-agent` | 选择插件、Skill 和模型，保留自己的业务入口 |
| **企业知识助手** | `npx --no-install dsh-app init knowledge handbook` | 替换为企业 Markdown 手册，核对答案与引用版本 |
| **智能客服** | `npx --no-install dsh-app init support service-desk` | 将订单工具接入已有 API，由宿主业务代码判定资格 |
| **审批助手** | `npx --no-install dsh-app init approval expenses` | 独立验证申请人和审批人，审批通过后用幂等键记账 |

选择知识助手后，进入生成目录并查询差旅报销规定。

```sh
cd handbook
npm install --ignore-scripts
npm start -- 差旅报销
```

[独立安装与模板指南](docs/quickstart.zh-CN.md) · [替换自己的资料](examples/templates/README.md) · [审批通过后发布知识](examples/policy-review.mjs)

## 复用 DeepSeek Harness 插件

组合应用可通过 [`loadExtensions`](docs/app-extensions.md) 一次声明 Skill、已安装的插件和工具。兼容的工具可以直接交给 `createAgent({ model, plugins })`。插件只负责提供能力，调用者身份和可用范围由宿主确定。

| 已有资源 | 推荐入口 | 交付时保留 |
| --- | --- | --- |
| npm 社区插件或 GitHub 已构建插件 | [搜索、预览、审核、安装](docs/community.md#中文说明) | 固定 npm 版本或 Git 提交号，复核生成的 `plugins.json` |
| 已安装的 DSH 包、本地目录或已编译 JS | [`loadDshPlugin` 与官方待办工具](docs/dsh.md#中文说明) | 包来源、配置和预期工具名 |
| 多个服务共用的插件清单 | [`loadApprovedPlugins`](docs/community.md#limit-a-shared-manifest-to-approved-plugins) | 每个服务批准的包版本和各包的完整工具列表 |
| 依赖自定义服务、补丁或多挂载的原生 DSH 工程 | [原生客户端](docs/dsh.md#native-client) | 原有配置及独立的访问控制，原生入口不提供网关授权 |

安装、检查和运行插件都可能执行第三方代码。先审核源码、配置及依赖，在独立环境限制文件与网络权限。复用团队清单时，先执行 `npx --no-install dsh-app plugins restore --dry-run`，审核通过后再执行 `npx --no-install dsh-app plugins restore --trust`。锁定顶层版本不会冻结全部间接依赖。

[![中英文离线插件目录，可按来源、分类和验证状态筛选并复制命令](docs/assets/plugins-zh.png)](docs/community.md#中文说明)

| 历史验证范围 | 结果 |
| --- | --- |
| [社区目录](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 快照 | 15,522 条可检索，15,322 条可生成安装命令。实际兼容性与安全性需逐包验证 |
| [社区插件调用](examples/community.mjs) | 3 个 npm 插件 + 1 个 GitHub 插件完成安装、清理与恢复，发现 7 个工具，核对 4 次真实调用 |
| [SDK 内置目录](docs/plugin-catalog.md#项目接入) | 6 款固定版本分别通过单独与组合测试 |

[社区接入指南](docs/community.md#中文说明) · [下载离线市场](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/plugin-directory.html) · [2026-12-13 社区调用记录](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/community-checks.json) · [内置插件报告](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/compatibility.json) · [开发插件](docs/plugin-development.md#中文说明)

<a id="零信任运行时与三语言对等接入"></a>

## 选择服务端接入方式

<p align="center">
  <img src="docs/assets/security-boundary.svg" width="100%" alt="DSH App SDK 宿主安全边界、隔离子进程运行时与三语言网关">
</p>

**TypeScript、Go、Python** 均支持**进程内直接调用**与**多租户 HTTP/SSE 网关**双模式。在网关模式下，企业服务验证登录身份，Node.js 宿主管理模型密钥、插件清单与知识来源，调用方仅传递业务会话，由宿主检查租户和操作权限。DSH 子进程通过回环代理调用宿主工具，默认禁用内置 Shell 和文件系统工具。第三方插件仍有所在进程的操作系统权限。

下表列出三种语言的常用接入方式。组合应用的 HTTP v1 契约支持 JSON 和 SSE，结构化生成和审批恢复由宿主提供。React / Vue 组件和任务 `watch` 由 TypeScript 提供。Go 和 Python 的 `main` 源码支持任务的 `start`、`status`、`cancel`、`result`，以及审批待办的列表、查原单、审批或核单、转交和撤回。[客户端兼容性](docs/client-compatibility.md#中文说明)

Go 和 Python 支持 `/v1/conversations` 的 `list`、`read`、`send`、`answer`、`cancel`、`review`。会话使用同一 `main` 提交的客户端与网关，在预设应用中启用 `conversations`。Go 用 `WithCards()` 请求卡片，Python 同步和 `asyncio` 客户端用 `cards=True`。[会话与卡片](docs/client-compatibility.md#conversations-and-cards)

| 技术栈 | 进程内直调 | 组合应用与网关 | 并发与持久化工作流 | 409 部分同步回执 | 健康 / 指标 / 追踪 | 接入文档与示例 |
| --- | --- | --- | --- | --- | --- | --- |
| **TypeScript / Node.js** | `tool` / `createAgent` / `askKnowledge` / `durableWorkflow` / DSH 桥 | `app.handler` + 原生 SSE | `dag()` + `durableWorkflow()` | `reportPartial` | `/healthz` `/readyz` `/metrics` + OTel | [Node.js SDK](docs/node-api.zh-CN.md) · [插件调用示例](docs/node-api.zh-CN.md#引入社区插件) |
| **Go (1.22+)** | `NewTool` / `NewAgent` / `AskKnowledge` / `NewDurableWorkflow` / `StartDSHBridge` | `RunApp` + 原六个操作 + 回调 SSE | `Workflow` + `Parallel` + `NewDurableWorkflow` | `ReportPartial` + `AsSyncConflict` | `Healthz/Readyz/Metrics` + `WithRequestID` | [Go SDK](clients/go/README.md) · [进程内示例](clients/go/examples/inprocess/main.go) · [网关示例](clients/go/examples/workflow/main.go) |
| **Python (3.10+)** | `tool` / `create_agent` / `ask_knowledge` / `durable_workflow` / `DSHBridgeServer` | `run_app`（`Client` / `AsyncDshClient`）+ SSE | `Workflow` / `AsyncWorkflow` + `durable_workflow` | `report_partial` + `SyncConflictError` | `healthz/readyz/metrics` + `request_id` | [Python SDK](clients/python/README.md) · [进程内示例](clients/python/examples/inprocess.py) · [网关示例](clients/python/examples/workflow.py) |
| **其他语言（HTTP）** | 不适用 | [OpenAPI 3.1](docs/openapi.json) + `Accept: text/event-stream` | 宿主另行提供审批 API | `reportPartial: true` | `GET /healthz` `/readyz` `/metrics` | [接口约定](docs/http.md#中文说明) · [兼容矩阵](docs/client-compatibility.md) |

> 进程内模式下，TypeScript、Go 与 Python 均原生支持带 CAS 检查点与 `reconcileOnError` 回执对账的持久化审批流；接入共享 HTTP 网关时，跨服务共享的 PostgreSQL 检查点与模型凭据由 Node.js 宿主侧[持久化工作流](docs/durable.md)托管。SSE 传输状态、心跳及最终结果或错误；知识写入（`sync`）默认关闭，开启后仍由服务端强制绑定租户、来源与读者范围。

## 接入已有企业资产

| 已有资产 | 接入方式 | 可验证的结果 |
| --- | --- | --- |
| Dify、RAGFlow、自建 RAG | [开发接入](docs/knowledge-providers.zh-CN.md) · [Studio 选库发布](docs/studio-deploy.zh-CN.md#external-knowledge) · [检索契约](docs/rag.md#中文说明) | 按权限读取已有数据集，保留文档、片段与内容版本 |
| 企业 API、MCP Server | [业务工具](docs/node-api.zh-CN.md) · [MCP](docs/mcp.md#中文说明) | 显式声明对模型可见的工具，调用前校验业务权限并裁剪敏感输出 |
| 团队操作规范 | [Agent Skills](docs/skills.md#中文说明) | 先列出名称与简介，仅加载宿主选中的技能正文，技能不改变调用权限 |
| DSH 插件、原生工程 | [通用加载与原生入口](docs/dsh.md#中文说明) | 校验工具清单与版本锁定，复杂配置可交给上游原生客户端 |
| 运维监控与追踪 | [可观测性与探针](docs/observability.md) | 可选健康检查、OpenTelemetry 和 Prometheus。业务服务需关联 HTTP 请求编号与内部审计编号 |
| 上线前检索题单 | [知识库验收台](apps/knowledge-check/README.md) · [离线 HTML](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/knowledge-check.html) | 用统一题单核对未命中、误召回与越权结果 |

[端到端接入示例](docs/integrations.md#中文说明) 串联了 Dify 退货政策查询、Skill 指导下的 MCP 签收天数查询与 DSH 计算器插件，并覆盖无权读取与查询中途撤权测试。现有记录主要使用本地协议样例。请在[目标数据集](docs/rag.md)核对允许读取和拒绝读取的资料。

## 售后并行工作流演示（无需模型密钥）

> 客户问「订单 A41 还能退货吗？」系统并行检索退货政策、查询客户订单并用插件计算剩余天数，最终汇总成带政策原文版本号的核对草稿。

<a href="examples/service-team.mjs">
  <picture>
    <source media="(max-width: 600px)" srcset="docs/assets/returns-zh-mobile.svg">
    <img width="100%" alt="订单 A41 的客服工作流。并行检索退货政策、查询订单并用插件计算剩余天数，汇总成带引用的草稿。" src="docs/assets/returns-zh.svg">
  </picture>
</a>

以下步骤固定使用 v0.7.0 复现历史示例。[npm v0.7.0](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.7.0) · [GitHub Release v0.7.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.7.0) · [离线归档与校验](docs/distribution.md#中文说明)

使用 **Node.js 24.9+**，从 `v0.7.0` 源码运行完整售后示例并启动本机控制台：

```sh
git clone --branch v0.7.0 --depth 1 https://github.com/yuhangwu97/dsh-app-sdk.git
cd dsh-app-sdk
npm ci --ignore-scripts
npm run demo:support
node dist/cli.js console --demo
```

已有业务项目可以直接从 npm 安装 [SDK 0.7.0](docs/distribution.md#中文说明) 启动控制台：

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.7.0
npx --no-install dsh-app doctor
npx --no-install dsh-app console --demo
```

打开终端打印的本机地址，使用演示账号管理成员、配置应用预算、处理审批、查看审计日志与导入报告。演示数据保存在内存，按 `Ctrl+C` 停止。请勿对外开放演示服务或输入真实客户数据。

以下命令可独立使用，分别生成验收报告、核对生产配置或体验行业样例。在已构建源码仓库中将 `npx --no-install dsh-app` 替换为 `node dist/cli.js`。

```sh
npx --no-install dsh-app verify --enterprise --output checks-01 --json
npx --no-install dsh-app verify --production --output production-01   # 未配置真实环境时六项均为待验，退出码 1
npx --no-install dsh-app pilot --json
npx --no-install dsh-app init pilot-finance ./expense-pilot
```

**[企业管理控制台](docs/console.md)** · **[六项生产验收](docs/production.md)** · [企业验收中心](https://yuhangwu97.github.io/dsh-app-sdk/preview/acceptance/) · [行业试点与连接器](https://yuhangwu97.github.io/dsh-app-sdk/preview/pilots/) · [知识验收实验室](https://yuhangwu97.github.io/dsh-app-sdk/preview/quality/) · [严格验收](docs/verification.md#中文指南) · [组织权限](docs/organization.md) · [连接器](docs/connectors.md) · [审计](docs/audit.md) · [预算和路由](docs/budget.md) · [知识治理](docs/governance.md)

## 5 层严格单向架构与子路径导出

以下子路径导出随 `@yuhangwu97/dsh-app-sdk@0.7.0` 提供（早期历史预览包 `0.1.0-dev.11` 仅含根入口、`/testing` 和 `/native`）。分层结构与依赖方向见[架构图](docs/assets/layers-architecture.svg)。

| 子路径导出 | 层级 | 典型内容 |
| --- | --- | --- |
| `@yuhangwu97/dsh-app-sdk` | 根入口 | 完整常用 API（`createAgent`、`tool`、`dag`、`durableWorkflow`、`createTenantGateway` 等） |
| `@yuhangwu97/dsh-app-sdk/app` | 应用入口 | `createApp`、`loadExtensions`、`createAppTasks`、`evaluateApp` 与 `compareAppEvaluations` |
| `@yuhangwu97/dsh-app-sdk/client` · `/vercel` | 前端入口 | `createClient`、`createReactChat`、`createVueChat` / `createDshTransport` |
| `@yuhangwu97/dsh-app-sdk/contracts` | L0 | 共享类型、错误码、身份/会话契约 |
| `@yuhangwu97/dsh-app-sdk/runtime` | L1 | Agent、业务工具、MCP、Skills、插件加载 |
| `@yuhangwu97/dsh-app-sdk/orchestration` | L2 | `dag()`、`workflow()`、`durableWorkflow()`、专家团队 |
| `@yuhangwu97/dsh-app-sdk/knowledge` | L2 | 检索、Dify / RAGFlow、增量同步、评测与引用校验 |
| `@yuhangwu97/dsh-app-sdk/connectors` | L2 | OpenAPI GET 与受审 POST、飞书文档、Gitea 工单、PostgreSQL 视图 |
| `@yuhangwu97/dsh-app-sdk/postgres` | L2 | PostgreSQL `FORCE RLS` 存储适配器 |
| `@yuhangwu97/dsh-app-sdk/governance` | L3 | 组织权限、预算配额、审计日志、OpenTelemetry / Prometheus |
| `@yuhangwu97/dsh-app-sdk/gateway` | L3 | 多租户网关、HTTP 处理器、`/healthz` `/readyz` `/metrics` |
| `@yuhangwu97/dsh-app-sdk/tooling` | L4 | `startAppDebugger`、验证工具、诊断与控制台辅助 |
| `@yuhangwu97/dsh-app-sdk/testing` · `/native` | 专用入口 | 离线 `scripted()` 脚本模型与测试桩 / 上游原生 DSH 入口 |

详见 [架构规范与 ADR](docs/architecture.md) · [可观测性与健康探针](docs/observability.md) · [贡献指南](CONTRIBUTING.md)。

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

- [既有验证记录](docs/validation/2026-12-16-enterprise.json)覆盖本地授权服务器、模拟组织目录和单机容器。已记录令牌撤销、成员移除、检索中撤权、跨租户拒绝及备份恢复过程。请结合记录中的源码版本和环境理解结果。
- [模型验证](docs/live-evaluation.md)包含本地 Qwen3 场景。接入云端模型前，请核实允许传出的资料、工具结果、模型费用和预算。
- 上线时用[手工验收清单](docs/sdk-rollout.md)在目标环境记录员工身份、撤权、真实业务回执、任务恢复和容量。生产验收工具会将缺少配置的项目标为待验。对互不信任的插件，还需分别落实容器隔离、文件权限和网络出口限制。

[安全策略](SECURITY.md) · [架构与 ADR](docs/architecture.md) · [客户端兼容性](docs/client-compatibility.md) · [模型验证记录](docs/live-evaluation.md) · [负载与恢复实测](docs/production-checks.md) · [隔离测试与部署说明](docs/enterprise.md#中文说明) · [变更日志](CHANGELOG.md) · [贡献指南](CONTRIBUTING.md) · [安装与版本说明](docs/distribution.md#中文说明)
