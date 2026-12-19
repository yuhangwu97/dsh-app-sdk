# 本人报销进度

员工只填报销单号。工作台从已验证的会话取得企业和员工 ID，向企业财务系统查询，只显示单号、进度、单据版本和财务回执号。该连接器只读，适用于财务系统已提供下列查询接口的企业。

## 财务服务契约

服务端向固定的 HTTPS 根地址追加 `/tenants/{tenant}/users/{user}/expenses/{expenseId}`，发送带 Bearer 凭据的 GET 请求。财务服务须核验调用权限和单据实际归属，按库中记录返回企业和员工 ID，不能直接回显路径参数作为归属证明。

例如，企业 `east` 的员工 `lin` 查询 `BX-2026-001`，财务服务应以 HTTP 200 返回单条 JSON 记录。以下值仅说明响应格式。

```json
{
  "tenant": "east",
  "user": "lin",
  "expenseId": "BX-2026-001",
  "status": "已提交",
  "revision": 3,
  "reference": "FIN-2026-489"
}
```

- `tenant`、`user`、`expenseId` 必须逐项与当前会话及请求一致。缺失、错配、未授权及上游 401、403、404 都返回 `DENIED`。
- 编号限 1 至 128 位 ASCII 字母、数字、下划线、短横线或点，首位不能为点。`status` 最长 64 字符，以文字或数字开头，可包含空格、点、下划线和短横线。`revision` 是正整数。`reference` 是财务服务签发的回执编号，必填。缺失有效进度、版本或回执时拒绝展示结果。
- 工具仅返回 `{"expenseId":"BX-2026-001","status":"已提交","revision":3,"reference":"FIN-2026-489"}`。归属字段、金额、发票、备注和附件全部排除。需要展示单据时，直接使用工具输出。知识库和模型回答可另行解释制度。

## 从 Studio 接入

将以下条目合并到受保护的 `.studio/sessions.json` 的 `connectors` 数组中。示例中的地址、令牌、应用、成员和单号都需要替换。只在服务端保存凭据。

```json
{
  "kind": "expense",
  "id": "expense",
  "name": "本人报销进度",
  "revision": "r1",
  "apps": ["claims"],
  "baseURL": "https://finance.example.org/api",
  "token": "REPLACE_ON_SERVER",
  "grants": [{ "user": "lin", "ids": ["BX-2026-001"] }]
}
```

按[工作台部署指南](studio-deploy.zh-CN.md)加载配置。管理员在[连接器市场](connector-market.zh-CN.md)批准后，给员工授予应用运行权限。在 `claims` 应用中选择 `connector-expense`，把员工填写的单号直接传给插件节点，再发布应用。不要将整段问题或检索结果作为单号。

要把制度与报销进度放在同一页，请在「受保护知识问答」选择已授权的知识来源，在「附加查询」选择已批准的 `connector-expense`，再发布。员工页专用字段对应 `POST /api/apps/claims/run` 中可选的 `lookupId`。请求只有 `input`、`requestId` 时只问知识。带单号时先检索，再按单号读取财务系统，通过后才调用模型。提交结果前会再次读取并比较单据，财务系统应为同一版本返回稳定的回执编号。发生撤权或单据变化时不返回本次结果，已经发生的模型费用仍需核对。

响应中的 `businessReceipt` 独立于 `output` 和 `citations`。专用字段与回执不进入模型请求。请勿在问题正文手工粘贴单号或个人信息。查询断点或恢复时要保留原问题和单号，不能换成另一张单据。

静态授权随服务启动载入，适合少量明确授权的单据。更换授权策略时更新绑定的 `revision` 并重新批准和发布。绑定版本和财务响应中的单据版本彼此独立。

## 复用企业的实时授权

已有鉴权服务时，将下方回调作为 [Studio 服务端绑定](connector-market.zh-CN.md#createstudioconnectors)的 `authorize` 和 `token`，替换静态授权和令牌。直接使用 SDK 的应用可复用同一套回调。

```js
import { expenseStatusTool } from '@yuhangwu97/dsh-app-sdk/connectors'

const expense = expenseStatusTool({
  tenant: 'east',
  baseURL: 'https://finance.example.org/api',
  authorize: (who, id) => grants.canReadOwnExpense(who, id),
  token: (who, signal) => vault.expenseReadToken(who, signal)
})
```

上例中的 `grants` 和 `vault` 由宿主提供。授权回调须按企业、员工和具体单号核实当前权限，读取前后均须明确返回 `true`。凭据回调按当前用户获取短期只读令牌。通过 [createAgent](agent-api.zh-CN.md#createagent) 注册时传入 `tools: [expense]` 和 `requiredTools: [expense.name]`，工具只接收 `{ id: 'BX-2026-001' }`。DSH 运行回执说明工具已执行，财务回执号来自返回值的 `reference`。

上线前请用本人已授权单、他人单、跨企业同号单及撤权后的原单分别核验。只有第一种应返回上述四项。财务服务不支持该归属契约时，请先在服务端完成字段映射和归属校验。
