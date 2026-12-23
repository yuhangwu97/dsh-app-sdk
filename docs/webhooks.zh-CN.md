# Webhook 集成

让订单系统在收到新工单时触发已发布应用，或把应用运行状态通知运维系统。可以单独开通任一方向。出站通知只包含运行元数据，不带输入、生成正文、成员资料或密钥。

## 先看一条回执

用 [本机工作台](studio.zh-CN.md) 的管理员打开「Webhook 集成」，点「发送测试」，等 2 秒后点「刷新回执」。看到 `ping` 的 HTTP 204 表示本机验签通过。内存演示和 Docker 本机模式都不访问外网。再安装并发布 ID 为 `summary` 的应用，运行一次或创建[定时任务](schedules.zh-CN.md)，按请求号对应「运行调试」和「最近投递」。只暂停或查询[断点](recovery.zh-CN.md)不会产生成功通知。

点击带下划线的请求号，直接查看对应的应用版本和运行节点。测试事件不触发应用。

![Webhook 投递回执](assets/studio-webhooks.png)

## 服务端配置

[企业脚手架](studio-deploy.zh-CN.md)在受保护的 `.studio/sessions.json` 顶层填写 `webhooks`，结构与下面的对象一致。文件使用实际值，不解析环境变量。入站的 `user` 必须是已授权的普通成员，核对 `sso.app.users` 和 `grants`。自建服务把原有租户存储、模型、身份解析和授权回调传给 SDK，将返回的 handler 挂到员工服务。

```js
import { createEnterpriseConsole, createPublishedAppHandler } from '@yuhangwu97/dsh-app-studio'

const webhooks = {
  sources: [{
    id: 'orders', name: 'Orders', app: 'summary', user: 'yan',
    secret: process.env.ORDER_SIGNING_KEY,
  }],
  targets: [{
    id: 'notify', name: 'Operations', app: 'summary',
    url: 'https://ops.example.com/events', secret: process.env.OPS_SIGNING_KEY,
  }],
}
const instance = createEnterpriseConsole({ tenant: 'east', store, studio, webhooks })
const handler = createPublishedAppHandler({
  tenants: [instance], origin: 'https://apps.example.com', authenticate, allow,
})
const stop = instance.startWebhooks(error => console.error(error.code))
```

- 每个租户最多 20 个入站和 20 个出站端点，ID 在两类之间也要唯一。每个端点单独生成随机密钥，例如 `openssl rand -hex 32`。限定 32 至 256 个不含空格的可打印 ASCII 字符，跨租户也要隔离。
- 仅由服务端管理员登记可信 HTTPS 地址。限制网络出口和 DNS 可达范围，禁止把任意用户输入拼接进地址。投递不跟随重定向。管理端只显示名称、ID、应用和绑定成员。
- 自建服务关闭前调用 `await stop()`。脚手架的 `host.startWorkers()` 统一启动调度与投递，部署脚本已调用。多副本必须共享租户存储和一致的配置。

## signStudioWebhook

外部服务调用员工域名下的 `POST /api/webhooks/:tenant/:source`。签名绑定租户、来源和原始正文，签完后直接发送同一字符串。不要加 Bearer 令牌。每个业务事件只生成一次 ID，先保存再发送。

```js
import { signStudioWebhook } from '@yuhangwu97/dsh-app-studio'
import { randomUUID } from 'node:crypto'

const event = randomUUID()
const body = JSON.stringify({ input: 'Order 457 arrived on Friday.' })
const headers = signStudioWebhook(process.env.ORDER_SIGNING_KEY, {
  tenant: 'east', endpoint: 'orders', event, body,
})
const result = await fetch('https://apps.example.com/api/webhooks/east/orders', {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers },
  body, redirect: 'error', signal: AbortSignal.timeout(65000),
})
console.log(result.status, await result.json())
```

三个请求头分别是 Unix 秒时间戳 `x-dsh-time`、事件 ID `x-dsh-event`、签名 `x-dsh-signature`。事件 ID 匹配 `^[A-Za-z0-9_-]{1,64}$`。其他语言按顺序用一个 LF 连接 `v1`、租户、端点 ID、事件 ID、时间戳、原始 UTF-8 正文，不补末尾换行。以共享密钥的 UTF-8 字节计算 HMAC-SHA256，小写十六进制摘要前加 `v1=`。验签接受前后 300 秒，请同步时钟。

## console.receiveWebhook

