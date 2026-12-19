# 用 HTTP 连接器发布一个可调用的业务接口

企业已有 HTTP 服务时，优先在管理端配置请求和权限。已发布应用提供统一的员工表单及 API。申请人调用应用，SDK 保管和注入业务系统凭据。整个流程不要求模型或知识库。

## 选择入口

| 需要完成的事 | 在「连接器市场」选择 |
|---|---|
| 先跑一个可用示例 | 模板市场 → 业务接口模板 → 使用模板 |
| 根据接口文档配置请求 | 新建 HTTP 连接器 → 导入 OpenAPI 3.0 或 3.1 JSON，或手动配置 |
| 需要 YAML、单条或分页 GET、映射导入导出 | [OpenAPI 查询](connector-market.zh-CN.md) |
| 浏览 DSH 插件包 | 模板市场 → DSH 插件目录。可选择本机的 format 1 索引，仅解析目录，不执行插件 |

内置的八个业务模板是可编辑的通用接口契约。安装包不包含具体 ERP、OA 或 CRM 的付费服务、账号或厂商认证。DSH 插件目录复用本仓 SDK 预置清单，导入索引通过 [DSH 官方校验库](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/util/plugin-market-index/README.zh.md)解析。本页面限制索引 1 MiB、2,000 个插件。预置匹配只说明默认 npm 来源的包名与版本相符。按[官方插件市场说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.md)核实来源和安装条件，在插件管理中心单独审核授权。

## 用两个模板熟悉流程

在新生成的企业项目运行 `npm run studio`，使用演示管理员。演示只在内存中操作合成数据，关闭服务会清空。

1. 在「模板市场」选择「客户工单联查」。核对两次 GET。第一步查询当前客户，第二步把上一步的 `customerId` 用作 Query 参数。保留默认的应用 ID 和权限，保存草稿。
2. 核验选择成员 `yan`，输入 `status=open`、`priority=high`。结果为 2 条。点击发布草稿，明确勾选「同时批准该版本并更新已发布的应用」。
3. 在已批准卡片上点击「创建业务应用」，创建草稿并在发布中心确认发布。打开员工链接，使用演示成员加载表单。填好筛选条件后重新使用演示成员提交。预期工单 T1、T3，状态转换为 OPEN，客户编号 C42。
4. 在「模板市场」选「创建工单」。核对 Body 中的 `title` 来源。写入草稿核验仅验证参数和连接器成员范围，不发起外呼或创建申请。按上面的流程发布独立应用。
5. 员工输入标题，明确勾选提交审批。企业管理员在「连接器市场 → 写入审批与回执」刷新，核对目标、原始输入、固定值和版本后批准或拒绝。申请人回到原表单，使用原请求号查询进度。演示成员按钮每次请求前使用，生产使用正式会话。

另有「工单列表」「提交报销」「发起审批」「修改订单」「取消预约」。创建、提交和审批用 POST，修改示例用 PATCH，取消示例用 DELETE。真实接入前按业务系统核对授权和参数含义，尤其是金额单位、审批结果和取消语义。

## 从接口文档到三步查询

想先试用，选择「业务接口模板 → 工单分级处理」。想从文档开始，打开「新建 HTTP 连接器」并选择企业项目中的 `config-examples/oauth-tickets.openapi.json`，按下表操作。

| 步骤 | 导入操作 | 需要确认的配置 |
|---|---|---|
| 1 | `currentCustomer` 替换第 1 步 | 检查企业和员工由登录身份注入，输出选 `customerId` |
| 2 | `listTickets` 追加 GET | 选择「绑定同名输入」，将查询参数 `customerId` 指向上一步同名输出。列表记录路径为 `data.records`，至少保留 `id` 和 `priority` |
| 3 | `ticketDetails` 追加 GET | 将 Path 的 `id` 绑定到第二步的输出。选「按条件选择路径」，选择 `priority` 等于 `high`，备用路径填 `/tenants/{tenantId}/employees/{employeeId}/tickets/{id}/standard` |

