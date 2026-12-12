# DSH App SDK

[English](README.md) · **简体中文** · [TypeScript](docs/node-api.zh-CN.md) · [Go](clients/go/README.md) · [Python](clients/python/README.md) · [OpenAPI](docs/openapi.json)

把 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 接入现有业务系统。用 TypeScript 注册订单查询等业务工具、管理知识库和编排审批流程，Go 和 Python 服务通过同一个网关调用 Agent。

**开发预览 `0.1.0-dev.6`**　[MIT](LICENSE) · 独立社区项目 · 从源码安装，尚未发布到 npm 或 PyPI

## 先跑通一笔退货咨询

客户先说“记住订单 A41”，然后问“还能退几天？”示例会并行查退货政策和签收日期，物流专家调用订单工具和计算器插件，最后生成附有政策来源的客服草稿。

```sh
git clone https://github.com/yuhangwu97/dsh-app-sdk.git
cd dsh-app-sdk
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node examples/service-team.mjs
```

预期结果是**还剩 4 天**，引用 `returns#p1` 的第 1 版。终端还会显示每个节点的状态、尝试次数和耗时。示例使用脚本模型，无需密钥，DSH、插件和订单工具实际运行。[查看工作流](examples/service-team.mjs) · [查看工具与权限配置](examples/server.mjs)

需要 Node.js 24.9+、npm、约 1 GB 安装空间，以及启动子进程和监听回环端口的权限。首次安装需要访问 npm 仓库。

## 选择接入方式

| 业务服务 | 接入方式 | 可用能力 |
| --- | --- | --- |
| [TypeScript / Node.js](docs/node-api.zh-CN.md) | 直接导入 SDK | 注册工具、接入插件、写入知识库、定义和恢复流程、启动网关 |
| [Go](clients/go/README.md) | Go 标准库客户端 | 五个 HTTP 接口、类型化结果、`context.Context` 取消、SSE 进度 |
| [Python](clients/python/README.md) | Python 标准库客户端 | 五个 HTTP 接口、`TypedDict` 结果、超时和 SSE 进度 |
| [其他语言](docs/openapi.json) | Bearer 会话 + JSON 或 SSE | 按 [HTTP 协议](docs/http.md#中文说明) 接入已有服务 |

### TypeScript 直接调用

在本仓库构建后，以下代码可保存为 `demo.mjs` 运行。检索无需模型。集成到其他项目时，先按[安装指南](docs/node-api.zh-CN.md#将包引入现有应用)安装本地 tarball。

```js
import { markdownKnowledge, syncKnowledge } from '@yuhangwu97/dsh-app-sdk'

const index = markdownKnowledge()
await syncKnowledge(index, {
  tenant: 'shop',
  source: 'help-center',
  changes: [{ op: 'upsert', id: 'returns', markdown: '签收后 7 天内可以退货。' }]
})
const hits = await index.search('退货', { tenant: 'shop', user: 'lin' })
console.log(hits[0].text)
```

### Go 和 Python 调用网关

在仓库根目录启动演示服务，另开终端运行客户端。服务默认监听 `http://127.0.0.1:8787`。演示账号只用于本机合成数据。

```sh
npm run serve -- --plugins
```

**Go 1.22+**　运行 `(cd clients/go && go run ./examples/support)`。在现有 Go 模块中运行 `go get github.com/yuhangwu97/dsh-app-sdk/clients/go@main`，包名为 `dshapp`。

```go
client, err := dshapp.New("http://127.0.0.1:8787", "demo-session")
if err != nil { log.Fatal(err) }
result, err := client.Ask(context.Background(), "returns", "How long do I have?")
if err != nil { log.Fatal(err) }
fmt.Println(result.Answer, result.Citations)
```

**Python 3.10+**　在虚拟环境中安装 `python3 -m pip install ./clients/python`，再运行 `python3 clients/python/examples/support.py`。

```python
from dsh_app_sdk import Client

client = Client("http://127.0.0.1:8787", "demo-session")
reply = client.ask("returns", "How long do I have?", on_status=print)
print(reply["answer"], reply["citations"])
```

两种客户端都应收到 7 天的退货政策和来源。SSE 会发送处理状态、心跳和最终结果。部署时由服务端验证登录会话，选择租户和模型。客户端无需持有模型密钥，不能指定租户身份、工具权限或要安装的插件。

## 按业务场景找示例

| 想做什么 | 先看这里 |
| --- | --- |
| 整理企业资料，增量同步权限与修订 | [导入 PDF、Word、Excel](docs/documents.md#中文指南) · [同步预演](docs/sync.md) · [混合检索](docs/postgres.md#接入指南) |
| 判断检索有没有改善 | [命中率、召回率、MRR 和越权检查](docs/retrieval.md) · [运行示例](examples/retrieval.mjs) |
| 审核后发布知识，重启后接续 | [政策发布示例](examples/policy-review.mjs) · [持久化工作流](docs/durable.md) · [单次审批](docs/checkpoint.md) |
| 让 Agent 记住用户选择并委派任务 | [选择性记忆](docs/memory.md#中文指南) · [多 Agent 协作](docs/agent-team.md#中文说明) |
| 控制并行、分支和失败重试 | [基础 Workflow](docs/workflow.md) · [DAG 与执行记录](docs/dag.md#中文说明) |
| 接入已有 DSH 插件或开发新插件 | [安装与复用](docs/plugin-catalog.md#项目接入) · [市场检索和插件模板](docs/plugin-development.md#中文说明) |
| 追踪费用和限制请求 | [租户网关](docs/tenant-gateway.md#租户网关) · [跨进程配额](docs/quota.md) · [调用追踪与估算](docs/model-usage.md) |

## 真实模型与验证边界

使用本机兼容服务时，按实际端口和模型 ID 执行。

```sh
DSH_APP_BASE_URL=http://127.0.0.1:8080/v1 DSH_APP_MODEL=default_model npm run test:review:live
DSH_APP_BASE_URL=http://127.0.0.1:8080/v1 DSH_APP_MODEL=default_model npm run test:clients:live
```

第二条命令需要 Go 和 Python，分别用 JSON、SSE 验证两个租户的答案和引用。

本地 Qwen3-1.7B-4bit 已验证两个租户的知识更新、引用和权限撤销。BGE 与 pgvector 在 4 条刻意改写的中文问题上全部首位命中。样本很小，详见[检索评测](docs/retrieval.md)和[模型联调记录](docs/live-evaluation.md)。DeepSeek 官方付费接口尚未实测。

`npm test` 运行本地回归。`npm run test:pack` 验证独立项目安装。安装 Go 与 Python 后，`npm run test:clients` 会自动启动临时网关并运行两种客户端。

**生产边界**　只加载经过审查的插件。独立工作目录、网关授权和数据库行策略不能提供操作系统级隔离。请勿用当前预览版承载互不信任的客户。上线前需验证运行环境隔离、网络出口、日志脱敏、业务写入幂等性与数据留存策略。
