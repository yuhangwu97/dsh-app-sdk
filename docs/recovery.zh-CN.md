# 已发布工作流的断点恢复

项目周报已经花费一次模型调用整理了原始记录。后续检索服务暂时不可用时，可以保留这一步的结果，服务恢复后再用同一请求号继续。需要先在服务端开启断点，并在第一次调用时选择保存进度。普通运行、画布预览和历史回放不会生成可恢复的断点。

## 在员工页暂停一次

1. 按[发布指南](publishing.zh-CN.md)启动本机工作台，安装并发布「项目周报」应用，打开员工页。选择「使用演示成员」，输入「合同已签，交付时间待确认」。
2. 执行方式选「首层后暂停」。第一层整理完成后，页面显示已保存的步骤 ID、截止时间和请求号。单层应用会直接完成。此时没有最终输出，多层应用也不会提前创建复核单。
3. 保留原输入和请求号，再次使用同一凭据。可以先「查询断点」，再「从断点恢复」。恢复时复用首个 Agent 的输出，继续生成进展、风险和汇总。页面会在每次手工提交后清空令牌。
4. 管理员或审计员打开 [运行记录](runs.zh-CN.md) 的 `/#runs`，按同一请求号查找暂停和恢复两条记录。查看「已复用」节点，再到「模型与成本」核对回执。管理员不能代员工恢复。

演示只使用合成数据。演示进程退出后内存记录失效。如要跨重启恢复，按下面的方式配置持久化存储。

## runPublished

使用[部署脚手架](studio-deploy.zh-CN.md)时，在受保护的 `.studio/sessions.json` 顶层设置 `recovery` 为随机生成的 64 位小写十六进制密钥，所有处理该企业请求的实例使用同一密钥。生产模式默认关闭。不要把配置文件提交到版本库。

