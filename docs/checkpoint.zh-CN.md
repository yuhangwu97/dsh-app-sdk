# 审批检查点

用 `approvalCheckpoint()` 在申请和执行之间保存一次人工决定。例如，用户申请退回订单 A41 的 1 件商品，主管批准后，业务服务使用审批时保存的订单号和数量继续处理。检查点保存应用数据，不保存函数、运行中的线程或 DSH 会话。凭据应留在服务端。

## 跑通退货申请

通过 npm 安装了完整版 SDK 的项目可以直接运行包内示例。

```sh
node node_modules/@yuhangwu97/dsh-app-sdk/examples/checkpoint.mjs
```

企业工作空间 ZIP 只带精简运行包。使用源码仓库时，安装依赖后先运行 `npm run build`，再运行 `node examples/checkpoint.mjs`。[示例源码](../examples/checkpoint.mjs)用同一份内存存储重新创建审批对象，模拟稍后到达的审核请求。它只生成本地回执，不会实际办理退货。

| 调用 | 示例结果 | 业务用途 |
| --- | --- | --- |
| `pause(runId, draft, owner)` | `pending`，`state` 为订单 A41、数量 1 | 展示保存的申请快照 |
| `resume(runId, owner, { reviewer, decision: 'approve' })` | `completed`，`output` 包含订单号和回执编号 | 仅由取得执行权的请求办理 |
| `status(runId, owner)` | 再次读到相同的 `completed` 结果 | 页面刷新或提交响应丢失时查询原单 |

## 定义审批规则

以下示例可保存为 `return.mjs`。固定用户仅用于本机演示。接入真实系统时，从受信业务记录确定原申请人，从当前会话获取审核人，禁止模型或客户端指定审核身份。

```js
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import { approvalCheckpoint } from '@yuhangwu97/dsh-app-sdk/orchestration'

const owner = { tenant: 'shop', user: 'lin' }
const reviewer = { tenant: 'shop', user: 'lead' }
const store = memoryCheckpointStore()

const gate = approvalCheckpoint({
  name: 'return-request',
  version: 'v1',
  store,
  authorize: ({ reviewer, owner, state }) =>
    reviewer.user === 'lead' && reviewer.user !== owner.user && state.quantity === 1,
  execute: (state, { idempotencyKey }) => ({
    orderId: state.orderId,
    reference: idempotencyKey,
  }),
})

const runId = 'demo-41'
await gate.pause(runId, { orderId: 'A41', quantity: 1 }, owner)
const decision = await gate.resume(runId, owner, { reviewer, decision: 'approve' })
console.log(decision)
```

TypeScript 可以用 `approvalCheckpoint<State, Output>(options)` 显式声明输入和结果类型。`authorize` 与 `execute` 都支持同步或异步函数。

## 拆成三个业务入口

1. **提交申请。** 在 [只读工作流](workflow.zh-CN.md)中准备数据，服务端核验申请人和资源后再 `pause`。同一租户、同一检查点名称下，每个 `runId` 只能创建一次，换用户或换版本也不能复用。申请内容变化时另开新单。快照和执行结果都必须能无损往返普通 JSON。日期先转字符串，避免 `undefined`、`NaN`、`BigInt` 和循环引用。没有业务返回值时也要返回 JSON 回执。
2. **主管审核。** 展示已存快照，接受 `approve` 或 `reject`。SDK 核对租户、申请人、运行编号、检查点名称和版本。每次提交，包括拒绝和重复提交，都需 `authorize` 明确返回 `true`。在此复核当前角色、对象范围、有效期和禁止自审等规则。授权失败返回 `DENIED`，待审记录保持原状。
3. **查询进度。** `status` 信任宿主传入的申请人身份，不执行审核人授权回调。只允许已认证的原申请人查询，并在返回快照或结果之前复核当前读取权限。

## 判断能否继续执行

| 状态 | 含义 | 安全处理方式 |
| --- | --- | --- |
| `pending` | 已保存输入，尚无生效的审核决定 | 等待有权审核的人处理 |
| `rejected` | 审核人已拒绝，没有调用 `execute` | 结束本单，修改申请需使用新编号 |
| `running` | 已批准并取得执行权，尚未记录最终结果 | 查询原单。长时间不变时核对下游业务回执 |
| `completed` | 已保存有效 JSON 结果 | 直接复用 `output` |
| `failed` | 执行抛错或输出无法无损保存 | 先核实是否已经写入下游，再人工处理 |

同一审核人重复提交相同决定，通过再次授权后返回已存状态。其他审核人或相反决定不能覆盖已生效的决定。授权回调和存储服务抛出的异常由宿主私下处理，执行回调的原始异常不写入审批记录。

**批准后仍要检查业务条件。** 在 `execute` 内重新核验订单剩余可退数量等可变条件，把 `idempotencyKey` 传给下游服务并关联业务回执。该值是确定性的 SHA-256 摘要，用于识别同一操作，不能当作授权凭据。

## 选择可恢复的存储

`memoryCheckpointStore()` 只适用于单进程，重启会丢失记录。多实例或跨重启审批可用 [PostgreSQL 存储](postgres.md#durable-approval)。如果存储绑定了租户，SDK 还会核对申请人是否属于该租户。

自行实现存储时，保留原始字符串和唯一键，并保证以下两个方法具有强一致性。

- `read(key)` 返回已存字符串，找不到时返回 `null`。
- `compareAndSwap(key, expected, next)` 仅在当前内容与 `expected` 逐字节相同时原子替换。`expected` 为 `null` 时只能插入不存在的记录。只有写入已提交才返回 `true`。先读再无条件更新会导致重复执行。

限制对存储的直接访问，保留已处理记录直至重复投递窗口结束。审批状态和外部业务写入分属两次操作。服务在写入下游后崩溃，检查点仍可能停在 `running`。SDK 不会自动接管或重试，不能保证外部操作恰好执行一次。