标准 HTTP 处理器已调用 `instance.receiveWebhook(source, headers, rawBody, allow, signal)`。自定义处理器应拒绝重复签名头、压缩和无效 UTF-8。正文上限 64 KiB，仅接受 `{"input":"..."}`，去除首尾空白后长度 1 至 2000。HTTP 处理器先按请求截止时间读取正文，再验签：慢速或分段发送的正文会以 `504 ABORTED` 中止并返回 `Connection: close`，超大正文仍返回 `413`；验签在解析输入和占用事件 ID 之前完成。调用方无法指定应用、用户、审批或输出。每步复验租户、成员、发布状态、来源开关和宿主授权。

| 响应 | 如何处理 |
| --- | --- |
| 200 | 首次完成返回 `{requestId, revision}`；已完成事件的重复投递返回已保存的 `{requestId, revision}`，不重跑应用。可查运行记录，需复核的应用仍走原审批流程 |
| 400 / 413 / 415 | 检查正文、大小和 JSON 请求头 |
| 403 | 检查签名、时间、端点与应用授权 |
| 409 | 事件正在处理中的重复投递或写入冲突（`REVISION_CONFLICT`），先查原运行 |
| 429 / 5xx / 超时 | 核对容量、上游交易和运行状态，结果未知时不要换号重发 |
| 504 | `ABORTED`：读取正文达到请求截止时间，连接关闭（`Connection: close`）。先查原运行再重试 |

验签在解析输入、授权和占用事件 ID 之前完成。事件 ID 先被占用为 `running`：首次运行仍在处理中时重复投递返回 `409 REVISION_CONFLICT`；运行失败会标记为可重试（失败记录约 610 秒后过期，处理中记录在其工作进程中断后同样约 610 秒过期）。成功后 `{requestId, revision}` 保存 24 小时，存放在按来源划分的 `studio.webhooks.v2.*` 记录中：最多 512 条，读取时清理过期记录，满时移出最旧的非处理中记录（处理中记录不会被移出）。带有效新签名的已完成事件重复投递返回已保存的 200 响应，不重跑应用，即使超过 610 秒也是如此；超过 24 小时或被移出后，按常规重复/幂等规则处理。业务系统仍需持久化去重。请求号为 `wh_` 加 `SHA256(JSON.stringify([tenant, source, event]))` 的前 48 个小写十六进制字符，网络中断后可据此查单。

## verifyStudioWebhook

出站接收方在解析 JSON 前取出原始 UTF-8 字符串和三个小写请求头，各只允许一个值。传入预先配置的租户和目标 ID。验签只验证消息和时间，接收方要按租户、端点和事件 ID 做持久化去重，保存成功后才回 2xx。

```js
import { verifyStudioWebhook } from '@yuhangwu97/dsh-app-studio'

function receive(rawBody, headers) {
  const valid = verifyStudioWebhook(process.env.OPS_SIGNING_KEY, {
    tenant: 'east', endpoint: 'notify', body: rawBody,
  }, headers)
  if (!valid) throw new Error('Invalid webhook')
  const event = JSON.parse(rawBody)
  if (event.id !== headers['x-dsh-event']) throw new Error('Event mismatch')
  return event
}
```

```json
{"tenant":"east","id":"eb87825c-85cb-400d-b8b6-0f718026ac92","target":"notify","app":"summary","at":"2026-12-18T00:11:38.450Z","type":"run.ok","requestId":"job-001","revision":4}
```

## console.flushWebhooks

自管调度可用 `await instance.flushWebhooks(signal)` 每次处理一条到期事件，返回处理数量 0 或 1。内置 `startWebhooks` 每 2 秒轮询，按租户抢占 30 秒。投递超时 5 秒，网络错误、408、429、5xx 在 5、30、120 秒后依次重试，其余非 2xx 直接记失败。异常退出可能导致重复投递。

成功运行与通知一并提交。失败事件 `run.failed` 随运行诊断尽力记录，只含错误码。每租户只保留最近 100 条出站事件，满时移出最旧记录，包括未投递项，`evicted` 是累计移出数。高吞吐或不能丢事件的场景请接入持久化消息队列。

管理员在 `GET /api/state` 读取 `webhooks.endpoints` 和 `events`。在管理域使用当前会话、`X-Console-Tenant` 与版本，向 `POST /api/action` 发以下任一命令。

```js
{ type: 'webhookTest', id: 'notify', version }
{ type: 'webhookToggle', id: 'notify', enabled: false, version }
{ type: 'webhookRetry', id: failedEvent.id, version }
```

暂停后不再创建新通知，重新启用时继续已有队列。在途请求可能已送出。补投仅限失败事件，事件 ID 不变，不会重跑应用。更换目标地址或应用后旧事件标记为 `orphan`，不会发送给新地址。