在认证区可采用文档建议的 OAuth2 路径和 Scope，再填写 Client ID。演示可用 `studio-client`，服务地址保持演示值。文档中的服务地址、凭据和示例值不会自动变成配置。正式环境需要管理员提供凭据。建议针对操作逐项核对，整条流程共用同一业务服务与认证。

用 `yan` 核验空输入。第一步查询客户，第二步得到 3 张工单，第三步逐项调用 3 次，其中 1 次走备用路径。核验显示每步的调用次数、过滤条数、走备用路径次数及输出条数，不显示真实业务数据。映射错误会提示失败步骤。

按前节方式发布到应用 `ticket_details`。员工端留空查询条件，T1、T3 显示优先通道，T2 显示普通通道。将第三步比较值改成 `normal` 后，**保存草稿不会改变在线结果**。核验并发布时勾选同步批准和更新已发布应用。员工刷新表单后，T2 改走优先通道。使用旧版 `expectedRevision` 会返回 409，调用方要重新读表单。

- 可以插入、调序和删除步骤。后续步骤只能引用紧邻上一步已核验、已选出的字段。条件支持相等、不等、包含和数字大小比较。「满足条件时执行」跳过不匹配的记录。「按条件选择路径」使用同一组路径参数和响应结构。
- 同一流程支持 1–6 步同源 GET，最多一个中间列表，顺序展开。主请求也可以返回列表。出现列表或过滤时统一返回 `data.items`。空列表停止后续步骤。单次运行至多 24 次业务请求，每阶段最多 50 条、16,000 字符，执行窗口 10 秒。凭据解析单独限时 5 秒。权限、字段、归属、容量或超时不满足时整次失败，不返回部分结果。

## 管理企业认证

初次接入可运行 `npm run connectors`，选「只接业务系统」，填应用 ID、获权员工和「在线连接器可访问的业务域名」，下一步选「在线设计」。这样首装时无需预填只读令牌、模型或知识库。核对后按实际环境部署。上线后在「连接器市场 → 企业认证」管理已有 HTTP 连接器，或在设计器配置新接口。

