# 企业模型网关

用 `createModelGateway` 把审核过的模型注册到一家企业的「模型与成本」。员工调用已发布的应用，每个 Agent 步骤按选定路由发送一次非流式文本请求。v0.11.0 未发布候选可由管理员为应用设置主备策略，只在派发前选路。派发后不重试或切换供应商。流程中的分支、插件和审批仍由工作台执行。[模型评测与智能路由](model-evaluation.zh-CN.md)

## 从企业脚手架接入

1. 按 [Docker 生产配置](studio-deploy.zh-CN.md)准备 `production` 实例并配置企业身份。以应用 ID 为 `minutes` 的「会议纪要」为例，先确认员工获准运行该应用，企业允许将流程指令和上游输入发送至目标模型。输入可能包含知识库内容或其他节点的输出。
2. 在受保护的 `.studio/sessions.json` 顶层加入下面的 `routes` 属性，保留原有登录和授权配置。把占位符换成获准的模型 ID 和供应商密钥，按合同填写人民币每百万 Token 费率。JSON 里的值是字面量。切勿把文件加入版本库、镜像、前端或日志。
3. 运行 `npm run deploy`。新装 Docker 实例或首次添加路由时，进入「模型与成本」，将 `ds-minutes-v1` 设为默认模型。再次部署会保留已选路由 ID。无应用覆盖或主备策略时，正式版和灰度版都继承企业默认值。这条路由只允许 `minutes` 的 Agent 步骤调用。
4. 在画布预览指令，不会调用模型。确认可计费后，才从员工页提交一次非敏感输入。记下请求号，在「运行调试」核对路径，再在「模型与成本」核对各节点用量和预估金额。

```json
{
  "routes": [{
    "id": "ds-minutes-v1",
    "name": "DeepSeek",
    "protocol": "deepseek",
    "model": "<approved-model-id>",
    "apiKey": "<provider-secret>",
    "apps": ["minutes"],
    "timeoutMs": 20000,
    "maxOutputTokens": 1024,
    "maxConcurrent": 4,
    "rates": { "inputPerMillion": 2, "outputPerMillion": 6, "cachedInputPerMillion": 0.5 }
  }]
}
```

供应商密钥用于服务器访问模型。[应用 API Key](api-keys.zh-CN.md)用于业务系统调用已发布应用，两者独立。更换静态密钥后重新部署并确认所有实例都已更新，再撤销旧密钥。需要按次读取密钥时使用下面的 SDK 方式。

## createModelGateway

`createModelGateway({ tenant, routes })` 在服务端检查配置，返回只读的 `{ tenant, providers }`。供应商对象向管理层提供 `protocol` 和可选的只读应用白名单 `apps`。端点和凭据仅用于服务端路由内部。示例假定宿主已有[企业专属存储](onboarding.zh-CN.md)。同一企业的多个请求复用一个网关。为其他企业单独创建，分别配置凭据和路由。构造网关不向上游发送请求。

```js
import { createEnterpriseConsole, createModelGateway } from '@yuhangwu97/dsh-app-sdk/tooling'

const gateway = createModelGateway({
  tenant: 'east',
  routes: [{
    id: 'corp-v1', name: 'Enterprise AI',
    protocol: 'openai', baseURL: 'https://models.example.org/v1',
    model: 'approved-chat',
    responseModels: ['approved-chat', 'approved-chat-2026-01'],
    apiKey: () => process.env.EAST_MODEL_KEY,
    rates: { inputPerMillion: 2, outputPerMillion: 6 },
    apps: ['minutes', 'triage'],
  }],
})
const instance = createEnterpriseConsole({ ...gateway, store: eastStore })
```

