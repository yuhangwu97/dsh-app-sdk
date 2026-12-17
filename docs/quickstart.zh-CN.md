# 企业接入快速开始

[中文首页](../README.zh-CN.md) · [English](quickstart.md) · [安装包](distribution.md)

## 创建企业工作台

用 `enterprise` 模板生成一个 Node.js 服务和基于 **DSH AppFrame 原生组件** 改造的工作台。默认只在本机检索手册，无需模型密钥。

**[直接下载工作空间 ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip)** · [SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip.sha256)。解压后按项目中的 README 启动，已包含可编辑的 React 前端、Node.js 网关和 SDK 归档。也可用下面的命令生成同一个项目。

准备 **Node.js 24.9+** 和 Bash。在空目录运行以下命令，已有 npm 项目可跳过第一行。用密码管理器生成独立的 64 位随机十六进制令牌，出现提示时粘贴并按回车，终端不会回显。

```bash
npm init -y
npm install --ignore-scripts https://yuhangwu97.github.io/dsh-app-sdk/downloads/yuhangwu97-dsh-app-sdk-0.1.0-dev.12.tgz
npx --no-install dsh-app init enterprise my-service
cd my-service
npm install --ignore-scripts
(read -rs -p "Local workbench token: " token && DSH_SESSION_TOKEN="$token" npm start)
```

