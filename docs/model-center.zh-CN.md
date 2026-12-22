# 模型路由与成本管理

**v0.11.0 未发布候选（`main` 源码）**。同一个 SDK 服务可以为不同企业注册不同模型。管理员可选择企业默认路由、启停路由、为已安装应用指定覆盖或主备策略。平台启用模型管理后，租户管理员可在「模型与成本」维护动态供应商和模型。用量记录标明各节点实际使用的路由。

## 启用模型管理

新装生产 Studio 时，`freshSessions` 在受保护的 `.studio/sessions.json` 顶层生成独立的 `modelManagement.key`。通过接入向导新建并接入真实模型的本机私有实例将密钥写入同一文件的 `resources.modelManagement.key`。公开示例和纯模拟实例不启用模型管理。

旧实例不自动写入模型管理配置。如需启用，由部署者手动添加 `modelManagement`，生产实例放在配置根级，本机私有实例放在 `resources` 下，然后重新部署。静态路由继续使用原配置的端点。

```json
{
  "modelManagement": {
    "key": "<64 位小写十六进制字符>",
    "openAIBaseURLs": ["https://api.openai.com/v1", "https://models.example.org/v1"]
  }
}
```

`key` 填写独立随机生成的主密钥，编码为 64 个小写十六进制字符。所有副本使用同一主密钥，妥善保护主密钥与租户数据的备份，以便一并恢复。主密钥不得与其他凭据共用。丢失会导致已保存的供应商密钥无法恢复，禁止直接替换主密钥。轮换上游凭据时走管理后台。供应商 API Key 用于访问上游模型，应用 API Key 用于调用已发布应用。配置文件和密钥应远离版本库、镜像和日志。[应用 API Key](api-keys.zh-CN.md)