| 认证 | 填写项和限制 |
|---|---|
| Bearer、X-API-Key、X-Access-Token | 只填令牌本身，由服务端设置请求头 |
| HTTP Basic | 填用户名和密码。用户名不能包含冒号 |
| OAuth 2.0 客户端凭据 | Client ID、Client Secret、令牌路径、可选 Scope。客户端认证支持 `client_secret_basic` 或 `client_secret_post`。同源填 `/oauth/token` 之类的固定路径，基于来源根目录解析 |
| HMAC-SHA256 | 填 Key ID 与专用高熵密钥，至少 32 个可见 ASCII 字符。采用 [RFC 9421](https://www.rfc-editor.org/rfc/rfc9421.html) 的固定签名方案及 [RFC 9530](https://www.rfc-editor.org/rfc/rfc9530.html) 的 Content-Digest。覆盖方法、完整目标 URI 和显式设置的请求头，使用 `sig1`、60 秒有效期及随机 nonce。接收方需要验签、验时和防重放 |

凭据为 1–8192 个无空格的可见 ASCII 字符。服务地址、认证方式或认证参数变更时需重新填写。其余情况下留空沿用当前凭据。轮换时填写新值并发布。服务端按版本加密保存，管理端不回显。回滚恢复相应版本的手工凭据，已被上游吊销的旧值仍不可用。

OAuth2 使用 [oauth4webapi](https://github.com/panva/oauth4webapi) 为服务账号执行[客户端凭据授权](https://www.rfc-editor.org/rfc/rfc6749#section-4.4)。按租户、连接器、配置版本和密钥等信息隔离进程内令牌，共享正在进行的换票。依据 `expires_in` 提前按需重取，最多缓存一小时。无期限信息时不缓存。业务 401 清除对应缓存，不重放请求。认证与业务请求均拒绝重定向。

若业务服务与令牌服务位于不同域名，首次向导在「独立 OAuth2 服务」每行填写一个配对，例如 `https://crm.example.org https://id.example.org/oauth/token`。业务来源也要加入许可列表。在设计器中选择完整令牌地址。仅允许精确匹配的来源和令牌地址，协议为 HTTPS，不允许查询参数和动态变量。自定义宿主用 `modelManagement.connectorIssuers` 传入 `[{ origin, endpoint }]`。增加或撤销受信服务属于宿主配置变更。

### 使用现有 DSH 凭据

采用内置加密保管时无需编写代码。如果已有 [DSH Credentials](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/credentials/credentials/README.md)，可在自定义租户宿主向 `createEnterpriseConsole` 传入下列选项。上下文 `ctx` 由已安装凭据服务的 DSH 宿主提供。浏览器只会收到别名和适用范围。

```ts
const connectorSources = {
  provider: ctx.credentials,
  grants: [{
    alias: 'crm-read',
    ref: 'CRM_READ_KEY',
    connectors: ['ticket_details', 'customer_tickets'],
    baseURL: 'https://crm.example.org',
    authHeader: 'x-api-key',
  }],
}
```

服务地址还需在宿主许可范围内。选择别名后，连接器 ID、地址和认证参数都要匹配。凭据服务可在不改应用版本的情况下轮换原值，下次运行重新取值。OAuth2 可将示例的 `authHeader` 换成 `profile: { kind: 'oauth2', clientId: 'crm-reader', path: '/oauth/token', mode: 'basic', scope: 'tickets.read' }`，此时引用指向 Client Secret。

## 企业私有模板

在「模板市场 → 企业私有模板」可以用当前租户的在线 HTTP 版本另存副本。副本沿用业务映射，需重新检查应用、认证和授权。原连接器发布新版本后，目录显示新版本，既有副本独立维护。

跨环境分享可导出 `dsh.http-template/1` 文件。模板保留名称、来源版本、步骤、接口路径和字段映射，移除服务地址、认证、应用、成员授权，并清空固定参数与条件值。分享前需核对路径、字段名称是否含敏感信息。导入文件仅生成预览和新副本。企业项目中的 `config-examples/ticket-details.template.json` 需要补填第二步的 `Accept-Language` 为 `zh-CN` 和第三步条件值 `high`。应用 ID 不会继承，需手动填入。

## 配置外部请求

首次接入先用 `npm run connectors` 配置宿主许可的 HTTPS 来源、身份及应用 ID。检查目标环境与备份，按[部署说明](studio-deploy.zh-CN.md)安装或升级。已有自定义宿主应把应用授权函数作为 `connectorAllow` 传给 `createEnterpriseConsole`，生成的 Studio 宿主已连接此函数。仅安装 SDK 的旧服务需要先升级。受信范围内可在线保存、核验、批准发布和回滚，调整宿主信任范围、应用准入和身份服务需要更新宿主。

| 区域 | 配置方式 |
|---|---|
| 服务与认证 | 设置 HTTPS 基址，按上表配置最小权限认证。变更地址或认证参数后重新绑定 |
| Path | 每个变量独占路径段。企业、员工从会话绑定。修改或删除按原业务 ID 核对 |
| Query | 逐行配置多个条件，可来自员工输入、固定值、会话身份或前置查询输出 |
| Header | 允许 Accept-Language、If-Match、X-Region、X-Channel、X-Locale、X-Client-Version、X-API-Version 及限定的 X-Business-*、X-App-* 业务头。认证和幂等头由宿主注入 |
| Body | 写操作支持 JSON 对象，字段名用点表示嵌套，值支持文本、数字、整数和布尔值。可绑定原幂等键与运行号 |
| 响应 | 填写记录路径、企业、员工、记录 ID，再选择输出字段、别名与转换。支持保留原值、去空格、大小写、文本、数字和布尔转换 |

一个请求可声明最多 32 个员工输入，输入对象序列化后不超过 2,000 字符。返回列表最多 50 条。每一条都需要核对企业和员工归属，记录受限时还会逐条检查授权。写操作限定独立应用、普通成员提交、另一位管理员逐笔审批，禁止在工作流中将待批申请当作写入结果。新建记录不能预先授权不存在的单号。

别把凭据放在路径、参数、固定值、样例和申请文本中。请求涉及敏感业务资料时按内部授权管理检查点、备份和运维访问。OpenAPI 在线请求设计器支持本地 JSON 与文档内引用，不解析外部引用。OAuth2 用户授权码、厂商私有签名、数组请求体、任意脚本、跨业务服务编排和批量写入目前需额外适配。

## 业务系统怎样调用已发布应用

在已发布的独立连接器卡片点击「调用 API」，查看当前应用、版本和输入字段的 cURL 示例。下面三个接口均向**员工端**服务发送 POST，使用相同的请求头。企业签发的应用 API Key 只应保存在调用方后端。也可使用获权员工会话，禁止使用管理端令牌或上游业务令牌。

```http
Authorization: Bearer <应用 API Key 或员工会话>
X-Console-Tenant: <企业 ID>
Content-Type: application/json
```

| 接口 | JSON 请求体 | 返回内容 |
|---|---|---|
| `/api/apps/{app}/form` | `{}` | 当前应用名、method、revision、fields 和 list |
| `/api/apps/{app}/run` | `{"requestId":"case_001","expectedRevision":17,"input":{"title":"维修打印机"}}` | 对象输入可直接读 `data`。GET 返回投影记录，写操作返回 `status` 和 `runId`。兼容旧接口的字符串 `output` |
| `/api/apps/{app}/status` | `{"requestId":"case_001"}` | 原申请人查询写入进度，已完成时通过 `result` 返回投影后的业务回执 |

先调用 form，替换示例中的 17 为实际 revision。每个业务申请分配一个稳定的 requestId，允许字母、数字、下划线和短横线，最长 64 字符。写入请求按企业、申请人、应用和请求号去重。同号改参数或版本会返回冲突，网络超时先按原号查单。读取表单与状态不会向上游提交业务。撤销、轮换或过期的应用密钥不能授权新的执行。业务服务的幂等键与调用方的 requestId 分开管理。

## 写入系统必须提供的回执

批准后 SDK 使用原审批参数，发送 `Idempotency-Key` 和 `X-Run-Id`。上游必须按原键保证幂等，提供能按原键只读查回的 GET 路径，例如 `/receipts/{idempotencyKey}`。写入和查回必须采用同一映射。成功响应示意如下。

```json
{
  "status": "completed",
  "idempotencyKey": "<原 Idempotency-Key>",
  "runId": "<原 X-Run-Id>",
  "data": {
    "tenantId": "demo",
    "employeeId": "yan",
    "id": "T72",
    "status": "accepted",
    "title": "维修打印机"
  }
}
```

- 顶层 `completed` 表示已执行请求。内层 `accepted` 是工单的业务状态。SDK 逐个核对原始双键、身份、目标 ID 和指定输出。仅在业务系统明确给出不可逆的 `failed_final`、原双键和可核实的记录归属时确认失败。
- 结果不确定时使用「查询原回执」，只向原查回接口发送 GET。HTTP 202、回执尚未找到、超时或校验失败都不能作为成功证明。拒绝申请不会发送业务请求。若审批已落盘但执行尚未开始，原审批人可明确继续。
- 先处理待核对的写入，再发布或回滚相关版本。待批单不会自动迁移到新版本，旧申请可拒绝。紧急撤权始终优先。用户失权、原审批人失权、外部凭据失效或并发变更可能需要运维按原单人工核实，禁止换号补发。
- 单租户当前审批列表最多 128 笔，容量满时优先归档终态记录。生产接入需验证真实系统的幂等、回执、超时、撤权、并发与共享存储恢复。对缺少双键与查回契约的写接口，需先提供适配层。