打开 [本机工作台](http://127.0.0.1:8787/)，输入同一个 `DSH_SESSION_TOKEN`，搜索“报销”。应看到“返程后 30 天内提交发票”。编辑 `handbook.md` 并重启即可换成自己的资料。

**开启问答与智能体**时，在服务端设置 `DSH_LIVE_MODEL=1` 并注入 `DEEPSEEK_API_KEY`，然后重启。模型调用可能产生费用，浏览器只需要会话令牌。

[工作台启动、授权与接口说明](../examples/templates/enterprise.md) · [企业接入与验收](enterprise-guide.zh-CN.md)

### 校验并保留安装包

**安装来源** · 官网 [dev.12 安装包](https://yuhangwu97.github.io/dsh-app-sdk/downloads/yuhangwu97-dsh-app-sdk-0.1.0-dev.12.tgz) 随 `main` 滚动更新，同一地址的内容可能变化。请保留原始安装包、[SHA256SUMS](https://yuhangwu97.github.io/dsh-app-sdk/downloads/SHA256SUMS)、生成目录中的 SDK 归档和锁文件。[GitHub dev.11](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11) 是固定版本，不含企业工作台。npm 官方仓库发布仍待授权。

需要先校验时，请将官网安装包和校验清单下载到同一目录。用下方命令替代上方的在线安装，校验通过后才会安装。安装成功后从 `npx --no-install dsh-app init enterprise my-service` 继续。

```bash
shasum -a 256 -c SHA256SUMS && npm install --ignore-scripts ./yuhangwu97-dsh-app-sdk-0.1.0-dev.12.tgz
```

### 接入自己的服务

- `app.mjs` 默认只绑定 `127.0.0.1`，令牌映射到单个本机操作者。接入其他用户前，替换会话验证、租户与操作权限，并同步资料读者范围。
- `business.mjs` 提供只读工单 API 和 DSH 插件接入点，两个示例默认关闭。先核对授权对象、工具清单和允许传给模型的字段。
- 从源码开发时，在 `main` 仓库根目录依次运行 `npm ci --ignore-scripts`、`npm run build` 和 `node dist/cli.js init enterprise my-service`，从上方 `cd my-service` 继续。

## 从应用模板开始

以下四种命令行模板也支持 [GitHub 固定版 dev.11](distribution.md#中文说明)。在独立的 npm 项目运行以下命令，无需模型密钥。已安装官网滚动版时，跳过第一行。

```sh
npm install --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz
npx --no-install dsh-app init knowledge handbook
cd handbook
npm install --ignore-scripts
npm start -- 差旅报销
```

| 模板 | 首次运行 | 替换为自己的业务 |
| --- | --- | --- |
| [general](../examples/templates/general.mjs) | `npm start` 检查 DSH 插件、工具和技能 | 选择本地或官方模型，按需开启工具 |
| [knowledge](../examples/templates/knowledge.mjs) | 返回 30 天内提交发票的规定及原文版本 | 设置 `HANDBOOK` 指向本地 Markdown |
| [support](../examples/templates/support.mjs) | `npm start -- A41` 查询剩余 4 天，`B12` 已过期 | 接入订单服务，保留工具授权 |
| [approval](../examples/templates/approval.mjs) | 默认待审批，`npm start -- approve` 通过后记账，`reject` 拒绝 | 接入独立审批人身份和持久存储 |

将命令最后的 `knowledge handbook` 替换为 `general my-agent`、`support service-desk` 或 `approval expenses`，再进入对应目录。模板默认使用合成数据或本地摘录，每次启动独立运行。[模板说明](../examples/templates/README.md)

## 先跑通一笔退货咨询

客户先说“记住订单 A41”，然后问“还能退几天？”示例会并行查退货政策和签收日期，物流专家调用订单工具和计算器插件，最后生成附有政策来源的客服草稿。

```sh
git clone https://github.com/yuhangwu97/dsh-app-sdk.git
cd dsh-app-sdk
git switch --detach v0.1.0-dev.11
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node examples/service-team.mjs
```

预期结果是**还剩 4 天**，引用 `returns#p1` 的第 1 版。终端还会显示每个节点的状态、尝试次数和耗时。示例使用脚本模型，无需密钥，DSH、插件和订单工具实际运行。[查看工作流](../examples/service-team.mjs) · [查看工具与权限配置](../examples/server.mjs)

需要 Node.js 24.9+、npm、约 1 GB 安装空间，以及启动子进程和监听回环端口的权限。首次安装需要访问 npm 仓库。

## 选择接入方式

| 业务服务 | 接入方式 | 可用能力 |
| --- | --- | --- |
| [TypeScript / Node.js](node-api.zh-CN.md) | 直接导入 SDK | 注册工具、接入插件、写入知识库、定义和恢复流程、启动网关 |
| [Go](../clients/go/README.md) | Go 标准库客户端 | 本地工作流、知识写入、六个接口、类型化结果、`context.Context` 取消、SSE 进度 |
| [Python](../clients/python/README.md) | Python 标准库客户端 | 本地工作流、知识写入、六个接口、`TypedDict` 结果、超时和 SSE 进度 |
| [Java 17 / Spring Boot](../clients/java/README.md) | Maven 客户端与 Starter | 六个同步 JSON 接口、自动装配、按请求传入会话 |
| [其他语言](openapi.json) | Bearer 会话 + JSON 或 SSE | 按 [HTTP 协议](http.md#中文说明) 接入已有服务 |

### TypeScript 直接调用

在本仓库构建后，以下代码可保存为 `demo.mjs` 运行。检索无需模型。集成到其他项目时，先按[安装指南](node-api.zh-CN.md#将包引入现有应用)安装本地 tarball。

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

**Go 1.22+**　运行 `(cd clients/go && go run ./examples/support)`。在现有 Go 模块中运行 `go get github.com/yuhangwu97/dsh-app-sdk/clients/go@v0.1.0-dev.11`，包名为 `dshapp`。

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

### 让业务服务写入知识库

在仓库根目录运行 `npm run serve -- --editing`。另开终端选择一条命令，验证预演、写入、检索和按版本删除。演示账号 `demo-editor` 仅用于本机。服务端默认关闭写入，读者和来源由宿主授权。[写入与隔离指南](enterprise.md#中文说明)

```sh
(cd clients/go && go run ./examples/workflow)
python3 clients/python/examples/workflow.py
```

Go 和 Python 的流程在调用方执行，支持条件分支和失败中止。需跨进程恢复时使用服务端持久化工作流。Java 项目可执行 `mvn -f clients/java/pom.xml install`，再按 [Spring Boot 示例](../clients/java/README.md)注入 DshGateway。

### 浏览插件

使用 `npx --no-install dsh-app plugins search dsh-calc-tool` 搜索社区。按[通用接入指南](community.md#中文说明)安装 npm 或 GitHub 插件，自动读取工具及参数并直接调用。下方为内置目录示例。

运行 `node dist/cli.js plugins browse plugins.html`，用浏览器打开生成的离线目录。可加载本地市场快照和[兼容性报告](plugin-development.md#中文说明)。已验证的 6 款插件通过了单独及组合测试，报告仅覆盖指定环境和版本。

## 按业务场景找示例

| 想做什么 | 先看这里 |
| --- | --- |
| 整理企业资料，增量同步权限与修订 | [导入 PDF、Word、Excel](documents.md#中文指南) · [同步预演](sync.md) · [混合检索](postgres.md#接入指南) |
| 判断检索有没有改善 | [命中率、召回率、MRR 和越权检查](retrieval.md) · [运行示例](../examples/retrieval.mjs) |
| 审核后发布知识，重启后接续 | [政策发布示例](../examples/policy-review.mjs) · [持久化工作流](durable.md) · [单次审批](checkpoint.md) |
| 让 Agent 记住用户选择并委派任务 | [选择性记忆](memory.md#中文指南) · [多 Agent 协作](agent-team.md#中文说明) |
| 控制并行、分支和失败重试 | [基础 Workflow](workflow.md) · [DAG 与执行记录](dag.md#中文说明) |
| 接入已有 DSH 插件或开发新插件 | [安装与复用](plugin-catalog.md#项目接入) · [市场检索和插件模板](plugin-development.md#中文说明) |
| 追踪费用和限制请求 | [租户网关](tenant-gateway.md#租户网关) · [跨进程配额](quota.md) · [调用追踪与估算](model-usage.md) |

## 真实模型与验证边界

配置服务端 `DEEPSEEK_API_KEY` 后，运行 `npm run test:official` 测试官方接口。该命令只使用合成数据，可能产生费用。

使用本机兼容服务时，按实际端口和模型 ID 执行。

```sh
DSH_APP_BASE_URL=http://127.0.0.1:8080/v1 DSH_APP_MODEL=default_model npm run test:review:live
DSH_APP_BASE_URL=http://127.0.0.1:8080/v1 DSH_APP_MODEL=default_model npm run test:clients:live
```

第二条命令需要 Go 和 Python，分别用 JSON、SSE 验证两个租户的答案和引用。

本地 Qwen3-1.7B-4bit 已验证两个租户的知识更新、引用和权限撤销。BGE 与 pgvector 在 4 条刻意改写的中文问题上全部首位命中。样本很小，详见[检索评测](retrieval.md)和[模型联调记录](live-evaluation.md)。DeepSeek 官方付费接口尚未实测。

`npm test` 运行本地回归。`npm run test:pack` 验证独立项目安装。安装 Go 与 Python 后，`npm run test:clients` 会自动启动临时网关并运行两种客户端。

**生产边界**　只加载经过审查的插件。独立工作目录、网关授权和数据库行策略不能提供操作系统级隔离。请勿用当前预览版承载互不信任的客户。上线前需验证运行环境隔离、网络出口、日志脱敏、业务写入幂等性与数据留存策略。
