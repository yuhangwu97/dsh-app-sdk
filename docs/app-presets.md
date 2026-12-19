# 从预设创建应用

**v0.8.0 开发预览（main）** · 通过[智能库存补货](replenishment.md)体验[配置连接器](connector-mapping.md)、[员工身份绑定](office-identity.md)与[多级审批](inbox.md)，或从[六类业务模板](business-templates.md)起步。

**v0.7.0 新增** · [办公智能体](business.md)用一个 `createApp` 接入人事、财务、库存、采购、销售和工单。按需选择 8 个查询和 7 个需审批的写操作。

**v0.6.0 新增** · [订单退款全流程](refund.md)把统一的预设应用入口、[主动追问与动态表单](chat-ui.md#会话恢复与动态表单)、[会话恢复](refund.md#clientconversations)、[审批回执](task-client.md#followapproval)和[自动生成的 React 或 Vue 组件](openapi-tools.md#生成-react-和-vue-业务界面)串在一起。

[SDK v0.7.0](quickstart.zh-CN.md) 扩展了 v0.5.0 的预设入口。在 [v0.7.0 源码](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.7.0) 根目录使用 Node.js 24.9+ 执行以下命令。示例使用合成订单和脚本模型，无需密钥。

```sh
npm ci --ignore-scripts
npm run build:core
node examples/presets/orders.mjs
```

## createApp

只有显式传入 `preset` 才需要 `await`。下面的 `authenticate` 由宿主实现，验证业务会话并返回 `{ tenant, user }` 或 `null`。服务端选择 `'deepseek'` 时从 `DEEPSEEK_API_KEY` 读取密钥，实际请求可能计费。也可传已有的模型对象。

```ts
import { createApp } from '@yuhangwu97/dsh-app-sdk/app'

const app = await createApp({
  preset: 'customer-service', tenant: 'shop', authenticate,
  model: 'deepseek',
  knowledge: { directory: './policies', readers: ['lin'] },
})
const server = await app.listen(3000)
```

`listen` 只监听本机，返回 Node HTTP Server，退出时调用 `await app.close()`，一并关闭监听器、会话和后台调度。已有服务可直接挂载 `app.handler`，由宿主自行关闭 HTTP 服务。原有同步创建、单操作 `mode`、组合应用和 [HTTP v1](composed.openapi.json) 调用不变。不能同时设置 `mode` 与 `preset`。

| 预设 | 默认模型调用上限 | 历史轮数上限 | 推荐用途 |
| --- | --- | --- | --- |
| chat | 2 | 8 | 对话和澄清问题 |
| knowledge | 2 | 4 | 有证据的问答，必配知识源 |
| customer-service | 4 | 6 | 结合政策和业务回执答复 |
| [office](business.md)（v0.7.0） | 8 | 8 | 多部门查询和审批，支持统一网关 |
| assistant | 6 | 8 | 调用多项工具 |
| workflow | 8 | 4 | 按步骤执行并报告结果 |
| research | 8 | 4 | 比对来源，必配知识源 |
| review | 3 | 2 | 指出问题、证据和不确定性 |

预设设置指令、模型调用上限和历史预算。传入 `instructions`、`maxModelCalls`、`context` 可覆盖相应默认值。历史默认最多 8192 字节。工具和后台调度均需显式配置，业务授权由宿主控制。

- 知识目录只读顶层非隐藏 Markdown 文件，最多 128 个，单个 512 KiB，总计 4 MiB。文件名去掉扩展名作为 ID，内容摘要作为版本。拒绝文件链接。目录须由宿主管理，变更后重新创建应用。必须指定读者列表或明确使用 `readers: 'tenant'`。实时撤权场景请使用已有的 [Knowledge 适配器](knowledge-api.zh-CN.md)。
- `skills: { directory: './skills', names: ['returns'] }` 只加载指定的本地 Skill。插件和 MCP 工具复用 [loadExtensions](app-extensions.md)。
- 默认不保存历史。`memory: true` 会在进程内保存当前用户的输入，调用时必须提供 `thread`。处理敏感信息时显式配置 `retain` 做筛选，返回 `null` 跳过保存。也可以传入已有记忆适配器。

## 组合服务

将 `extensions`、`storage`、`tasks` 和 `conversations` 直接传给预设，`app.handler` 自动转发到已启用的服务。`tasks: true` 启用手动领取，自动调度需配置 [tasks.scheduler](app-worker.md)。会话历史与模型记忆各自配置。见[退款流程中的存储和鉴权](refund.md#createapp)。

## resolvePreset

要让 HTTP 服务与后台任务复用一致的配置，可先调用 `const config = await resolvePreset(options)`，再分别调用 `createApp(config)` 与 `createAppTasks(config, workerOptions)`。不要打印解析后的配置，它可能含有服务端密钥。参见[完整示例](../examples/presets/orders.mjs)及[任务恢复](task-client.md)。
