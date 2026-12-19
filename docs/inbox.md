# 审批收件箱与我的申请

本页对应 `main` 源码。请从同一提交构建服务端和客户端。已有应用可继续使用原来的审批接口。启用 `inbox` 后，采购员可以看到待办，财务可以接续会签，申请人可以按 `runId` 查询进度和业务回执。

## 配置审批路线

下例使用[企业身份](office-identity.md)和[统一业务网关](business.md)。宿主提供 `authenticate`、`directory`、`model` 和服务端网关凭据 `token`。本地示例使用内存存储。

```ts
import {
  createApp, defineApproval, enterpriseIdentity, memoryCheckpointStore,
} from '@yuhangwu97/dsh-app-sdk/app'

const identity = enterpriseIdentity({
  directory: ({ tenant, user }, signal) => directory.lookup(tenant, user, signal),
  grants: { transferStock: ['employee'], requestPurchase: ['employee'] },
  reviewers: { transferStock: ['keeper'], requestPurchase: ['buyer', 'finance'] },
})

const inbox = defineApproval({
  routes: {
    transferStock: ['keeper'],
    requestPurchase: [
      { upToCents: 10000, reviewers: ['buyer'] },
      { reviewers: ['buyer', 'finance'] },
    ],
  },
  remindAfterMs: 24 * 60 * 60 * 1000,
  receiptAttempts: 1,
})

const app = await createApp({
  preset: 'office', name: 'supplies', tenant: 'shop',
  authenticate, identity, model, inbox, storage: memoryCheckpointStore(),
  business: {
    baseURL: 'https://erp.example.com/ai', token,
    operations: ['transferStock', 'requestPurchase'],
  },
})
```

- `identity.reviewers` 规定哪些角色有资格审批。`routes` 以工具名指定审批顺序，必须覆盖启用的每个需审批业务操作，不能多配。也可以直接把配置对象传给 `inbox`。
- 调拨由一名仓管审批。采购按 `amountCents` 或 `maxTotalCents` 匹配首个满足条件的档位。示例中 10000 分及以下只需采购员批准，超过时先采购、后财务，两人都同意才写入。`upToCents` 包含上限，须严格递增。省略上限的兜底档放最后，金额缺失时也会命中这一档。没有匹配档位则拒绝。
- 会签按数组顺序逐级进行。每级需要一位不同的员工，重复同一角色可以要求该角色的两人依次批准。申请人不能自审，同一员工切换账号也不能重复签批。任一级拒绝即终止。请确保各级人员具备对应仓库、成本中心等权限。
- `office` 在提供 `name` 和 `storage` 后自动配置审批存储，默认版本为 `'1'`。可用 `approvals: { name, version, store }` 显式指定。启用收件箱需要企业身份和支持审批扫描的存储。

## 挂载与服务端调用

用 `await app.listen(4321)` 启动回环服务，或在已有 Node 服务中挂载 `app.handler`。启用收件箱后，处理器接受 `POST /v1/inbox`、Bearer 会话和 JSON 请求体。若浏览器使用 `/ai` 前缀，代理应把 `/ai/v1/inbox` 转发到 `/v1/inbox`。退出时调用 `await app.close()`。

服务端也可直接调用 `app.inbox`。从 `app.run(session, input)` 返回的 `pending_approval` 结果取得 `runId`。下面的审批函数由宿主在审批人查看详情并提交决定后调用。

```ts
const page = await app.inbox.list(reviewerSession, { view: 'pending', limit: 20 })
const details = await app.inbox.get(reviewerSession, runId)

function submitDecision(decision: 'approve' | 'reject', comment?: string) {
  return app.inbox.review(reviewerSession, runId, { decision, comment })
}
```

| 服务端调用 | 作用 |
| --- | --- |
| `list(session, filter?)` | `pending` 默认显示当前可处理的申请，也包括末级审批人需恢复或核对的原单。`mine` 显示我发起的申请，`handled` 显示我已同意或拒绝的申请。 |
| `get(session, runId)` | 按权限查看摘要、申请人、当前角色 `stage`、指定账号 `assignee`、状态和历史。完成后可读取 `reference`。 |
| `review(session, runId, { decision, comment? })` | 用 `approve` 同意，`reject` 拒绝，`reconcile` 核对回执。意见可省略，填写时不能全为空白，最多 2048 个字符。 |
| `assign(session, runId, assignee)` | 当前待审人转交给同租户、符合本级资格的另一账号，传目录中的 `user`。返回转交确认，原审批人不再凭本级资格访问。 |
| `withdraw(session, runId)` | 申请人在仍待审批时撤回，即使前一级已同意也可以。进入执行后不能撤回。 |

服务端方法最后可追加 `AbortSignal`。HTTP 请求体用 `op` 指定同名操作，其余字段平铺，例如 `{"op":"review","runId":"<UUID>","decision":"reject","comment":"请核实采购数量"}`。身份取自会话，目录和业务权限在服务端复核。

