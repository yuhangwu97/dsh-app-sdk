# 企业连接器市场

企业管理员在工作台的「连接器市场」按名称、字段、分类和接入状态查找只读连接器。业务后端负责绑定资源、目的地址、凭据和授权规则。应用设计者只需把记录 ID 传给插件节点。

## 用接口文档生成查询应用

已有工单、合同或售后系统，且每次按单号返回一条记录时，可以直接在浏览器配置。只发布查询应用无需模型、知识库或业务代码。

1. 在企业项目目录运行 `npm run connectors`，打开终端显示的本机链接。选择身份和应用 ID。在已部署的 Studio 中也可以先打开「连接器市场 → 设计连接器」完成第 2、3 步，再导出映射草稿交给部署管理员。
2. 导入脱敏的 OpenAPI 3.0／3.1 JSON 或 YAML，或点「载入示例」。选择 `getTicket`。其中 `tenantId` 取当前企业，`employeeId` 取当前员工，`ticketId` 取员工输入的单号。`lang` 可留空或绑定固定值。管理员单独设置服务根地址，文档中的服务器地址不会自动生效。
3. 选择返回记录中的企业、员工和单号字段。勾选 `status`、`priority` 和 `updatedAt`，将 `status` 改名为 `progress`。用样例响应预览，确认内部备注未输出。把样例中的员工改为另一人，预览应拒绝返回结果。文档和样例交给当前设计服务解析，预览不请求上游。只使用脱敏样例。
4. 在部署主机的向导中继续，或导入上一步生成的 `*.connector.json`。草稿保留接口路径、所选操作和字段映射，按内部资料保管。重新填写固定值、HTTPS 根地址、只读 Bearer 凭据、获准员工和单号。选择「核验第一张单据」并确认会把凭据和首个单号发往所填业务系统，浏览器只接收核验结论。保存写入私有 `.studio/`，在确认目标和备份后执行 `npm run deploy`。
5. 进入「连接器市场」核对应用、操作和返回字段，批准后点「创建查询应用」，用相同应用 ID 创建草稿。已有应用可直接在「Agent 编排」选用该连接器。到发布中心核对权限并发布。用真实获权员工查一条已授权记录，再以未授权单号核对拒绝；在可观测性中心按请求复核。

向导目前支持单个 GET 查询，恰好一个参数取单号，其他路径和查询参数可绑定会话身份或固定值。需要 200 JSON 对象响应，支持顶层记录和可识别的对象包装（如 `data`）。响应必须包含三个可相互区分的归属字段。最多选 16 个标量业务字段。服务端按应用、员工和具体单号验权，再核对上游返回记录的身份。列表、批量、写操作及需要自定义签名的接口请走专用适配；禁止把写操作伪装成 GET。

### 更换密钥或撤权

重新运行向导，选「管理已有资源」。选中单个连接器或知识来源后，可轮换凭据、撤销员工读取权限或移除资源。撤销最后一名读者会一并移除该资源。只有本实例匹配的备份才能恢复上一版单项配置，包括当时的授权和凭据。恢复前确认旧凭据仍有效。应用级授权需另行核对。变更保存后须重新部署并核对依赖应用的批准和发布状态。紧急撤权还应在当前运行的 Studio 撤销批准，按需在上游停用对应凭据。

## 从一条单据开始

1. 按[工作台指南](studio.zh-CN.md)启动本机演示，用管理员进入 `/#connectors`。打开「本机单据查询」的「体验步骤」，点「批准使用」，核对企业、应用范围和输出字段，确认批准。
2. 在「应用市场」安装「单据状态查询」，打开编排并发布。画布试运行只显示占位信息，实际查询发生在已发布应用。
3. 在员工页输入 `A41`，应返回 `{"id":"A41","category":"差旅报销","status":"已提交"}`。其他有效编号会被拒绝。示例不访问外部系统，也不调用模型。
4. 回到市场撤销授权，核对受影响的应用。依赖该连接器的正式版本会下线，仅灰度依赖时撤回灰度。重新批准后需要重新发布。

![企业连接器分类和授权状态](assets/studio-connectors.png)

本机连接器和模板供内存演示及 Docker 本机模式使用。生产市场中「待接入」表示只有接口说明，「待批准」表示宿主已绑定。已批准仍需通过成员、应用和具体资源的权限检查。