通过 Node.js 脚本自行开户时，把 `gateway.providers` 传给 [onboard](onboarding.zh-CN.md) 和 `openEnterpriseHost` 对应的租户。`onboard` 首次开户同时传入路由时会选中第一项。已开户企业由管理员选择路由。更换后端或模型时分配新 ID，先注册新旧两项，再切换并核对，处理策略等引用后移除旧项。运行所需路由缺失时，调用返回 `NOT_CONFIGURED`。[切换模型](model-center.zh-CN.md#instanceapply)

## ModelGatewayRoute

每个租户可注册 1 至 32 条路由。`tenant`、`id` 和应用 ID 均为 1 至 64 位字母、数字、短横线或下划线。静态路由仍从受信服务端配置读取。平台启用模型管理后，租户管理员也可维护动态供应商与模型。[企业模型管理](model-center.zh-CN.md#启用模型管理)

| 字段 | 行为 |
| --- | --- |
| `id`、`name`、`model` | 租户内唯一的路由 ID、公开名称和上游模型 ID。后二者最长 100 字符，模型 ID 限无空格的可见 ASCII |
| `protocol` | `deepseek` 固定访问 [DeepSeek Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion/)，发送 `max_tokens`。`zhipu` 以相同请求格式访问智谱固定端点。`anthropic` 和 `gemini` 使用各自原生 REST API。`openai` 使用可配置的 Chat Completions 端点 |
| `baseURL`、`tokenField` | 仅 `openai` 适用。必须提供受信 HTTPS 根地址，自动追加 `/chat/completions`，禁止凭据、查询参数、片段和重定向。默认按 [OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) 发送 `max_completion_tokens`。只支持旧字段的兼容服务可指定 `max_tokens` |
| `apiKey` | 静态密钥或 `(signal) => string \| Promise<string>`。按次读取的函数应响应取消信号。密钥限 1 至 4096 个无空格的可见 ASCII 字符 |
| `apps` | 可选，1 至 256 个允许使用此路由的应用 ID。省略时允许该租户所有已获权应用。调用前后都复核应用权限 |
| `knowledgeJsonMode` | 启用后，受保护知识问答与显式传入 `responseFormat: 'json'` 的结构化请求均向上游请求 `response_format.type=json_object`。沿用原字段名及各协议默认值，普通文本请求保持原行为。`deepseek` 默认启用，`openai` 和 `zhipu` 可在确认模型支持时开启。`anthropic` 和 `gemini` 只接受省略或 `false`。知识问答仍须通过答案、引用与权限检查。[DeepSeek JSON 输出](https://api-docs.deepseek.com/guides/json_mode/) · [Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) |
| `responseModels` | 可选，允许上游返回的模型 ID 列表，1 至 32 项。默认只接受 `model` 本身。若服务把别名解析为固定快照，明确列出可接受的快照 ID |
| `rates` | 必填 `inputPerMillion`、`outputPerMillion`，可选 `cachedInputPerMillion`。使用非负有限数，示例价仅用于说明 |
| `timeoutMs` | 100 至 120000 毫秒，默认 30000，包含取密钥、权限检查、网络与响应读取。员工 HTTP 服务另有整次流程 60 秒期限，先到者生效 |
| `maxOutputTokens` | 1 至 16000，默认 2048。回复需为完整的单条助手文本，最多 16000 字符，整个 JSON 响应不超过 512 KiB |
| `maxConcurrent` | 每个网关实例每条路由同时执行 1 至 256 个请求，默认 4。超出立即拒绝。多实例总限额由宿主统一控制 |

升级后，使用非默认 `maxOutputTokens`（默认 `2048`）或非默认 OpenAI `tokenField`（默认 `max_completion_tokens`）的受保护知识流程需重新发布版本。

## Anthropic、Gemini、智谱与通义千问

- **Anthropic（`anthropic`）** 向 `https://api.anthropic.com/v1/messages` 发送 `POST`，使用 `x-api-key`、`anthropic-version: 2023-06-01`、顶层 `system`、一条用户消息和 `max_tokens`。只接收 `end_turn` 和文本块。输入量为 `input_tokens + cache_creation_input_tokens + cache_read_input_tokens`，输出量为 `output_tokens`。缓存读取按缓存输入费率估算，缓存写入归入普通输入费率。现有费率模型无单独的缓存写入费率。[Claude Messages 官方文档](https://platform.claude.com/docs/en/api/messages/create)。
- **Gemini（`gemini`）** 向 `https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent` 发送 `POST`，使用 `x-goog-api-key`、`systemInstruction`、`contents` 和 `generationConfig`。模型名须以 ASCII 字母或数字开头，仅含 ASCII 字母、数字、点、短横线和下划线。网关只接收一条 `STOP` 候选，过滤思考文本，并按 `responseModels` 或请求模型名复核 `modelVersion`。输入量为 `promptTokenCount`，已包含缓存读取量 `cachedContentTokenCount`。输出量为 `candidatesTokenCount + thoughtsTokenCount`，输入与输出之和须等于 `totalTokenCount`。[Gemini generateContent 官方文档](https://ai.google.dev/api/generate-content)。
- **智谱（`zhipu`）** 固定访问 `https://open.bigmodel.cn/api/paas/v4/chat/completions`，使用 Bearer 认证、`max_tokens` 和既有 Chat Completions 解析。[智谱 OpenAI 兼容文档](https://docs.bigmodel.cn/cn/guide/develop/openai/introduction)。
- **通义千问** 使用 `protocol: 'openai'` 和 `tokenField: 'max_tokens'`，填写阿里云百炼对应地域的 Workspace 根地址。网关追加 `/chat/completions`。下方以新加坡地域为例。[阿里云 OpenAI 兼容文档](https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope)。

Anthropic 和 Gemini 以文本接收知识片段，工作流继续对返回文本核验证据。两种协议均拒绝覆盖端点、启用 JSON 模式、调用工具、接收截断回复或接受不一致的用量。Anthropic 将上游返回的缓存量累加至输入量。Gemini 思考 Token 数缺省时按零计。缓存读取量缺省时记为未知，缓存费率和普通输入费率不同时无法估算金额。智谱预设也使用固定端点，所有路由均拒绝重定向。

把模型、版本和 Workspace 占位符替换为已审核的值，并按人民币每百万 Token 填写各项 `contractRates`。配置已按官方文档静态核对，真实请求与计费尚未实测。

```js
const routes = [
  {
    id: 'claude-minutes', name: 'Claude', protocol: 'anthropic',
    model: '<approved-claude-model>', apiKey: () => process.env.ANTHROPIC_API_KEY,
    apps: ['minutes'], rates: contractRates.claude,
  },
  {
    id: 'gemini-minutes', name: 'Gemini', protocol: 'gemini',
    model: '<approved-gemini-slug>', responseModels: ['<approved-gemini-model-version>'],
    apiKey: () => process.env.GEMINI_API_KEY, apps: ['minutes'], rates: contractRates.gemini,
  },
  {
    id: 'glm-minutes', name: 'GLM', protocol: 'zhipu',
    model: '<approved-glm-model>', apiKey: () => process.env.ZHIPU_API_KEY,
    apps: ['minutes'], rates: contractRates.zhipu,
  },
  {
    id: 'qwen-minutes', name: 'Qwen', protocol: 'openai', tokenField: 'max_tokens',
    baseURL: 'https://<workspace-id>.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1',
    model: '<approved-qwen-model>', apiKey: () => process.env.DASHSCOPE_API_KEY,
    apps: ['minutes'], rates: contractRates.qwen,
  },
]
```

## 根据请求号排查

| 错误码 | 检查项 |
| --- | --- |
| `INVALID_INPUT`、`NOT_CONFIGURED` | 启动配置不合法、未选路由或无法读取密钥。核对服务器配置，避免打印凭据 |
| `DENIED` | 租户、应用范围或运行者权限不匹配，或运行期间权限发生变化 |
| `TENANT_BUSY`、`MODEL_LIMIT` | 本实例并发已满、上游限流或生成达到输出上限。结合并行节点数核对 |
| `ABORTED`、`MODEL_UNAVAILABLE` | 请求中止、超时、网络故障或上游非成功响应。核对证书、出口和供应商记录 |
| `MISSING_RECEIPT`、`INVALID_OUTPUT` | 上游没有返回 `usage` 或 `usageMetadata`，或模型、文本、结束原因、用量不符合约定。确认输入量和输出量均为正整数，两者之和等于总量。缓存命中量允许为零，不能超过输入量 |

「模型与成本」保留最近 500 条用量记录。静态路由回执随成功运行保存，展示配置的模型 ID，使用主备策略的回执可带 `routeReason`。输入包含缓存命中，缓存单价不同时缺少命中量会显示未知金额。超时、撤权、后续步骤失败或保存冲突时，上游可能已计费。按原请求号核对供应商账单，结果未知时保留原单，勿重发。企业预算由接入的预算适配器执行。[费用计算](model-center.zh-CN.md#estimatetokencost) · [Studio 预算](studio-budget.zh-CN.md)