`list` 返回 `{ items, cursor? }`，`limit` 默认 20，范围 1 到 100。存储按键翻页后逐条过滤权限，结果不保证时间顺序。即使 `items` 为空，只要还有 `cursor` 就可携带原筛选条件继续翻页。其余方法都返回 `InboxItem`。

`history` 保存操作人、动作、毫秒时间戳及适用的角色、意见或转交目标，最多 128 条。意见会向有权查看申请的人展示，请勿填写凭据。待审批或执行中的申请，从最后一条历史记录或创建时算起，达到 `remindAfterMs` 后读取时显示 `overdue: true`，默认为 24 小时。该标记可用于宿主提醒，不会自动通知、转交或批准。

已有的 `app.resume(reviewerSession, runId, { decision })` 在仍有下一级待审时返回 `running`。原有 `app.approvalStatus(session, runId)` 将撤回显示为 `rejected`。展示完整状态、判断恢复方式时，请使用 `app.inbox.get`。

## 浏览器与组件

```ts
import { createClient } from '@yuhangwu97/dsh-app-sdk/client'

const client = createClient({ mode: 'app', baseURL: '/ai', token: getSessionToken })
const mine = await client.inbox.list({ view: 'mine' })
const item = await client.inbox.get(runId)
```

也可从同一版源码构建的 `@yuhangwu97/dsh-app-client` 导入。浏览器用当前用户的会话，网关令牌保留在服务端。客户端方法省去首个 `session` 参数，最后可附加 `{ signal }`。需要自定义转交或撤回按钮时，在用户确认后分别调用 `client.inbox.assign(runId, user)` 或 `client.inbox.withdraw(runId)`。提交意见使用 `client.inbox.review(runId, { decision, comment })`。

### React

```tsx
import * as React from 'react'
import { createReactChat, type InboxProps } from '@yuhangwu97/dsh-app-sdk/client'

const { DshApprovalInbox, DshTaskCenter } = createReactChat(React)

export function Office(props: InboxProps) {
  return <>
    <DshApprovalInbox {...props} />
    <DshTaskCenter {...props} />
  </>
}
```

### Vue 3

```vue
<script setup lang="ts">
import * as Vue from 'vue'
import { createVueChat, type InboxProps } from '@yuhangwu97/dsh-app-sdk/client'

const props = defineProps<InboxProps>()
const { DshApprovalInbox, DshTaskCenter } = createVueChat(Vue)
</script>

<template>
  <DshApprovalInbox v-bind="props" />
  <DshTaskCenter v-bind="props" />
</template>
```

向组件传入 `client`。共用客户端切换账号或租户时同步更换 `userKey`，例如用租户和账号拼接，避免使用令牌。可传 `title` 和样式所需的 CSP `nonce`。`DshApprovalInbox` 提供待处理、已处理、意见、审批操作和转交表单，`DshTaskCenter` 展示我发起的申请，并支持撤回仍待审批的申请。两者均可刷新和翻页。

## 异常恢复与幂等边界

网络中断、进程重启或并发冲突后，先用原 `runId` 调用 `get`，按最新状态处理。末级审批人应区分两种 `running`。

| 收件箱返回 | 处理方式 |
| --- | --- |
| `pending_approval` | 仍在审批，核实当前角色和指定人。前一级批准后，下一位审批人继续办理。 |
| `running` 且 `canResume: true` | 内部状态为 `ready`。末级决定已保存，业务写入尚未开始。原末级审批人核实后再次提交 `{ decision: 'approve' }`，继续原单执行。 |
| `running` 且无 `canResume: true` | 业务写入已被领取，结果可能未知。原请求结束后，由原末级审批人提交 `{ decision: 'reconcile' }`。只读下游回执，绝不重发写请求。 |
| `completed` | 查阅业务回执 `reference`。 |
| `failed`、`rejected`、`withdrawn` | 已终止。查清原因后再决定后续业务处理。 |

`receiptAttempts` 控制正常审批提交后遇到未确定结果时追加的回执查询次数，范围 0 到 5，默认 1。回执为 `null` 或 HTTP 404 时仍属未知，稍后继续核对。只有下游确认终态失败时才返回 `failed`。长期查不到原单需人工核实，请勿重新发起申请。完整业务流程见[智能库存补货](replenishment.md)。

- `memoryCheckpointStore()` 仅适合本地体验。跨进程和重启恢复可使用 [`postgresCheckpointStore`](postgres.md)。自定义存储须实现 `read`、原子 `compareAndSwap` 和 `scanApprovals(prefix, after, limit)`。扫描只返回指定前缀下严格大于 `after` 的键，升序排列，最多 `limit` 个。未启用收件箱的旧存储可继续省略扫描方法。
- 审批路线、历史和执行状态保存在同一记录中，原子比较更新防止并发覆盖。升级时为在途申请保留原租户、应用名、版本、路线、工具和存储。先处理旧单，再切换不兼容的策略。
- 幂等保护以原单为界。下游须按 `Idempotency-Key` 去重并持久保存可查询的结果。重新发送聊天请求可能创建另一张申请，跨申请去重需结合业务唯一编号处理。
