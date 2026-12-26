# 接口与方法总览

**0.12.0 当前发布** · 通过[智能库存补货](replenishment.md)体验[配置连接器](connector-mapping.md)、[员工身份绑定](office-identity.md)与[多级审批](inbox.md)，或从[六类业务模板](business-templates.md)起步。

**v0.7.0 新增** · [办公智能体](business.md)可在一个预设中接入人事、财务、库存、采购、销售和工单。

**v0.6.0 新增** · [订单退款全流程](refund.md)把[统一的预设应用入口](app-presets.md)、[主动追问与动态表单](chat-ui.md#会话恢复与动态表单)、[会话恢复](refund.md#clientconversations)、[审批回执](task-client.md#followapproval)和[自动生成的 React 或 Vue 组件](openapi-tools.md#生成-react-和-vue-业务界面)串在一起。

网关使用 `0.12.0` 发布版本，前端使用同版的 `/client` 入口或[独立轻量客户端](light-client.md)。

## TypeScript 应用开发速查

[安装 SDK v0.12.0](quickstart.zh-CN.md) 后即可使用以下入口。先在服务端创建一次应用，每个请求选择一种执行方式。已使用 `mode` 的项目可以继续用[单操作入口](app.md)。

| 我要做什么 | 调用入口 | 结果和约束 |
| --- | --- | --- |
| 把会话、任务和扩展交给一个应用 | [预设入口](refund.md#createapp) → `app.handler` | 按需开启 `conversations` 和 `tasks`，退出时调用 `app.close()` |
| 追问并在页面刷新后继续填写 | [ctx.ask 与会话恢复](refund.md#clientconversations) | 持久表单用 `prepare`，前台追问受当前运行时限约束 |
| 让申请人看到审批后的原单回执 | [app.approvalStatus](tool-approval.md#appapprovalstatus) 和 [followApproval](task-client.md#followapproval) | 由服务端核验权限后提供回执 |
| 一边查订单，一边引用退货政策 | [createApp](composed-app.md#createapp) → [app.run](composed-app.md#apprun) | 省略 `mode`，组合知识、记忆和工具。启用记忆时传 `thread` |
| 把结果交给表单或业务代码 | [app.generate](composed-app.md#appgenerate) | 传入服务端 Zod 契约，经校验后使用 `data`。有审批时先判断 `status` |
| 复用已有 OpenAPI 接口 | [openapi](openapi-tools.md#openapi) | 按操作 ID 和字段白名单生成工具，POST 另需写入授权与审批 |
| 在网页上展示进度、引用和答案 | [createClient](composed-app.md#createclient) 和 [app.stream](runtime-events.md#appstream) | 浏览器使用 `client.stream`，服务端使用 `app.stream`。只取文本可用 [app.streamText](runtime-events.md#appstreamtext) |
| 让另一位有权用户批准退款 | [tool](tool-approval.md#tool) → [app.resume](tool-approval.md#appresume) | 保存 `runId`，按原单批准、拒绝或核对回执。网络中断后不要重复提交 |
| 一次加载扩展 | [loadExtensions](app-extensions.md#loadextensions) | 在启动时加载已审核插件、Skill 和业务工具，MCP 连接由宿主管理 |
| 嵌入 React 或 Vue 页面 | [DshChat](chat-ui.md#dshchat) 或 [useDshChat](chat-ui.md#usedshchat) | 通过框架工厂接入同一个客户端 |
| 查看本地运行过程 | [dsh-app dev](dev-tools.md) | 先运行离线示例，再显式传入可信应用模块 |
| 控制成本和执行长任务 | [context、createAppTasks](app-production.md) | 设定上下文预算，用任务号领取、查询和取消 |
| 比较两个版本 | [evaluateApp](app-production.md#evaluateapp) | 对照相同样本集的通过率、P95、用量和退步样本 |
| 从 Go 或 Python 调用 | [RunApp、run_app](client-compatibility.md#中文说明) | 同一条 HTTP 路由支持 JSON 和 SSE |
| 后台自动领取并恢复 | [createAppTasks](app-worker.md#createapptasks) | `scheduler` 开启续租、受控重试和回执核对，关闭进程时调用 `tasks.close()` |
| 核实性能和回答质量 | [压测](app-load.md) 与 [真实模型](app-live.md) | 分开核对吞吐、延迟、结构化结果与引用 |

组合应用的 [POST /v1/app](composed.openapi.json) 只接受问题、会话线程和可选检索词，身份由 Bearer 会话解析。结构化生成与审批恢复由宿主后端发起。

## 应该调用哪个方法

使用 Node.js 22+（核心/宿主模式；启用 DSH 运行时与 DSH 插件时安装 `@yuhangwu97/dsh-app-runtime-dsh` 并使用 Node.js `^24.22.3 || >=26.13.1`）时，从 `@yuhangwu97/dsh-app-sdk` 导入所需方法。以下参考对应 `0.14.0`，[安装说明](node-api.zh-CN.md#将包引入现有应用)包含 npm 安装与离线归档方式。

| 业务需求 | 调用顺序 | 怎样判断成功 |
| --- | --- | --- |
| 导入和更新制度 | [instance.inspect](library-import.zh-CN.md#instanceinspect) → [instance.apply](library-import.zh-CN.md#instanceapply) | 先核对正文与段落差异，保存时带读者和原版本 |
| 设计异常分支 | [StudioStep](flow-controls.zh-CN.md#studiostep) → [conditions](flow-controls.zh-CN.md#conditions) → [onlyOnError](flow-controls.zh-CN.md#onlyonerror) | 检查实际选中的路径和复核单号 |
| 接入企业数据 | [parseStudioConnectorSettings](connector-market.zh-CN.md#parsestudioconnectorsettings) → [createStudioConnectors](connector-market.zh-CN.md#createstudioconnectors) | 审批后仅允许读取授权记录和字段 |
| 分析运行质量 | [studioMetrics](operations.zh-CN.md#studiometrics) | 按应用查 P95、错误、Token 与缺失样本 |
| 异步执行 | [createStudioQueue](queue.zh-CN.md#createstudioqueue) → [queue.manage](queue.zh-CN.md#queuemanage) → [queue.view](queue.zh-CN.md#queueview) | [queue.start](queue.zh-CN.md#queuestart) 轮询或 [queue.tick](queue.zh-CN.md#queuetick) 单批领取，按请求号核对断点 |
| 比较知识命中 | [createLibraryVectors](vectors.zh-CN.md#createlibraryvectors) → [instance.inspect](library.zh-CN.md#instanceinspect) | 查段落版本、匹配数、相似度与排名 |
| 恢复工作流 | [runPublished](recovery.zh-CN.md#runpublished) | 员工端 `POST /api/apps/:id/run` 带原请求号、输入和 `checkpoint` |
| 定时执行 | [createStudioScheduler](schedules.zh-CN.md#createstudioscheduler) → [scheduler.tick](schedules.zh-CN.md#schedulertick) | 用请求号关联任务、节点和通知 |
| 接收签名事件 | [signStudioWebhook](webhooks.zh-CN.md#signstudiowebhook) → [console.receiveWebhook](webhooks.zh-CN.md#consolereceivewebhook) | 员工端 `POST /api/webhooks/:tenant/:source` 仅使用 HMAC，返回请求号和版本 |
| 发送运行通知 | [console.flushWebhooks](webhooks.zh-CN.md#consoleflushwebhooks) → [verifyStudioWebhook](webhooks.zh-CN.md#verifystudiowebhook) | 按事件 ID 去重并核对回执 |
| 企业账号登录 | [createEnterpriseSso](sso.zh-CN.md#createenterprisesso) → wrapConsole / wrapApp | 核对签发方、客户端和成员映射，再用 revokeUser 撤销会话 |
| 业务后端调用 | [instance.manageApiKey](api-keys.zh-CN.md#instancemanageapikey) → [instance.runWithApiKey](api-keys.zh-CN.md#instancerunwithapikey) | 核对应用范围，轮换后旧密钥失效 |
| 注册模型路由 | [createModelGateway](model-gateway.zh-CN.md#createmodelgateway) → providers | 按请求号核对模型身份、用量和费用估算 |
| 创建、预览和发布企业应用 | [createEnterpriseConsole](studio.zh-CN.md#createenterpriseconsole) → [runStudio](studio.zh-CN.md#runstudio) → [runPublished](studio.zh-CN.md#runpublished) | 对照租户、发布版本、执行结果和审批单号 |
| 企业开户与会话 | [provisionEnterpriseTenant](onboarding.zh-CN.md#provisionenterprisetenant) → [createEnterpriseSessions](onboarding.zh-CN.md#createenterprisesessions) | 持久化管理员，分开校验管理和员工会话 |
| 接入模型与用量 | [StudioProvider](model-center.zh-CN.md#studioprovider) → [estimateTokenCost](model-center.zh-CN.md#estimatetokencost) | 追溯请求、节点、Token 和估算金额 |
| 开放员工网页与运行接口 | [createMultiTenantConsoleHandler](studio.zh-CN.md#createmultitenantconsolehandler) → [createPublishedAppHandler](publishing.zh-CN.md#createpublishedapphandler) | 用成员会话核对 `requestId`、`revision` 和执行轨迹 |
| 从手册找原文 | [markdownKnowledge](knowledge-api.zh-CN.md#markdownknowledge) → [upsert](knowledge-api.zh-CN.md#knowledgeupsert) → [search](knowledge-api.zh-CN.md#knowledgesearch) | 命中结果有段落 ID、版本和原文。无权限的段落不会出现在结果里 |
| 基于原文回答 | [askKnowledge](knowledge-api.zh-CN.md#askknowledge) | 回答带引用，业务校验通过 |
| 查询订单状态 | [tool](agent-api.zh-CN.md#tool) → [createAgent](agent-api.zh-CN.md#createagent) → [agent.run](agent-api.zh-CN.md#agentrun) | 检查业务工具回执，再核对订单系统 |
| 调用已批准的 DSH 工具 | [loadApprovedPlugins](plugin-api.zh-CN.md#loadapprovedplugins) → [callPluginTool](plugin-api.zh-CN.md#callplugintool) | 清单、版本和工具名符合允许范围，调用结果通过业务校验 |
| 给已有应用开放接口 | [createTenantGateway](gateway-api.zh-CN.md#createtenantgateway) → [createHttpHandler](gateway-api.zh-CN.md#createhttphandler) | 用两个不同权限的账号核对同一次查询，[完整服务示例](service.zh-CN.md) |

## 企业控制台接口

[部署向导](studio-deploy.zh-CN.md)可启动独立的管理端与员工应用。下表列出管理端入口。使用管理员 Bearer 会话，POST 请求以 JSON 提交，带当前控制台 `version` 和与会话一致的 `X-Console-Tenant` 请求头。遇到 409 时刷新快照并核对已有结果。

| 任务 | SDK | 管理端 HTTP |
| --- | --- | --- |
| 插件安装、升级、锁定与卸载 | [StudioExtension](extensions.zh-CN.md#studioextension) → [instance.apply](extensions.zh-CN.md#instanceapply) | `POST /api/action`，选定目录中的 `pin`，安装后另行授权 |
| 创建或暂停任务 | [scheduler.manage](schedules.zh-CN.md#schedulermanage) | `POST /api/schedules` 另带 `scheduleVersion` |
| 管理 Webhook | [instance.apply](webhooks.zh-CN.md#consoleflushwebhooks) | `POST /api/action` 接受 webhookToggle、webhookTest 或 webhookRetry |
| 预览分段和检索 | [instance.inspect](library.zh-CN.md#instanceinspect) | `POST /api/library/inspect`，用 `preview` 预览或用 `search` 查已保存的资料 |
| 多 Agent 分工 | [StudioStep](runs.zh-CN.md#studiostep) → [runStudio](studio.zh-CN.md#runstudio) | `POST /api/studio/run`，展开预览的 `trace[].children` |
| 定位正式运行异常 | [instance.view](runs.zh-CN.md#instanceview) | `GET /api/state`，管理员和审计员可按请求号筛选 `runs` |
| 分发私有模板 | [packStudioTemplate](exchange.zh-CN.md#packstudiotemplate) → [parseStudioTemplate](exchange.zh-CN.md#parsestudiotemplate) | `POST /api/templates/offers` 读取共享模板，`POST /api/action` 收录或安装 |

## 从本地调用开始

把代码保存为 `lookup.mjs`，在装好 SDK 的目录执行 `node lookup.mjs`。这个示例不调用模型。实际应用中请从已验证的会话获取 `who`。

```js
import { textKnowledge } from '@yuhangwu97/dsh-app-sdk'

const kb = textKnowledge([{
  id: 'returns', revision: 'r1', text: '签收后 7 天内可退货。',
  tenant: 'shop', readers: ['lin'],
}])
const who = { tenant: 'shop', user: 'lin' }
console.log(await kb.search('退货', who, 3))
```

预期命中 `returns` 的 `r1` 版本。将 `user` 换为 `kai` 后返回空数组。这里的 `kb.search` 接受可信身份，HTTP 客户端应通过网关提交会话令牌。

## HTTP 和 SDK 的对应关系

Go、Python（亦支持进程内直调）和浏览器客户端可通过业务后端调用网关。以下网关请求使用 POST，令牌放在 `Authorization: Bearer <session>` 中。表中只列出业务字段。HTTP 示例和错误码见[完整接口参考](https://yuhangwu97.github.io/dsh-app-sdk/docs/api/)。

| HTTP | Node.js | 请求字段 | 用途 |
| --- | --- | --- | --- |
| [POST /v1/search](https://yuhangwu97.github.io/dsh-app-sdk/docs/api/#post-v1search) | [gateway.search](gateway-api.zh-CN.md#gatewaysearch) | query，可选 limit | 查原文 |
| [POST /v1/ask](https://yuhangwu97.github.io/dsh-app-sdk/docs/api/#post-v1ask) | [gateway.ask](gateway-api.zh-CN.md#gatewayask) | query、question | 带引用的问答 |
| [POST /v1/run](https://yuhangwu97.github.io/dsh-app-sdk/docs/api/#post-v1run) | [gateway.run](gateway-api.zh-CN.md#gatewayrun) | input | 单次任务 |
| [POST /v1/chat](https://yuhangwu97.github.io/dsh-app-sdk/docs/api/#post-v1chat) | [gateway.chat](gateway-api.zh-CN.md#gatewaychat) | thread、input | 继续对话 |
| [POST /v1/team](https://yuhangwu97.github.io/dsh-app-sdk/docs/api/#post-v1team) | [gateway.team](gateway-api.zh-CN.md#gatewayteam) | input | 多 Agent 协作 |
| [POST /v1/sync](https://yuhangwu97.github.io/dsh-app-sdk/docs/api/#post-v1sync) | [gateway.sync](gateway-api.zh-CN.md#gatewaysync) | changes，另可传 dryRun、reportPartial | 预览或提交文档变更 |

## 处理调用失败

直接调用 SDK 时可用 [AppError](agent-api.zh-CN.md#apperror) 的 `code` 分流处理。HTTP 普通响应读取 `error.code`。使用 SSE 时先检查响应类型，流打开后等待最终的 `response` 或 `error` 事件。涉及写入时，超时或连接中断都要先查原记录，避免重复提交。
