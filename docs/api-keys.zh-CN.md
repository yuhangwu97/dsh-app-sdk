# API Key 管理

用企业 API Key 让工单系统、定时任务等后端服务调用一个已发布应用。每把密钥固定一家企业、一位普通成员和一个应用 ID。运行沿用该成员的资料权限、灰度分组和审批身份。密钥不能登录管理端，也不能直接调用上游模型供应商。

## 五分钟完成第一次调用

1. 按[应用市场与编排指南](studio.zh-CN.md)启动 `npm run studio`。选择示例租户 A 管理员，安装「会议纪要」并在画布发布，记下应用 ID。演示租户 ID 为 `demo`，演示员工服务只允许成员 `yan`。
2. 进入「API Key 管理」，选择「创建 API Key」。填写用途，选择应用、执行成员和有效期。生产使用专门的普通成员，按最小权限授予资料和应用访问权。
3. 点击「显示并选中」并将密钥保存到服务端密钥管理系统。关闭弹窗后不能再次查看。不要录屏、截取密钥、写进代码或发给前端。
4. 在 Node.js 后端运行下面的代码。通过受保护的运行环境注入 `STUDIO_APP_KEY`，并按实际安装结果替换 `summary`。生产应使用独立员工服务的 HTTPS 地址。

```js
const key = process.env.STUDIO_APP_KEY
if (!key) throw Error('Missing STUDIO_APP_KEY')
const response = await fetch('http://127.0.0.1:18875/api/apps/summary/run', {
  method: 'POST', redirect: 'error',
  headers: {
    Authorization: 'Bearer ' + key,
    'Content-Type': 'application/json',
    'X-Console-Tenant': 'demo',
  },
  body: JSON.stringify({ requestId: crypto.randomUUID(), input: '周五前提交项目方案，负责人林可。' }),
})
const result = await response.json()
if (!response.ok) throw Error(result.code)
console.log(result.requestId, result.revision)
```

5. 到「运行调试」核对请求号，到「操作审计」核对成员和 Key ID。轮换后重新调用，旧密钥应返回 `403 DENIED`。每次业务调用使用新的请求号，超时先核实原请求结果，不能依赖请求号自动去重。

![应用密钥范围和有效状态](assets/studio-api-keys.png)

## 启用生产租户

在服务端用 [createEnterpriseConsole](studio.zh-CN.md#createenterpriseconsole) 创建实例时显式设置 `apiKeys: true`。企业脚手架的 `createStudioHost` 在每个租户条目上配置同名字段。所有实例需保持一致。默认关闭签发和验证，关闭开关不会删除已签发的凭据，长期停用前先逐把撤销。

使用 [Docker 生产配置](sso.zh-CN.md)时，在 `.studio/sessions.json` 将 `apiKeys` 设为 `true`，在 `sso.app.users` 映射执行成员，在 `grants` 中为该成员加入应用 ID。重新部署后生效。

```js
import { createEnterpriseConsole } from '@yuhangwu97/dsh-app-sdk/tooling'

const instance = createEnterpriseConsole({ tenant: 'east', store, apiKeys: true })
```

`store` 使用[本企业专用的持久化存储](onboarding.zh-CN.md)。仅管理员可见入口。员工 HTTP 服务使用 [createPublishedAppHandler](publishing.zh-CN.md)，保留原有的会话解析器与 `allow(principal, app, signal)`。保留 `dsh_app_` 前缀给应用密钥。匹配前缀时只走密钥验证，失败不会改用员工会话。宿主的 `allow` 必须核对实时在职状态、租户资格和应用授权，不能只信任密钥。用网关限制调用速率并对认证头和密钥响应禁用日志采集。

## instance.manageApiKey

`instance.manageApiKey(admin, command, guard?)` 对应管理端 `POST /api/keys`。使用管理员会话的 Bearer 认证，并提交 `X-Console-Tenant` 和 JSON。服务端调用 SDK 时，`admin` 来源于可信会话，`guard` 负责重验该会话。先读取当前 `version`。

| type | 其余字段 | 结果 |
| --- | --- | --- |
| `keyCreate` | `version, name, user, app, days` | 生成随机 ID 和新密钥，名称最多 64 个字符 |
| `keyRotate` | `version, id, days` | 保留 ID 和绑定，立即使原密钥失效，重新计算有效期 |
| `keyRevoke` | `version, id` | 移除密钥摘要，永久撤销。企业暂停时仍可操作 |

```js
const { version } = await instance.view(admin)
const issued = await instance.manageApiKey(admin, {
  type: 'keyCreate', version, name: '工单服务', user: 'worker', app: 'triage', days: 30,
}, checkAdminSession)
await secretStore.save(issued.id, issued.secret)
```

`checkAdminSession`、`secretStore` 由宿主实现。创建和轮换仅在本次响应返回 `{ id, version, secret }`，撤销只返回 `{ id, version }`。有效期为 1 至 365 个整天。每次签发使用 32 个随机字节，持久层只保存完整凭据的 SHA-256 摘要及管理元数据。请保护存储及备份，恢复旧备份后先复核撤销记录再对外提供服务。

## instance.view

从 `(await instance.view(admin)).apiKeys` 或 `GET /api/state` 查看密钥元数据，包括 `id, name, user, app, issuedAt, expiresAt` 和可选的 `revokedAt`。列表不返回密钥或摘要。每个租户最多保留 200 条，创建时若已满会优先腾出一条已过期或已撤销的记录。审计事件 `keyCreate`、`keyRotate`、`keyRevoke` 的 `target` 为 Key ID，`keyApp` 和 `keyUser` 标识绑定范围。成功运行的 `run` 事件附带 `keyId`。

## instance.runWithApiKey

`instance.runWithApiKey(secret, { id, requestId, input }, allow, signal?)` 是服务端入口。HTTP 使用员工端 `POST /api/apps/{id}/run`，请求体只传 `requestId, input`。每次调用在执行前、节点之间以及返回前复核密钥和宿主授权。

- 成员停用、转为其他角色、应用停用或下线会自动撤销关联密钥，再启用不会恢复。企业暂停期间拒绝运行，恢复后仍在有效期的密钥可继续使用。
- 密钥跟随应用 ID 当前对该成员生效的版本。平滑换密时先新建第二把密钥，切换服务并验证后撤销旧密钥。已完成的外部调用无法通过撤销回滚。
- `403 DENIED` 请核对企业、应用、执行成员、授权、有效期及撤销状态。`409 REVISION_CONFLICT` 先刷新列表再决定是否操作。`409 QUOTA_EXCEEDED` 请清理不用的密钥。签发结果未知时先核对审计和列表，未获取密钥的记录应轮换或撤销。
