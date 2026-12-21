# 企业连接器市场

企业管理员在「连接器市场」选择内置模板，或创建独立业务应用。详见[用 HTTP 连接器发布一个可调用的业务接口](http-actions.zh-CN.md)，包含企业认证、多步联查、条件分支、审批写入、回执、私有模板与 DSH 插件目录。以下章节介绍原有的 OpenAPI 查询模式。

[设计参考与取舍](connector-design-review.zh-CN.md)说明 DSH 复用范围、在线版本和授权边界。

## 在已部署的 Studio 接入业务 API

管理员打开「连接器市场 → OpenAPI 查询」。若尚未部署，可在企业模板运行 `npm run studio`，用本机内存演示练习下面的步骤。本入口演示两种合成工单接口，关闭后不保留配置，不向外部发送请求。

1. 选择服务地址、应用 ID、认证方式和数据授权范围。演示可使用默认值，授权范围选「按部门和角色授权」，勾选普通成员和客户服务部。成员 `yan` 在这个部门，`li` 不在。
2. 有文档时导入脱敏的 OpenAPI 3.0／3.1 JSON 或 YAML。没有文档时展开「手动配置 GET」，填写路径（如 `/tenants/{tenantId}/tickets/{ticketId}`）、查询参数和脱敏 JSON 响应。编辑器在浏览器本地提取字段结构，再交给同一个接口设计器。部署管理员单独指定服务地址。
3. 演示点「载入列表示例」并选择 `listTickets`。确认企业、员工来自会话，页码和每页条数分别映射到 `page` 和 `size`，`status` 取自员工筛选值。每页改成 3。选择归属字段 `tenantId`、`employeeId`、`ticketId`，输出勾选 `priority`、`customer.name` 和 `status`，把最后一个改名为 `progress`。
4. 「生成样例 → 预览员工可见字段」使用虚构或脱敏数据。OpenAPI 文档和预览样例交给当前设计服务处理。预览只检查映射与归属，不请求上游。导出的映射草稿保留路径和字段，去掉固定值、授权清单和凭据。按内部资料保管。
5. 保存草稿，选择「核验草稿」。正式环境确认后使用草稿凭据向目标发送一次 GET，应用上线前管理员可按指定成员的连接器策略核对记录，只回传条数。员工使用应用时仍须通过宿主的应用准入。请再以另一部门成员核验拒绝。
6. 核对配置差异后点「发布草稿」。勾选「同时批准该版本并更新已发布的应用」即可在一次提交中切换版本。首发后仍需点「创建查询应用」，用同一应用 ID 创建草稿，检查后在发布中心发布给员工。已有应用可在「Agent 编排」中选择已批准的插件。
7. 打开员工链接。列表查询按表单输入页码和筛选条件，单条查询输入单号。再次编辑连接器，把 `progress` 改为 `stage` 并保存。此时员工查询仍用旧版。发布并勾选同步更新后，原链接下次同类查询即可看到新字段。若从单条切换到列表，或更改输入来源，请从发布中心重新获取带相应表单的链接。

### 版本变更的影响

| 操作 | 运行中的应用 |
|---|---|
| 保存、核验、丢弃草稿 | 不改变已批准版本 |
| 发布或回滚并明确批准同步更新 | 更新连接器及使用该连接器的正式应用版本，保留应用草稿。有灰度、应用被移出授权范围或依赖失效时拒绝整次切换 |
| 只发布、只回滚 | 撤销旧批准，下线直接依赖该配置的版本，重新审核并发布后可用 |
| 停用 | 撤销批准，下线依赖版本。可从上一版恢复，须重新确认权限。无法撤回已经发往上游的请求 |

当前配置、草稿和上一版按租户加密保存在已有 CheckpointStore 中。管理员仅能替换令牌，修改目标地址或认证头时必须重新输入。回滚会恢复当时的凭据和策略，生成新版本。核对旧凭据是否有效，先处理未发布草稿。提交前页面会重新读取版本。仅有查询记录或用量变化时可继续提交。配置、权限或发布状态已变时请刷新并重新核对差异。提交仍由 Studio 校验版本，遇到冲突不会自动重放。生效后在途的旧请求可能中止。操作审计不记录凭据或接口正文。

### 数据访问范围

| 范围 | 规则 |
|---|---|
| 获权用户本人 | 已获应用权限，且返回的每条记录属于当前用户 |
| 指定成员 | 进一步限制成员 ID |
| 指定成员及单号 | 成员与单号均须命中。列表中只要一条未获准，就拒绝整页 |
| 部门和角色 | 同组内任一匹配。选了两组时取交集，依据当前 Studio 成员信息 |

所有范围都强制核对返回记录的企业、员工和单号。停用成员、审计员或跨企业请求不能执行。业务系统需要返回这些身份字段，建议在源端先做数据过滤。该策略无法赋予本来没有的应用执行权限。

### OpenAPI 查询模式的能力与边界

- 仅支持只读 GET、HTTP 200 和 JSON。可选一条记录、顶层数组或常见对象包装，如 `data.records`。最多解析 8 层包装和 5 层字段路径。员工可见 1–16 个标量字段，每页最多 50 条，结果最多 16000 个字符。
- 单条查询恰好一个单号参数。列表可选单号、一个动态筛选值、页码或偏移量、每页大小。页码从 1 开始，偏移量按页码和每页大小换算。未映射分页时仅可查询第一页。筛选由上游执行。列表供独立应用或插件节点使用，知识问答的附加查询只接受单条。
- 认证支持 Bearer、`X-API-Key`、`X-Access-Token`。路径和查询参数只支持标量。不要把密钥放进固定值、路径、示例或描述。显式 header 参数需调整接口契约或使用专用适配。
- 写操作需要审批、幂等和回执核对。客户端凭据换票和 RFC 9421 HMAC 签名请使用「新建 HTTP 连接器」。用户授权码模式、其他签名协议、游标翻页和嵌套数组转换仍需适配。

### 首装与既有实例

企业模板中运行 `npm run connectors` 选择身份和应用。可信来源可在首装时填写，如 `https://crm.example.org`。本机向导配置的 OpenAPI 服务来源会加入许可范围。确认部署目标和备份后运行 `npm run deploy`。首次升级仍需安装含新运行时的版本。现有实例通过受保护的 `modelManagement.key` 派生连接器密钥，`modelManagement.connectorOrigins` 只允许精确的 HTTPS 来源，省略时仅沿用既有 OpenAPI 绑定来源。各副本共享配置和存储，出口策略由部署方控制。扩展可信域名、调整宿主账号及应用准入仍须更新宿主。

本机向导创建的单读者 OpenAPI 连接器可以直接在市场编辑。首次在线发布后以在线配置为准，旧部署文件不会覆盖该版本。多读者且每人权限不同的旧配置、动态回调、带自定义超时等继续由宿主管理。线下资源、知识库与在线连接器分别管理。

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
| `openapi` | 单号或列表查询表单 | 选定并重命名的标量字段 | HTTPS GET，逐条核对企业、员工和单号 |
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
import { createEnterpriseConsole } from '@yuhangwu97/dsh-app-sdk/tooling'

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
