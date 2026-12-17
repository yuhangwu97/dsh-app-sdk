# 接口与方法总览

## 应该调用哪个方法

使用 Node.js 24.9+ 时，从 `@yuhangwu97/dsh-app-sdk` 导入所需方法。以下参考对应官网 dev.12 滚动包，[安装说明](node-api.zh-CN.md#将包引入现有应用)包含下载地址与版本差异。

| 业务需求 | 调用顺序 | 怎样判断成功 |
| --- | --- | --- |
| 创建、预览和发布企业应用 | [createEnterpriseConsole](studio.zh-CN.md#createenterpriseconsole) → [runStudio](studio.zh-CN.md#runstudio) → [runPublished](studio.zh-CN.md#runpublished) | 对照租户、发布版本、执行结果和审批单号 |
| 企业开户与会话 | [provisionEnterpriseTenant](onboarding.zh-CN.md#provisionenterprisetenant) → [createEnterpriseSessions](onboarding.zh-CN.md#createenterprisesessions) | 持久化管理员，分开校验管理和员工会话 |
| 接入模型与用量 | [StudioProvider](model-center.zh-CN.md#studioprovider) → [estimateTokenCost](model-center.zh-CN.md#estimatetokencost) | 追溯请求、节点、Token 和估算金额 |
| 开放员工网页与运行接口 | [createMultiTenantConsoleHandler](studio.zh-CN.md#createmultitenantconsolehandler) → [createPublishedAppHandler](publishing.zh-CN.md#createpublishedapphandler) | 用成员会话核对 `requestId`、`revision` 和执行轨迹 |
| 从手册找原文 | [markdownKnowledge](knowledge-api.zh-CN.md#markdownknowledge) → [upsert](knowledge-api.zh-CN.md#knowledgeupsert) → [search](knowledge-api.zh-CN.md#knowledgesearch) | 命中结果有段落 ID、版本和原文。无权限的段落不会出现在结果里 |
| 基于原文回答 | [askKnowledge](knowledge-api.zh-CN.md#askknowledge) | 回答带引用，业务校验通过 |
| 查询订单状态 | [tool](agent-api.zh-CN.md#tool) → [createAgent](agent-api.zh-CN.md#createagent) → [agent.run](agent-api.zh-CN.md#agentrun) | 检查业务工具回执，再核对订单系统 |
| 调用已批准的 DSH 工具 | [loadApprovedPlugins](plugin-api.zh-CN.md#loadapprovedplugins) → [callPluginTool](plugin-api.zh-CN.md#callplugintool) | 清单、版本和工具名符合允许范围，调用结果通过业务校验 |
| 给已有应用开放接口 | [createTenantGateway](gateway-api.zh-CN.md#createtenantgateway) → [createHttpHandler](gateway-api.zh-CN.md#createhttphandler) | 用两个不同权限的账号核对同一次查询，[完整服务示例](service.zh-CN.md) |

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

Go、Python、Java 和浏览器客户端通过业务后端调用网关。所有请求使用 POST，令牌放在 `Authorization: Bearer <session>` 中。表中只列出业务字段。HTTP 示例和错误码见[完整接口参考](https://yuhangwu97.github.io/dsh-app-sdk/docs/api/)。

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