## 可接入的系统

| kind | 查询输入 | 允许输出 | 服务端准备 |
| --- | --- | --- | --- |
| `feishu` | 27 位字母数字文档编号 | id、title、revision | [飞书新版文档](https://open.feishu.cn/document/server-docs/docs/docs/docx-v1/document/get)的读取权限和文档访问权 |
| `dingtalk` | 普通账号 userId | id、name | [钉钉查询用户详情](https://open.dingtalk.com/document/development/query-user-details)的成员信息读权限 |
| `wecom` | 正整数部门编号 | id、name、parentId | [企业微信获取单个部门详情](https://developer.work.weixin.qq.com/document/path/95352)的部门可见范围与名称权限 |
| `gitea` | 正整数工单编号 | number、title、state | 固定 baseURL、owner 和 repo，不返回工单正文或合并请求 |
| [`order`](order-connector.zh-CN.md) | 本人订单号 | orderId、status、revision、reference | 销售只读接口，核对企业、员工与订单号 |
| [`expense`](expense-connector.zh-CN.md) | 本人报销单号 | expenseId、status、revision、reference | 财务只读接口，核对企业、员工与单号 |
| `openapi` | 员工输入的单号 | 选定并重命名的标量字段 | HTTPS 单条 GET，核对返回记录的企业、员工和单号 |
| `http` | 单条记录 ID | fields 中指定的标量字段 | HTTPS baseURL、含一个独立 `{id}` 段的 path、Bearer 令牌。GET 返回顶层字符串 id 必须匹配 |
| `postgres` | 单条记录 ID | fields 中指定的标量字段 | 自建服务提供只读连接池、schema 和 view，视图按企业与当前读者匹配 |

## parseStudioConnectorSettings

Docker 生产模式在受保护的 `.studio/sessions.json` 中增加下方顶层字段，保留原有 SSO、应用授权及其它设置，再按[部署指南](studio-deploy.zh-CN.md)重新部署。示例允许 `lin` 在应用 `expense` 查询 `A41` 的状态，须另行授予该成员运行应用的权限。响应若为 `{"id":"A41","status":"paid","notes":"private"}`，插件只返回 `{"status":"paid"}`。

```json
{
  "connectors": [{
    "kind": "http",
    "id": "claims",
    "name": "Claim status",
    "revision": "r1",
    "apps": ["expense"],
    "grants": [{ "user": "lin", "ids": ["A41"] }],
    "baseURL": "https://api.example.org",
    "path": "/claims/{id}",
    "fields": ["status"],
    "token": "REPLACE_ON_SERVER"
  }]
}
```

- 仅服务端调用 `parseStudioConnectorSettings(settings.connectors ?? [])`，将 JSON 转成绑定数组。脚手架已在 `studio-access.mjs` 中调用。最多 48 条，支持上表七种网络服务。不要把令牌放进 UI、模板或版本库。
- 每条绑定的 `id` 在企业内唯一，匹配 `^[a-z][a-z0-9_]{0,47}$`，保留 `demo`。插件 ID 为 `connector-` 加绑定 ID。公开名称 `name`、版本标记 `revision` 和应用列表 `apps` 不得含凭据。每个绑定列出 1 至 100 个应用。
- `grants` 按成员 ID 明确列出可读资源 ID，不支持通配符。记录编号限 1 至 128 个 ASCII 字母、数字、下划线、短横线或点，不能以点开头，部分厂商要求更严格。字段列表限定 1 至 16 个列名。响应字段值须为字符串、数字、布尔值或 null。
- 静态令牌和授权在服务启动时读取。需要实时撤权、短期令牌续期或数据库访问时使用下方 SDK 回调。更换目标、字段、适用应用或版本标记后要重新批准并重新发布。更换数据库连接、上游租户或授权策略也请更新 `revision`。

## createStudioConnectors

自建服务把绑定数组传给 `createEnterpriseConsole` 或脚手架 `createStudioHost` 的租户配置。下方复用已有企业存储、实时授权服务、密钥保管服务和只读连接池。

```js
import { createEnterpriseConsole } from '@yuhangwu97/dsh-app-sdk'

const instance = createEnterpriseConsole({
  tenant: 'east', store,
  connectors: [
    {
      kind: 'feishu', id: 'handbook', name: 'Handbook', revision: 'r2',
      apps: ['policy'], timeoutMs: 5000,
      authorize: (who, id) => grants.canReadDocument(who, id),
      token: (who, signal) => vault.feishu(who, signal),
    },
    {
      kind: 'postgres', id: 'claims', name: 'Claim status', revision: 'r1',
      apps: ['expense'], reader: readPool,
      schema: 'reporting', view: 'claims', fields: ['status'],
      authorize: (who, id) => grants.canReadClaim(who, id),
    },
  ],
})
```

`createEnterpriseConsole` 已调用 `createStudioConnectors({ tenant, bindings })`。自建插件宿主单独调用时，`catalog` 是管理员目录，`plugins` 是服务端执行器。不要重复注册。演示模式 `demo: true` 不能同时配置真实绑定。

管理员可在界面核对后批准，也可由持有已验证管理员身份的服务端处理下列操作。批准前核对受信配置与插件摘要。撤销传 `enabled: false`，同样读取最新快照。

```js
const snapshot = await instance.view(admin)
const plugin = snapshot.studio.plugins.find(p => p.id === 'connector-claims')
if (!plugin?.available) throw new Error('Missing binding')
await instance.apply(admin, {
  type: 'grant', id: plugin.id, pin: plugin.pin, enabled: true,
  version: snapshot.version,
})
```

管理端等价操作为 `GET /api/state` 获取 `connectors`、`studio.plugins`、`studio.grants` 与版本，向 `POST /api/action` 发送同一命令，携带管理员会话和 `X-Console-Tenant`。在画布添加「插件」并选择已批准的绑定，输入直接取自上一个节点或员工输入，插件指令不会覆盖查询 ID。视图使用 `tenant_id`、`reader_id`、`id` 三个文本列精确匹配，并独立配置数据库最小权限、行级策略与查询超时。详见[底层连接器](connectors.md)。

## dingtalkUserTool

可直接注册为 Agent 的只读工具。示例由宿主提供已验证的 `principal`、取消信号和会话复验函数。查询钉钉普通账号，检查返回的 userId，仅投影显示名与编号。

```js
import { dingtalkUserTool } from '@yuhangwu97/dsh-app-sdk/connectors'

const member = dingtalkUserTool({
  name: 'member_name', description: 'Read an allowed employee name', tenant: 'east',
  token: (who, signal) => vault.dingtalk(who, signal),
  authorize: (who, id) => grants.canSeeMember(who, id),
})
const result = await member.invoke({ id: 'zhangsan' }, { principal, signal, checkAccess })
```

## wecomDepartmentTool

读取企业微信单个部门，要求返回编号、名称和上级编号。不返回部门负责人或成员名单。

```js
import { wecomDepartmentTool } from '@yuhangwu97/dsh-app-sdk/connectors'

const department = wecomDepartmentTool({
  name: 'department', description: 'Read an allowed department', tenant: 'east',
  token: (who, signal) => vault.wecom(who, signal),
  authorize: (who, id) => grants.canSeeDepartment(who, id),
})
const result = await department.invoke({ id: '8' }, { principal, signal, checkAccess })
```

## 运行和排障

- 读取前后复验资源权限。授权服务必须明确返回 `true`。恢复[工作流断点](recovery.zh-CN.md)会重新读取并核对结果摘要，撤权或数据变化时拒绝继续。
- 默认超时 5 秒，`timeoutMs` 可设 1 至 60000 毫秒。限制出口目的地，禁用请求 URL、凭据和响应正文日志。钉钉与企业微信使用查询参数传令牌，应在代理和链路系统屏蔽。连接器不会自动重试或跟随重定向。
- `DENIED` 检查插件授权、成员、应用和资源范围。遇到 `INVALID_INPUT` 检查配置和记录编号。遇到 `INVALID_OUTPUT` 检查服务返回的 ID、字段、类型与大小。网络响应要求 HTTP 200 和 application/json，最大 256 KiB。节点输出最多 16000 字符。遇到 `TOOL_FAILED` 或 `ABORTED` 在服务端查供应商权限、限额及超时。
- 输出可流入后续模型、审批和断点。按场景最小化字段。外部标题及名称均应按不可信数据处理，避免用作工具指令。
