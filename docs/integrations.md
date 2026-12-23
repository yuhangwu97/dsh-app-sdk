# Connect your own systems

[中文说明](#中文说明) · [Host module](../examples/integrations.mjs) · [Executable scenario](../test/integrations.test.mjs)

A support rep asks how many days remain for a return. The order belongs in the order service. The policy stays in the knowledge base. Only the model needs both pieces of information.

| Step | Component | Boundary |
| --- | --- | --- |
| Verify the session | [Tenant gateway](tenant-gateway.md) | The service supplies the tenant and user. The client passes a session. |
| Read a policy | [Dify or RAGFlow](rag.md) | A host-selected dataset receives the search query. Check document access before accepting passages. |
| Apply instructions | [Returns Skill](../examples/skills/returns/SKILL.md) | The host selects the file. Instructions cannot add tools. |
| Read delivery time | [MCP](mcp.md) | Expose only `orders.lookup` as `lookup_order`. Authorize each order and keep only `daysSinceDelivery`. |
| Compute and cite | [DSH plugin](dsh.md) and [knowledge answers](node-api.md) | Check the tool receipt and cited passages. Revalidate access during the run. |

## Reproduce the scenario

From this repository with Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+) installed, run the following commands. No external model, knowledge base or MCP credentials are needed.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node --test test/integrations.test.mjs test/rag.test.mjs
```

The combined scenario uses a local Dify HTTP fixture, a reviewed local Skill, a real DSH process, the official MCP client and server over an in-memory connection, the calculator plugin and a scripted model. It checks both access denial and loss of permission after lookup. RAGFlow is covered by separate HTTP contract tests. Run [the deployment check](rag.md#check-a-deployment--实例验收) against the actual dataset before connecting a model.

## Wire it into a service

Use these imports in a module at the repository root. Supply your authenticated MCP client, model, credentials and policy functions from server code. The service owns connection setup and shutdown.

```js
import { createReturnsGateway, askReturnWindow } from './examples/integrations.mjs'
import { calculator } from './examples/plugins.mjs'

export async function connectReturns(host) {
  const gateway = await createReturnsGateway({
    tenant: host.tenant,
    authenticate: session => host.authenticate(session),
    model: host.model,
    dify: {
      baseURL: host.knowledgeURL,
      apiKey: host.knowledgeKey,
      datasetId: host.dataset,
      authorize: who => host.canSearch(who),
      allowDocument: (who, id) => host.canRead(who, id),
    },
    client: host.ordersClient,
    authorizeOrder: (who, id) => host.canViewOrder(who, id),
    plugins: [calculator],
  })
  return (session, orderId, signal) => askReturnWindow(gateway, session, orderId, signal)
}
```

The search term is fixed to `returns`. It omits the order number. The model sees the order ID, authorized passages and selected tool outputs. Treat the reply as a draft. Have business code check the exact order, window and final eligibility before authorizing any refund. A receipt proves that a named tool ran. It cannot establish the correctness of an answer.

For another application, construct a tenant with `knowledge: ragflowKnowledge(options)`, `difyKnowledge(options)`, `markdownKnowledge()` or your own [Knowledge](../src/contracts/knowledge.ts) implementation. Go and Python clients can keep the same gateway contract. The remote retrieval adapters are read-only. Use the original platform to ingest documents.

## Design references

The SDK follows [Agent Skills](https://agentskills.io/specification). Its separation of discovery and activation draws on [Codex Skills](https://developers.openai.com/codex/skills/). The distinction between tool visibility and permission to execute follows the open-source Codex CLI's [tool exposure](https://github.com/openai/codex/blob/21765ec280336e7934916682af871d2d7893c859/codex-rs/core/src/mcp_tool_exposure.rs#L247-L284) and [approval handling](https://github.com/openai/codex/blob/21765ec280336e7934916682af871d2d7893c859/codex-rs/core/src/mcp_tool_call.rs#L1818). These are design references. This SDK uses DeepSeek Harness and host-provided authorization functions.

## 中文说明

客服想知道某个订单还能退几天。上面的代码可放在仓库根目录，用已有会话服务、知识库地址、订单 MCP 客户端和鉴权函数构造 `connectReturns(host)`。返回的函数接收会话、订单号和取消信号。

- 网关核验会话，按租户选择知识库。Dify 只收到固定检索词 `returns`。宿主按文档 ID 过滤，调用过程中复核权限。
- [退货 Skill](../examples/skills/returns/SKILL.md) 给出操作步骤。宿主仅开放查询签收时间的工具，执行前核查订单权限。模型可看到订单号、有权读取的政策和签收天数，看不到示例订单中的地址字段。
- 示例用 DSH 计算器算出剩余天数，核对工具回执和引用。回执只能证明发生了工具调用。退款资格、订单匹配和实际退款仍由业务代码决定。

运行上方测试可复现正常查询、拒绝访问和查询中途撤权。组合测试使用真实 DSH、MCP 官方内存传输、计算器、脚本模型和本地 Dify 模拟接口。RAGFlow 单独执行 HTTP 协议回归。[真实知识库验收](rag.md#check-a-deployment--实例验收)使用企业自己的服务地址和预期文档。

其他业务可在 `createTenantGateway` 中配置 `knowledge: ragflowKnowledge(options)`，或实现同一 `Knowledge` 接口。Go 与 Python 继续调用原有网关。Dify 与 RAGFlow 接入只读，文档更新仍由各自平台管理。技能按需加载和工具权限分离参考了 [Codex CLI 的开源设计](#design-references)。
