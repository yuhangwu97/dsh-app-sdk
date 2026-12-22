# Supervised agent teams

[中文说明](#中文说明) · [Support flow](../examples/service-team.mjs) · [Configuration](../examples/server.mjs) · [Tests](../test/team.test.mjs)

Run `npm run build` and `node examples/service-team.mjs`. A customer asks about a previously saved order. A [graph](dag.md) reads the return policy while the delivery specialist checks the authenticated customer's order. DSH runs the lookup and the calculator plugin. The draft shows four days remaining and the policy citation. Only the model responses are scripted. The example neither approves a return nor changes the order.

Use a graph when the host knows which steps must run. A team lets a supervisor model decide when to call the `delegate` tool. Assign each specialist its own model settings, allowed tools and trusted plugins. This example assumes the host supplies `model`, `lookup`, `sessionStore` and `canReadOrder`. The lookup must enforce its own access rules for the exact resource.

```ts
import { createAgentTeam, createMemory } from '@yuhangwu97/dsh-app-sdk'
import { createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'

const team = createAgentTeam({
  supervisor: { model },
  specialists: [{
    name: 'delivery',
    description: 'Check an order. Send just the order ID, for example A41.',
    agent: { model, tools: [lookup], requiredTools: ['lookup_order'] }
  }],
  requiredSpecialists: ['delivery'],
  maxDelegations: 1,
  maxModelCalls: 5,
  authorize: (who, { specialist, task }) =>
    specialist === 'delivery' && /^[A-Z][0-9]{2}$/.test(task) && canReadOrder(who, task)
})

const gateway = createTenantGateway<string>({
  authenticate: token => sessionStore.validate(token),
  tenants: [{
    tenant: 'shop',
    agent: { model },
    team,
    memory: createMemory(),
    chatWith: 'team',
    retain({ input }) {
      const id = /^Remember order ([A-Z][0-9]{2})$/.exec(input)?.[1]
      return id ? { user: 'Order ' + id } : null
    }
  }]
})
```

- `gateway.team(session, input, signal?)` dispatches a single request without chat history. `gateway.chat(session, thread, input, signal?)` reads the selected [memory](memory.md). Chat uses the tenant's ordinary agent unless `chatWith: 'team'` is set. The [HTTP routes](http.md) use the same policy.
- `team.run(input, principal, signal?)` is for trusted code that already authenticated the principal. The supervisor receives the input. Each accepted assignment starts a separate DSH runtime with the task text and the same principal. Specialists do not receive the supervisor transcript automatically. The supervisor can still put data into a task. Check the exact text in `authorize`, particularly across different model providers.
- Only the supervisor gets `delegate`. The name is reserved. A task must be nonblank, at most 4096 UTF-16 code units after trimming and cannot be a slash command. Each specialist tool still validates its input, permissions and output. Use fixed names that contain no customer information.
- The SDK rechecks accepted assignments before further model calls, around business tools, before delivering the result and during tenant chat retention. Make `authorize` read-only and safe to repeat. It must reflect current resource permissions. A tool's own access check cannot revoke information already sent upstream. Prefer read-only tools. Confirm each consequential action in host code.
- Require specialist participation with `requiredSpecialists` and actual business tool calls with each member's `requiredTools`. If evidence is missing the run fails with `MISSING_RECEIPT`. A receipt proves invocation only. Check the answer against business data before acting on it.

## Limits and results

One team request consumes one tenant concurrency slot. The defaults are 4 assignments, 12 shared model calls and a 120-second team deadline, with individual member limits still active. A caller or HTTP timeout may be shorter. Probes use a scripted response and do not count toward model calls. Excess attempts fail with `DELEGATION_LIMIT` or `MODEL_LIMIT`. A tool or specialist failure fails the request. The SDK does not retry the team automatically or roll back work. Callbacks must honor cancellation.

`result.text`, `receipts`, `executedTools` and `trace` describe the supervisor. `result.delegations` contains the specialist names, receipts, tool names, call counts, usage and traces in assignment order. The task and child answer are omitted. The supervisor sees the child answer and may reproduce it. `result.modelCalls` and `result.usage` cover the **entire team**. See [traces and cost estimates](model-usage.md). Tool filtering and separate processes do not provide an OS sandbox. Use only trusted plugins.

## 中文说明

运行 `npm run build` 和 `node examples/service-team.mjs`。示例先记录用户明确指定的订单号。第二轮并行读取退货政策和查询订单，物流专家调用订单工具与计算器插件。草稿给出剩余 4 天和政策引用，交给客服复核。模型响应由脚本提供，工具、插件和 DSH 进程实际运行。

业务上必须执行的步骤可放入 [DAG](dag.md)。需要模型判断是否分工时，使用 `createAgentTeam`。上面的配置用 `requiredSpecialists` 指定必须参与的专家，用 `requiredTools` 要求订单工具回执。只看工具名无法证明查的是正确订单，业务工具需独立校验用户、资源和参数。

- `gateway.team` 执行一次无历史的委派。`gateway.chat` 默认使用普通 Agent，指定 `chatWith: 'team'` 后才让主管读取当前会话。`retain` 明确选择写入的事实，返回 `null` 跳过本轮。示例只保留订单编号。
- 只有主管可调用 `delegate`。专家获得任务文本和同一业务身份，单独启动 DSH 进程。主管可能主动复制历史内容到任务中。请校验任务全文和专家权限，跨供应商调用时尤其要限制可传递的内容。
- 授权函数会多次执行，应当只读，并能反映当前资源权限。模型调用前、工具执行前后、写入记忆前和返回前都会复核相关授权。上游已收到的数据无法撤回。敏感操作需要业务方另行审批。
- 每次请求默认最多委派 4 次，主管和全部专家共享 12 次模型调用额度和 120 秒总时限。成员自身及 HTTP 的更短限制仍生效。任一失败都会终止请求。已执行的副作用不会自动撤销。
- 顶层 `modelCalls` 和 `usage` 已包含专家，`trace`、`receipts` 和 `executedTools` 属于主管。按 `delegations` 查看专家回执与追踪。HTTP 只投影公开字段。主管回答可能复述专家内容，返回客户前仍需业务校验。

## Local model check / 本地模型验证

```sh
DSH_APP_BASE_URL=http://127.0.0.1:8080/v1 DSH_APP_MODEL=default_model npm run test:agents:live
```

Point the command at your loopback OpenAI-compatible server with streaming and tool calling. Add `-- --postgres` after configuring the [disposable database](postgres.md#local-evaluation). The [test](../test/integration/live-agents.mjs) uses generated case and pickup codes, two tenants with the same user and thread IDs, and actual HTTP requests. It rebuilds the gateway, checks recall, verifies a delegated order lookup, invalidates the old snapshot and checks both routes after session revocation.

On 2026-12-12, local Qwen3-1.7B-4bit with MLX LM 0.32.2 passed these cases with both memory and PostgreSQL. In an earlier trial, replaying a whole user turn caused the model to repeat its old acknowledgment. Retaining only a validated case number fixed that sample. This small test measures integration behavior only. It does not establish broader model quality, prompt injection resistance or production isolation.

2026 年 12 月 12 日，本地 Qwen3-1.7B-4bit 在内存与 PostgreSQL 两种存储上通过了上述检查。测试中两个租户使用相同的用户名和会话名，分别保存随机工单号。重建网关后检查召回结果，委派物流专家查询各自的随机取件码，再验证清空记忆与撤销登录。初次尝试保存整句提问时，模型在第二轮沿用了旧的“只回复收到”指令。改成仅保存校验后的编号后，该样例通过。该结果仅覆盖合成样本，未验证 DeepSeek 官方接口、生产隔离或通用抗提示注入能力。
