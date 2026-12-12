# Start your application · 应用模板

In a generated directory, install the pinned SDK with `npm install --ignore-scripts` and run `npm start`. Use the matching command for the template you generated. The scripts run offline by default. Use a supported Node.js version (24.9+).

在新生成的目录执行 `npm install --ignore-scripts` 和 `npm start`。根据创建的模板选择下列命令。默认离线运行，Node.js 需为 24.9 或更高版本。

| Template | Command | Behavior |
| --- | --- | --- |
| knowledge | `npm start -- 差旅报销` | Quote the best passage with its version. Set HANDBOOK to a local Markdown path to change the source. 替换 Markdown 手册后可以查询自己的资料。 |
| support | `npm start -- A41` or `npm start -- B12` | Look up an order, check eligibility and draft a reply. 订单分别在退货期内和期外。 |
| approval | `npm start`, `npm start -- approve`, `npm start -- reject` | Simulate an expense request, approval or rejection. 只有审批通过后才会在内存中记账。 |

Each start creates a fresh demo with synthetic users. No real money moves. Replace demo sessions with host authentication and memory stores with persistent, tenant-bound adapters before deployment. Keep approval decisions with authorized reviewers.

Knowledge and support use a scripted model by default. Only set USE_DEEPSEEK=1 with a server-side DEEPSEEK_API_KEY if you have approval to send the input and selected passages or tool results to the provider. Online runs may incur charges.

每次启动创建独立样例。上线前应替换身份校验和存储，使用独立的审核人身份，保留幂等键。只有在允许向服务商发送问题、命中的文档或工具结果时，才同时设置 USE_DEEPSEEK=1 和服务端 DEEPSEEK_API_KEY。在线调用可能产生费用。