动态供应商仅支持 DeepSeek（`deepseek`）、Claude（`anthropic`）、Gemini（`gemini`）、智谱（`zhipu`）和 OpenAI 兼容服务（`openai`）。省略 `openAIBaseURLs` 时，默认只允许 `https://api.openai.com/v1`。显式清单（包括空清单）替换默认值，仅允许与清单条目精确匹配的 HTTPS 根地址。仍需使用 OpenAI 时，把官方根地址列入清单。通义千问选 `openai`，使用获准的阿里云百炼根地址与 `tokenField: 'max_tokens'`。供应商的协议和根地址在创建时固定。需要变更时新建供应商和替代路由，再切换受影响的应用。[网关协议](model-gateway.zh-CN.md#modelgatewayroute)

SDK 宿主向 `createEnterpriseConsole` 传入 `modelManagement: { key, openAIBaseURLs }`，其中 `openAIBaseURLs` 可省略。已经启用 Studio 预算的宿主必须让动态路由纳入静态路由所用的同一租户、存储和预算策略，在 `modelManagement` 内设置以下可选回调。[Studio 预算](studio-budget.zh-CN.md)

```js
const instance = createEnterpriseConsole({
  tenant, store, studio, providers,
  modelManagement: {
    key, openAIBaseURLs,
    wrapProviders: providers => createStudioBudget({ tenant, store, providers, budget, managedRoutes: true }).providers,
  },
})
```

## 管理动态模型

服务端启用模型管理后，目录变更无需重启即可生效。每个租户最多有 32 个动态供应商，静态和动态模型路由合计最多 32 条。

1. 用租户管理员账号进入「模型与成本」下的「供应商与模型管理」。选用获准协议创建供应商，并填入该供应商的上游 API Key。多个模型可共用同一个供应商和凭据。
2. 在该供应商下添加模型，填写上游模型 ID 和合同约定的人民币每百万 Token 费率，按需限定应用白名单与执行上限。要使用该路由，请启用后手动设为企业默认或分配给获准的应用，再核对正式和灰度实际选路。[路由操作](#instanceapply)
3. 取得计费授权后，对已启用的动态模型做一次探测。探测只发一条固定短输入的非流式请求，回执不含上游回复文本。记录请求号。失败或结果不明时，按原请求号核销供应商账单，原请求不重发。[费用计算](#estimatetokencost)
4. 在上游生成新凭据并保留旧 Key 有效，在后台轮换后探测并核对受影响模型，确认后到供应商处撤销旧 Key。后台轮换不会直接撤销上游凭据。回滚时在后台再次轮换至仍有效的 Key，并重新核对受影响的路由。
5. 变更在用路由前，核对在途运行、队列任务及断点。受影响的绑定可能失效，已派发的调用仍可能计费。按原请求号对账，按需重新发布受影响的受保护知识版本以更新绑定。删除模型前，若它是默认路由则先切换默认路由，再迁移或清除使用该模型的应用覆盖与主备策略，并处理其他引用。删除供应商前先移除使用它的模型。[上线验收](sdk-rollout.md)

## v0.9.0 候选功能

- **费用试算**。手填调用次数及每次输入、输出和缓存读取 Token，或从最近最多 500 条用量回执中剔除探测，取授权范围内的业务样本。对同一组可比较用量按各路由现行费率复算，标明租户与应用的授权范围、模拟用量和费用未知。整个试算只做费率计算，上游调用数为零。模型质量以业务评测为准，实际计费以供应商账单为准。
- **历史探测状态**。读取最近最多 1,000 条审计事件和 500 条用量回执，按请求号关联，每条动态路由显示最近最多 5 次探测。结果无法确认时显示未知。最近一次通过已满 24 小时，或此后启停路由、编辑模型、轮换供应商凭据时，提示重新验证。提示仅供参考，不阻止选路、不自动探测或切换模型。管理员取得计费授权后可手动探测。
- **路由变更预览**。切换企业默认、启停路由或设置、清除应用覆盖前，预览受影响应用，提醒受影响的受保护知识流程在路由可用后重新发布。管理员确认后提交变更。[手工验收](sdk-rollout.md)

## v0.10.0 候选功能

- **模型评测**。管理员为已启用、已发布的应用选择同组模型，用同一指令和样本比较模型直出，先匿名打分，再查看模型身份、合格率和预估费用。评测可能计费，提交前核对预算并确认，禁止输入敏感内容。[评测操作与工单示例](model-evaluation.zh-CN.md)
- **智能路由**。管理员根据盲评结果另行配置应用主备策略，可选主路由优先，或输入、输出费率和较低者优先。只在派发前切换到已获权的可用候选。[评测后配置路由](model-evaluation.zh-CN.md#再配置智能路由)

## instance.manageModel

用同租户已验证的管理员身份调用 `instance.manageModel(admin, cmd)`。通过 `POST /api/models` 提交 JSON 格式的 `cmd`，必须带上 `Content-Type: application/json`、与控制台同源的 `Origin`、与认证租户一致的 `X-Console-Tenant` 和 `Authorization: Bearer <admin-session-token>`。每条命令都提交 `type` 与当前控制台快照的 `version`，可从 `instance.view(admin)` 或 `GET /api/state` 获取。遇到 `REVISION_CONFLICT` 时先刷新并核对现状，再决定下一步。默认路由、应用分配和启停仍走 [`instance.apply`](#instanceapply)。

| `type` | 除 `type` 和 `version` 外的字段 |
| --- | --- |
| `vendorCreate` | `id`、`name`、`protocol`、`apiKey`，仅 `openai` 可选 `baseURL` |
| `vendorRename` | `id`、`name` |
| `vendorRotate` | `id`、`apiKey` |
| `vendorRemove` | `id` |
| `modelCreate`、`modelUpdate` | `id`、`vendor`（供应商 ID，`modelUpdate` 须沿用原供应商）、`name`、`model`（上游模型 ID）、`rates`。可选 `apps`、`maxOutputTokens`、`timeoutMs`、`maxConcurrent`、`responseModels`、`tokenField` |
| `modelRemove`、`modelProbe` | `id`（模型 ID） |

`rates` 中填写 `inputPerMillion` 和 `outputPerMillion`。合同单列缓存读取价时填写 `cachedInputPerMillion`。省略 `apps` 时，租户内通过授权的应用均可使用该路由。OpenAI 兼容服务有指定输出上限字段要求时设置 `tokenField`。[网关字段](model-gateway.zh-CN.md#modelgatewayroute)

`modelProbe` 受理后的成功或失败回执为 `{version, probe: {ok, requestId, app, latencyMs?, usage?, code?}}`。成功时返回 `latencyMs` 和 `usage`，失败时返回 `code`。预算对账使用 `nodeId = 'catalog-probe'` 和 `revision = 1`，`app` 取 `apps` 限制列表的第一项，省略 `apps` 时取 `'catalog-probe'`。

## 手工验收清单

记录候选提交号、目标租户、账号角色、路由 ID、请求号和脱敏回执。只在目标环境明确获准后进行可计费检查。

- 省略配置时确认静态路由仍走原端点。在全部副本启用管理后，创建一个供应商及两个共用它的模型，核对各副本读取同一租户配置。
- 确认普通成员、无权跨租户管理员、过期 `version` 和未授权的自定义根地址均被拒绝。核对回读、审计和日志无密钥值。
- 核对企业默认、应用覆盖和路由启停，确认停用的模型不能探测，已分配的模型及仍有模型在用的供应商不能删除。
- 对获准探测核对仅派发一次、回执无上游回复文本，按配置费率复算预估费用。启用预算的宿主还要核对动态应用调用在同一预算内预占和对账。
- 在新旧 Key 均有效时演练轮换和回滚。按原单核对受影响的在途和队列任务，涉及受保护知识时在重新发布后核对绑定。

此清单针对候选版本，实际供应商调用和计费待目标环境验收。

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
| `protocol` | 可选公开标识。控制台只公开 `deepseek`、`openai`、`anthropic`、`gemini` 或 `zhipu` |
| `apps` | 可选应用授权名单，应用 ID 格式与 `id` 相同。省略时允许所有应用，空名单禁止所有应用 |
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

`provider` 修改企业默认路由。`providerToggle` 可以停用已注册的路由，包括正在使用的路由，设 `enabled: true` 可恢复。应用无主备策略时，`appProvider` 为已安装应用选择启用且已授权的路由，设 `id: null` 可移除覆盖，让应用重新继承当前企业默认路由。

```js
const id = 'finance-ds-v1'
const app = 'expense-review'
await instance.apply(admin, { type: 'appProvider', app, id, version: (await instance.view(admin)).version })
await instance.apply(admin, { type: 'providerToggle', id, enabled: false, version: (await instance.view(admin)).version })
await instance.apply(admin, { type: 'appProvider', app, id: null, version: (await instance.view(admin)).version })
```

管理端可通过 `POST /api/action` 提交这些命令，带管理员令牌和 `X-Console-Tenant`。仅租户管理员可修改。每次写入都须提交控制台当前 `version`，由服务端执行 CAS 校验。收到 `REVISION_CONFLICT` 后先刷新并核对。租户暂停时仍可停用路由，启用或更改选择前须恢复租户。

`models.provider` 是企业默认路由，`models.disabled` 列出已停用的路由 ID，`models.overrides` 以 `{ app, provider }` 列出显式覆盖。空列表省略。审计记录操作者、时间和受影响的 ID。`providerToggle` 记录 `enabled`，`appProvider` 记录选中的 `provider`，移除覆盖时记录 `null`。模型配置、地址和密钥保留在服务端。

`{ type: 'smartRoute', app, policy, version }` 为已安装应用配置主备策略。`policy` 传 `{ primary, backup, mode }`，`mode` 为 `priority` 或 `economy`，传 `null` 清除。策略优先于应用覆盖及企业默认，生效时禁止改该应用的覆盖。清除后恢复该应用原来的路由选择规则。策略变更写入审计 `actions`。[策略和回执字段](model-evaluation.zh-CN.md#再配置智能路由)

同一应用的正式和灰度流程使用相同的选路规则。无主备策略时，路由停用或不存在会使 Agent 节点和团队节点返回 `NOT_CONFIGURED`。应用不在该路由的授权名单中时返回 `DENIED`。失效的覆盖会保留，直到管理员改选、移除覆盖或恢复对应路由。移除覆盖后，如果继承的路由也不可用，应用仍无法调用模型。租户没有默认选择且未注册路由时，未设覆盖的应用仍可用只返回文本的 `studio.agent`。

路由变化后，受影响的在途请求在下次检查时停止，相应断点也会失效。已经发出的调用仍可能计费。受影响的受保护知识流程须在路由恢复可用后重新发布，以绑定最新路由版本。调整单个应用的覆盖或策略只影响该应用。修改默认路由仅影响继承默认路由的应用。核对路由启停的影响时，须包括使用该路由作为主备的策略应用。

## estimateTokenCost

```js
import { estimateTokenCost } from '@yuhangwu97/dsh-app-sdk/governance'

const cost = estimateTokenCost(
  { inputTokens: 1000, outputTokens: 200, totalTokens: 1200, cacheReadTokens: 400 },
  { inputPerMillion: 2, outputPerMillion: 6, cachedInputPerMillion: 0.5 },
)
// (600 × 2 + 400 × 0.5 + 200 × 6) / 1_000_000 = 0.0026
```

输入包含缓存读取。用量缺失，或缓存单价不同但缺少缓存计数时，返回 `null`。输入和输出之和不等于总量、缓存读取超过输入等非法数据会报错。

`models.receipts` 保留本企业最近 500 条用量记录，包括随成功运行一起保存的 Agent 节点用量和成功的动态模型探测。Agent 记录含时间、应用、版本、请求号、节点、供应商、模型、用量、模拟标记和预估金额，不保存提示词和回复。一条记录可汇总多次模型调用。失败、中断、保存冲突和窗口外的用量需从供应商或宿主日志核对。面板显示预估费用。需要硬预算时使用 Studio 预算适配器，或在宿主执行器中先用 `reserve` 预占，再按可信回执用 `settle` 对账。[Studio 预算](studio-budget.zh-CN.md) · [发布与预算](publishing.zh-CN.md)