在现有租户实例上保留原有模型、插件及授权配置。下面的 `workflowPool` 使用[本租户的 PostgreSQL workflow 角色](postgres.md#durable-approval)，`runAgent`、`who` 与 `authorize` 由业务后端提供。应用 `brief` 需已发布。环境变量名由宿主指定。

```js
import { createEnterpriseConsole } from '@yuhangwu97/dsh-app-studio'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'

const tenant = 'east'
const recovery = process.env.EAST_RECOVERY_KEY
if (!recovery) throw new Error('Missing recovery key')
const instance = createEnterpriseConsole({
  tenant, store: postgresCheckpointStore({ tenant, pool: workflowPool }),
  studio: { agent: runAgent, recovery }
})

const request = { id: 'brief', requestId: crypto.randomUUID(), input: '合同已签，交付时间待确认' }
const call = checkpoint => instance.runPublished(who, { ...request, checkpoint }, authorize)
const first = await call('pause')
console.log(first.checkpoint)
```

宿主在发起调用前保留原请求号，并按业务数据保护规则保管输入。重新打开服务后，使用同一实例配置、同一身份和原 `request` 重建 `call`。下面两次调用对应独立的用户操作。

```js
const snapshot = await call('status')
console.log(snapshot.checkpoint)

// 仅在用户确认恢复、原执行已停止且状态是 paused 或 ready 时调用
const result = await call('resume')
console.log(result.revision, result.approvalId, result.checkpoint)
```

`runWithApiKey(token, request, allow)` 也使用相同的 `request.checkpoint` 字段。宿主直调 `runPublished(who, request, authorize, signal?, sessionFingerprint?)` 默认按企业和用户绑定。需要会话隔离时，第五个参数传受信服务生成的会话指纹，每次调用保持一致。始终由后端重验会话和应用权限。

## HTTP 请求和响应

继续使用 `POST /api/apps/:id/run`。下面示例查询原任务。将请求号、正文、企业、服务地址与令牌替换为首次调用的值。

```sh
curl -sS "$APP_ORIGIN/api/apps/brief/run" \
  -H "Authorization: Bearer $APP_TOKEN" \
  -H 'X-Console-Tenant: east' -H 'Content-Type: application/json' \
  -d '{"requestId":"brief-482","input":"合同已签，交付时间待确认","checkpoint":"status"}'
```

| checkpoint 入参 | 执行行为 |
| --- | --- |
| 省略 | 正常执行，不创建断点。已被断点占用的请求号不能用普通运行重发 |
| `start` | 创建断点并执行到结束，途中持续保存进度 |
| `pause` | 用新请求号开始，完成首个顶层图层后暂停，若到达终点则直接提交 |
| `status` | 只查询当前状态，不执行节点、不写运行记录 |
| `resume` | 明确继续原任务，完成后按原流程提交审批、用量回执和运行记录 |

暂停与查询返回 `output: ""`、`trace: []`、`approvalId: null`。恢复成功的响应包含正常的最终输出、路径和复核单号。HTTP 响应另含 `requestId`。示例断点为以下结构。

```json
{
  "status": "paused",
  "completed": ["start"],
  "expiresAt": "2027-01-02T08:00:00.000Z"
}
```

| checkpoint.status | 后续操作 |
| --- | --- |
| `paused` | 按计划停在首层后，可恢复 |
| `ready` | 位于可继续的步骤边界。先确认原请求停止，再显式恢复 |
| `unknown` | `pending` 标明模型、插件或最终提交 `@commit`。可能仍在执行，也可能丢失回执。等待后再查询，持续未知时依据原请求号和节点 ID 核对供应商、审批、账单及业务写入，禁止直接重发 |
| `complete` | 已提交。查询不回传原结果，不可再次恢复 |
| `expired` | 超过首次创建后的 24 小时，拒绝恢复。过期不会自动删除存储记录 |

失败仍按原接口返回错误码。先用 `status` 查进度。未启用时返回 `NOT_CONFIGURED`，重复创建、记录不存在或不可恢复时返回 `REVISION_CONFLICT`，身份、输入或授权不匹配时拒绝访问。密钥错误或记录损坏时停止处理，保留原记录排查。

## 持久化与执行边界

- 生产使用随机生成的 32 字节密钥，编码为 64 个小写十六进制字符。通过服务端密钥管理注入，同一租户所有副本保持一致。更换密钥前处理未完成任务。`recovery: true` 仅生成实例临时密钥。
- 每个成员、企业、应用和请求号对应一条独立的 `console.recovery.v2.` 记录（`console.recovery.v2.` + sha256([tenant, user, app, requestId])），使用 AES-256-GCM 加密。按成员划分的命名空间可防止其他成员预先占用客户端自选的请求号；已存记录的权限范围校验不变。旧的待处理 `console.recovery.v1.*` 行在升级后不可达：请重启待处理的带检查点运行（升级后在重新发起前，`resume` 返回 `409 REVISION_CONFLICT`），排空后删除旧键。模型和插件输出可能包含输入或受限资料。成功收尾清除中间输出和临时回执，保留防重记录。宿主负责存储和备份的保留、清理与访问控制。删除记录会丢失对应防重能力。
- HTTP 绑定原凭据。更换令牌、重新登录到新会话、轮换 API Key、切换用户或租户均不能接管旧任务。内置 SSO 同时验证会话 Cookie 和每次登录随机签发的 CSRF 令牌。SSO 会话仅存于内存，进程重启后即使有持久化断点，也无法用新登录恢复旧 SSO 请求。固定演示令牌仅限本机使用。
- 恢复时复验发布版本和插件授权、成员状态、企业暂停与应用停用记录、模型配置，以及流程引用的企业知识库版本和向量配置。宿主自定义适配器也须保持兼容。
- 宿主只能为无副作用的只读插件设置 `refreshOnResume: true`。恢复时重新调用该插件，按当时的数据权限读取并核对输出摘要，结果变化即停止。此标志计入插件授权指纹。切勿为写操作启用。
- [变量映射与分支](flow-controls.zh-CN.md)会重新计算并核对输出和目标路径。命中过异常路径时，恢复也会保留只在异常时复核的判断。
- 断点模式串行执行各分支和团队成员。已保存的模型与普通插件结果按完整节点路径复用，包括循环轮次、团队角色、汇总和子流程。检索会重新执行并核对结果指纹，可能再次产生嵌入费用。资料或路由变化时停止使用旧结果。普通模式保留原有并行行为。
- 每次模型或普通插件调用前先通过原子比较交换取得执行权。外部调用抛错、输出无效或进程中途退出，若未确认执行结果，恢复会被锁定。外部系统仍需用企业、应用、用户、请求号和完整节点 ID 做幂等。暂停时尚未提交的模型费用需依据供应商记录核对。
- 需要人工审批独立业务动作时使用 [approvalCheckpoint](checkpoint.zh-CN.md)。自定义逐步任务可参考 [durable](durable.md)。
