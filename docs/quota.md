# Shared tenant request quotas

[中文指南](#中文指南) · [Tenant gateway](tenant-gateway.md) · [PostgreSQL setup](postgres.md) · [Quota tests](../test/quota.test.mjs) · [Database test](../test/integration/quota-postgres.test.mjs)

Use `createTenantQuota` to cap requests across gateways that share the same tenant and checkpoint store. A quota covers **all users and operations in one tenant**. For example, the policy below admits up to 120 requests per UTC minute for the whole school.

```js
import { createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'
import { createTenantQuota } from '@yuhangwu97/dsh-app-sdk/governance'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'

export function schoolGateway({ workflowPool, authenticate, agent, knowledge }) {
  const tenant = 'school'
  const store = postgresCheckpointStore({ tenant, pool: workflowPool })
  const quota = createTenantQuota({ tenant, store, limit: 120, windowMs: 60_000 })
  return createTenantGateway({
    authenticate,
    tenants: [{ tenant, quota, maxConcurrent: 4, agent, knowledge }],
  })
}
```

Every process must use the same PostgreSQL database and a workflow role bound to this tenant. No extra schema is required. For tests within one process, pass the same `memoryCheckpointStore()` instance to each quota. A new in-memory store starts empty and cannot coordinate separate processes.

## What consumes quota

The gateway authenticates the session, resolves the tenant and checks the local concurrency limit first. Only requests admitted to tenant scheduling reach the quota. A successful atomic increment consumes one request. Downstream errors, cancellation, revocation or model failure do not refund it. Retrying an admitted request can consume another unit. Model calls, tool calls and token counts within that request do not increment the counter again.

Use a host-authenticated principal when calling `quota.consume(principal)` directly. With the gateway configured, let it perform the increment once. Keep the store, quota configuration and clock on the server.

## Windows and errors

`limit` and `windowMs` must be positive safe integers. Windows align to multiples of `windowMs` since the Unix epoch. At exactly 12:01:00 UTC a minute window starts fresh. A fixed window can allow two bursts on opposite sides of a boundary. `maxConcurrent` separately limits active work in each gateway instance.

One row per tenant stores the tenant ID, window start, policy and used count. It contains no user IDs, queries or model responses. Workers compare and swap the whole row atomically, rereading it after a collision. A custom store must implement that atomic contract across all participating processes. Resetting or losing the row can restore spent capacity.

| Condition | Behavior |
| --- | --- |
| Allowance spent | `QUOTA_EXCEEDED`, HTTP 429 via the SDK handler. |
| Time moves backward | The counter continues within the same window. A timestamp before the recorded window returns `QUOTA_EXCEEDED`. |
| Policy changes | A different limit or duration overlapping the stored window raises `RUNTIME_FAILED`. Apply changes at a disjoint boundary and coordinate all workers. |
| Invalid state or clock | `RUNTIME_FAILED`. A damaged row never starts a fresh allowance. |
| Wrong tenant or workflow role | `DENIED`. |
| 32 unsuccessful compare-and-swap attempts | `TENANT_BUSY`. No extra capacity is granted. |

The optional `now` function returns nonnegative integer milliseconds and defaults to `Date.now`. Use it to test boundaries. Synchronize worker clocks in deployment. A clock far ahead can advance the stored window early and temporarily block slower workers. A single shared row can become a contention point. Monitor storage latency, rejected requests and clock drift.

## 中文指南

`createTenantQuota` 按租户限制固定时间窗内的请求总量。同一租户的所有用户和网关操作共享额度。上方配置允许整所学校每个 UTC 自然分钟最多 120 个请求，每个网关实例同时最多处理 4 个请求。多个进程应连接同一个 PostgreSQL 数据库，使用绑定对应租户的 `workflow` 角色。无需新增数据库表。单进程测试时可复用同一个 `memoryCheckpointStore()` 实例，内存存储无法跨进程协调。

网关先认证登录、查找租户、检查本地并发上限，随后才尝试扣减。原子更新计数成功后即消耗一次额度。后续执行失败、取消或撤权均不退款，重试可能再次计入。同一次请求内的模型调用、工具调用和令牌数量不会额外增加计数。配置网关后无需再手动调用 `consume`。直接使用 `consume` 时，身份必须来自可信服务端鉴权。

`limit` 和 `windowMs` 必须是正安全整数。窗口按 Unix 时间起点对齐，边界前后可能连续出现两次突发流量。租户计数只占一行，包含租户标识、窗口起点、配额配置和已用次数，不保存用户标识、请求或模型答复。自定义存储必须支持跨进程原子比较并交换。删除或丢失计数行可能让已用额度恢复。

额度用完返回 `QUOTA_EXCEEDED`，SDK 的 HTTP 接口映射为 429。时钟在同一窗口内回退不会清零，回退到更早窗口会拒绝请求。重叠窗口内限额或时长不一致、状态损坏、时钟值无效都会触发 `RUNTIME_FAILED`。请在不重叠的边界统一切换所有网关配置。租户或数据库角色不符返回 `DENIED`。连续 32 次原子更新冲突后返回 `TENANT_BUSY`。

测试时可通过 `now` 传入受控的毫秒时钟。部署时请同步各节点时钟，过快的节点可能提前推进窗口并导致其他节点暂时被拒。高并发下共享计数行可能出现争用，需要监控存储延迟、拒绝量和时钟偏差。
