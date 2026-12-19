# 查询本人订单状态

员工填写一个订单号即可查到订单状态、版本及业务回执。企业和员工身份来自服务端已经验证的会话。订单系统按真实归属提供只读查询，订单数据无需写入知识库。

## 在 Studio 中使用

1. 配置 `order` 连接器，填写订单服务的 HTTPS 根地址、只读凭据、应用和每位员工允许读取的订单号。示例中的 `support` 是应用 ID，`employee` 是企业登录映射后的成员 ID。应用本身也需要向该成员开放。
2. 载入配置后，管理员打开「连接器市场」，搜索「本人订单状态」，核对应用、输出字段和配置版本，批准 `connector-order`。插件 ID 由 `connector-` 和连接器 ID 组成。
3. 只查订单时，给应用添加一个插件节点，选择已批准的订单连接器，发布后输入订单号。需要同时查询售后政策时，在「受保护知识问答」选择已授权的知识来源，将订单连接器设为「附加查询」，再发布。
4. 在已发布的员工页使用独立单号字段查询，或向 `POST /api/apps/support/run` 提交 `{"requestId":"support-001","input":"退货政策有哪些？","lookupId":"SO-2026-001"}`。缺少 `lookupId` 时只问知识。附加查询结果在 `businessReceipt` 中单独返回，专用单号及回执不会进入模型请求。请勿把单号或个人信息写入问题正文。

使用私有配置文件的部署可将以下示例合入 `.studio/sessions.json` 的 `connectors` 数组。替换所有占位值后按[工作台部署说明](studio-deploy.zh-CN.md)载入。权限策略改变时同步递增连接器的 `revision`，重新批准并发布。连接器配置版本与业务订单版本彼此独立。

```json
{
  "kind": "order",
  "id": "order",
  "name": "本人订单状态",
  "revision": "1",
  "apps": ["support"],
  "baseURL": "https://orders.example.org/api",
  "token": "REPLACE_ON_SERVER",
  "grants": [{ "user": "employee", "ids": ["SO-2026-001"] }]
}
```

## 订单服务契约

服务端在 `baseURL` 后追加 `/tenants/{tenant}/users/{user}/orders/{orderId}`，使用 Bearer 凭据发送 GET 请求。上游必须检查调用权限，并根据订单实际记录确认归属。禁止直接回显路径参数充当归属证明。

成功响应为 HTTP 200 和单条 JSON 记录。企业、员工和订单号必须与本次请求完全一致。

```json
{
  "tenant": "east",
  "user": "employee",
  "orderId": "SO-2026-001",
  "status": "已发货",
  "revision": 3,
  "reference": "OMS-2026-481"
}
```

仅 `orderId`、`status`、`revision`、`reference` 通过字段筛选。收货地址、电话、金额和其他字段不返回。订单号与回执编号长 1 至 128 位，仅允许 ASCII 字母、数字、下划线、短横线和点，首位不能是点。状态最长 64 字符，订单版本为正整数。归属缺失、错配、未授权、上游 401、403 或 404 均拒绝访问。

附加查询在模型调用前读取一次，随后在提交结果前复查。相同订单版本的回执号须保持稳定。如果订单状态或权限在运行中改变，本次不会返回答案或单据。已发出的模型调用仍须按原请求号核账。

## 使用现有业务鉴权

订单量较大时可在服务端调用 SDK，将企业鉴权服务及短期凭据接入原有工具桥。下例中的 `grants` 和 `vault` 由宿主提供。

```js
import { orderStatusTool } from '@yuhangwu97/dsh-app-sdk/connectors'

const order = orderStatusTool({
  tenant: 'east',
  baseURL: 'https://orders.example.org/api',
  authorize: (who, id) => grants.canReadOwnOrder(who, id),
  token: (who, signal) => vault.orderReadToken(who, signal)
})
```

注册到 [DSH Agent](agent-api.zh-CN.md#createagent) 时传入 `tools: [order]`，工具只接受 `{ id: 'SO-2026-001' }`。直接注册为模型工具后，投影出的四个字段可被模型读取。若要求订单状态独立于模型，应使用前述 Studio 受保护节点的附加查询。上线前分别核对本人获权订单、他人订单、跨企业同号订单及撤权后的原订单。
