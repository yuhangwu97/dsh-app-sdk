# 从预设创建应用

**自 v0.8.0 起提供，0.12.0 当前发布** · 通过[智能库存补货](replenishment.md)体验[配置连接器](connector-mapping.md)、[员工身份绑定](office-identity.md)与[多级审批](inbox.md)，或从[六类业务模板](business-templates.md)起步。

**v0.7.0 新增** · [办公智能体](business.md)用一个 `createApp` 接入人事、财务、库存、采购、销售和工单。按需选择 8 个查询和 7 个需审批的写操作。

**v0.6.0 新增** · [订单退款全流程](refund.md)把统一的预设应用入口、[主动追问与动态表单](chat-ui.md#会话恢复与动态表单)、[会话恢复](refund.md#clientconversations)、[审批回执](task-client.md#followapproval)和[自动生成的 React 或 Vue 组件](openapi-tools.md#生成-react-和-vue-业务界面)串在一起。

[SDK v0.7.0](quickstart.zh-CN.md) 扩展了 v0.5.0 的预设入口。在 [v0.7.0 源码](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.7.0) 根目录使用 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+）执行以下命令。示例使用合成订单和脚本模型，无需密钥。

```sh
npm ci --ignore-scripts
npm run build:core
node examples/presets/orders.mjs
```

## createApp

`createApp` 对所有配置都是异步的，请使用 `await createApp(...)`；它返回统一的 `DshApp`，提供 `handler`、`run`、`generate`、`stream`、`streamText`、`approvalStatus`、`resume`、`listen` 与 `close`。下面的 `authenticate` 由宿主实现，验证业务会话并返回 `{ tenant, user }` 或 `null`。服务端选择 `'deepseek'` 时从 `DEEPSEEK_API_KEY` 读取密钥，实际请求可能计费。也可传已有的模型对象。

```ts
import { createApp } from '@yuhangwu97/dsh-app-sdk/app'

const app = await createApp({
  preset: 'customer-service', tenant: 'shop', authenticate,
  model: 'deepseek',
  knowledge: { directory: './policies', readers: ['lin'] },
})
const server = await app.listen(3000)
```

`listen` 只监听本机，返回 Node HTTP Server，退出时调用 `await app.close()`：先停止接受新连接，再关闭空闲与活动连接（含进行中的流），因此 keep-alive 客户端不会拖住关闭；同时关闭监听器、会话和后台调度。已有服务可直接挂载 `app.handler`，由宿主自行关闭 HTTP 服务。单操作 `mode`、组合应用和 [HTTP v1](composed.openapi.json) 调用继续可用；单操作应用只提供 `run` 与 `handler`，`generate`、`stream`、`streamText`、`approvalStatus` 与 `resume` 会以 `NOT_CONFIGURED` 拒绝。不能同时设置 `mode` 与 `preset`。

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

## 引用已授权的知识源和模型

本节使用当前源码构建的 SDK。服务端提供 `policySource`、`approvedModel` 和 `authenticate`。应用通过 `name` 匹配知识源的应用白名单，并显式选择知识源版本和模型。

```ts
import { createApp, createKnowledgeRegistry } from '@yuhangwu97/dsh-app-sdk/app'

const registry = createKnowledgeRegistry({
  tenant: 'shop',
  sources: [{
    ref: 'returns', name: '退货政策', revision: 1,
    apps: ['support'], knowledge: policySource,
  }],
})
const models = new Map([['approved', approvedModel]])
const app = await createApp({
  preset: 'customer-service', tenant: 'shop', name: 'support', authenticate,
  knowledge: { ref: 'returns', revision: 1, registry },
  model: { ref: 'approved', models },
})
```

`registry.list('shop')` 返回知识源名称、引用、版本和应用白名单，适合用于服务端管理目录。`registry.resolve(tenant, app, ref)` 按租户和应用解析唯一版本，供服务端使用。遇到未知引用或版本不一致时，预设创建失败。引用解析在本地完成，实际检索沿用知识适配器的文档权限，注册来源默认启用历史证据复验。日常使用时，每个字段在已有直接配置和引用写法中选一种。

### 已发布版本和历史记录

- 使用 `createKnowledgeRegistry` 后，会话和任务在回读前按当前用户权限复核模型看过的**全部**片段，包括没有出现在最终引用中的片段。证据记录保存知识源绑定、检索词摘要、片段 ID、版本和内容摘要。该记录不额外保存片段正文，原有会话仍保存问答内容，存储和访问控制由宿主管理。
- 有 `reload` 时按 ID 批量读取，只有 `search` 时按原检索词重查。重排导致找不齐旧片段、来源变更、旧数据缺少证据时，整个历史快照会被拒绝。继续发送和提交表单也要先通过复核。切换绑定时可为新会话和任务使用新版本号，保留原记录供核查。自定义适配器指向新的服务、数据集或授权规则时，务必递增 `revision` 或变更 `knowledge.bindingId`，并重新创建应用。
- 严格模式仅用历史用户输入作为模型记忆。`retain` 收到空的助手文本，仅可保留 `user`。请用 `prepare` 在检索前收集补充信息。生成中的工具追问、原生追问和要求审批的工具暂不支持。仅支持搜索时，`prepare` 改写后的问题用于生成，检索仍使用原用户输入。独立任务的回读规则见[任务指南](task-client.md#受保护知识的任务结果)。
- 直接传入普通 `Knowledge` 或本地目录仍沿用原行为。自定义来源可通过 `revalidateHistory: true` 和稳定的 `bindingId` 启用复核。宿主仍需提供 `conversations.authorize`，并控制所接工具和插件能否处理这批资料。

## 组合服务

将 `extensions`（扩展配置对象或 `dsh.extensions.json` 路径，见[统一加载 DSH 扩展](app-extensions.md)）、`storage`、`tasks` 和 `conversations` 直接传给预设，`app.handler` 自动转发到已启用的服务。`tasks: true` 启用手动领取，自动调度需配置 [tasks.scheduler](app-worker.md)。会话历史与模型记忆各自配置。见[退款流程中的存储和鉴权](refund.md#createapp)。

## resolvePreset

要让 HTTP 服务与后台任务复用一致的配置，可先调用 `const config = await resolvePreset(options)`，再分别调用 `await createApp(config)` 与 `createAppTasks(config, workerOptions)`。不要打印解析后的配置，它可能含有服务端密钥。参见[完整示例](../examples/presets/orders.mjs)及[任务恢复](task-client.md)。
