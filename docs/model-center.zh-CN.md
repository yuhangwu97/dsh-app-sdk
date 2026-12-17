# 模型路由与成本管理

同一个 SDK 服务可以为不同企业注册不同模型。服务端保管密钥、模型地址和执行函数。管理员选择本企业获准的默认模型，按请求号查看各节点的用量。

## 先用本机数据核对一次

1. 按[画布指南](studio.zh-CN.md)安装「工单分流」，把「退款处理」设为两轮，结束词留空。发布后从员工页提交「申请退款」。
2. 回到管理端打开「模型与成本」并刷新，筛选「工单分流」。同一个请求号下有 `refund#1` 和 `refund#2` 两条记录。画布试运行不会生成用量记录。
3. 将「本机简报」设为默认。重新提交并刷新，确认新请求的模型为 `compact-demo`，历史记录仍显示 `echo-demo`。两个模型均在本机按字符模拟 Token 和费用，不连接外部服务。

![两轮退款处理的用量、请求号和模拟费用](assets/studio-costs.png)

## modelProvider

[企业脚手架](../examples/templates/studio-host.mjs)提供这个服务端辅助函数。准备获准的模型 ID 和密钥。下方费率只演示计算，请按企业合同填写人民币每百万 Token 单价。真实运行可能产生费用。

```js
import { modelProvider } from './studio-host.mjs'

const providers = [
  modelProvider({
    id: 'finance-ds-v1',
    name: 'DeepSeek',
    model: {
      protocol: 'deepseek',
      name: process.env.DEEPSEEK_MODEL,
      apiKey: process.env.DEEPSEEK_API_KEY,
    },
    rates: { inputPerMillion: 2, outputPerMillion: 6, cachedInputPerMillion: 0.5 },
  }),
]
```

首次开户时把 `providers` 交给 [onboard](onboarding.zh-CN.md)，每次启动时把相同的注册列表放入 `openEnterpriseHost` 的对应租户条目。直接使用 SDK 时传给 `createEnterpriseConsole({ tenant, store, studio, providers })`。OpenAI 兼容服务使用 `model: { protocol: 'openai', baseURL, name, apiKey }`，地址只能来自受信配置。[模型参数](agent-api.zh-CN.md#model)

## StudioProvider

自有推理服务也可以实现此接口。每个租户最多注册 32 项。

| 字段 | 约定 |
| --- | --- |
| `id` | 租户内唯一，1–64 位字母、数字、短横线或下划线。更换后端或模型时分配新 ID |
| `name`、`model` | 公开的供应商与模型标识，各最多 100 字符。不要填写密钥、私有 URL 或个人信息 |
| `rates` | 必填输入和输出单价，缓存读取单价可省略，默认与输入相同。所有单价为非负有限数 |
| `demo` | 可选。模拟执行应设为 `true`，费用单独展示 |
| `execute(ctx)` | 返回 `{ text, usage }` 或对应的 Promise。用量未知时传 `null`。在发起调用前执行 `await ctx.checkAccess()`，向下游传递 `ctx.signal` |

`ctx` 包含 `principal`、`app`、`requestId`、`nodeId`、`instruction` 和 `input`。同一请求可能包含并行节点、循环和子流程。宿主可结合租户、成员、应用、请求号与节点路径生成幂等键，例如对子流程的 `reviewer/step-1#2` 保留完整路径。请勿将密钥或敏感信息放进标识符。

### 核对多角色用量

[团队节点](runs.zh-CN.md#studiocontext)把同一份输入交给 2 至 4 个角色，再单独调用一次汇总 Agent。例如，节点 `review` 配有 `facts` 和 `risk` 两个角色。正常完成后，同一请求号下应有 `review/facts`、`review/risk` 和 `review/@lead` 三条用量记录。「运行调试」还会显示父节点 `review` 的总耗时。父节点不增加模型费用。角色名 `ctx.role` 只用于描述任务，授权仍依赖调用者身份。

## instance.apply

`instance` 是当前租户的控制台实例，`admin` 来自已验证的管理员会话。首次开户默认选中列表第一项并持久化 ID。已有企业首次添加供应商时需要管理员手动选择。

```js
const { version, models } = await instance.view(admin)
const id = 'finance-ds-v1'
if (models.provider !== id && models.providers.some(p => p.id === id)) {
  await instance.apply(admin, { type: 'provider', id, version })
}
const current = await instance.view(admin)
console.log(current.models.provider, current.models.receipts.slice(0, 5))
```

管理端也可通过 `POST /api/action` 提交相同命令，带管理员令牌和 `X-Console-Tenant`。暂停期间不能切换。并发变更返回 `REVISION_CONFLICT`，刷新并核对后再提交。切换影响正式和灰度流程，在途请求后续检查会拒绝继续执行。切换前发出的请求仍可能计费。已选供应商被移除时，Agent 步骤返回 `NOT_CONFIGURED`。从未选择且未注册供应商的租户可继续使用 `studio.agent`，旧接口只返回文本，无法统计用量。

## estimateTokenCost

```js
import { estimateTokenCost } from '@yuhangwu97/dsh-app-sdk'

const cost = estimateTokenCost(
  { inputTokens: 1000, outputTokens: 200, totalTokens: 1200, cacheReadTokens: 400 },
  { inputPerMillion: 2, outputPerMillion: 6, cachedInputPerMillion: 0.5 },
)
// (600 × 2 + 400 × 0.5 + 200 × 6) / 1_000_000 = 0.0026
```

输入包含缓存读取。用量缺失，或缓存单价不同但缺少缓存计数时，返回 `null`。输入和输出之和不等于总量、缓存读取超过输入等非法数据会报错。

`models.receipts` 只保留本企业最近 500 条随成功运行一起保存的 Agent 记录，含时间、应用、版本、请求号、节点、供应商、模型、用量、模拟标记和预估金额，不保存提示词和回复。一条记录可汇总多次模型调用。失败、中断、保存冲突和窗口外的用量需从供应商或宿主日志核对。面板不会自动扣款。需要硬预算时，在宿主执行器中先用 `reserve` 预占，再按可信回执用 `settle` 对账，详见[发布与预算](publishing.zh-CN.md)。
