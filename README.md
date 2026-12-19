<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/"><img src="site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK"></a>
</p>

<p align="center"><strong>用 TypeScript、Go 或 Python 把 AI 智能体接入现有业务系统。</strong></p>

<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/preview/"><strong>在线体验</strong></a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="README.zh-CN.md">中文开发指南</a> ·
  <a href="README.en.md">English</a> ·
  <a href="CHANGELOG.md">v0.11.0 更新</a> ·
  <a href="LICENSE">MIT</a>
</p>

<a id="项目简介"></a><a id="核心功能清单"></a><a id="核心优势"></a><a id="核心架构边界"></a>

- **接入知识库和业务 API**，用动态表单补齐信息，用卡片展示结果。
- **写入前按需审批，中断后查回执**。多个实例共享执行记录，避免重复提交同一笔业务。
- **按请求核对模型成本**，区分 Token 用量、预估费用和账单金额。业务失败后仍可对账。

## 快速开始

用库存补货示例体验一次采购审批。需要 **Node.js 24.9+**，首次安装需联网。示例使用模拟库存和审批人，无需模型密钥。

```sh
npx --package=@yuhangwu97/dsh-app-sdk@latest dsh-app init replenishment ./restock-agent
cd restock-agent
npm install --ignore-scripts
npm start -- purchase
```

其他仓库无法调出足够库存时，智能体核对报价和预算。采购、财务依次批准后，终端会显示采购申请号 `PO-001`。[试试拒绝审批或中断恢复 →](docs/replenishment.md)

<a id="三语言能力一览"></a><a id="three-language-sdk"></a><a id="10-秒看懂代码"></a>

## 接入自己的应用

[TypeScript](docs/node-api.zh-CN.md) · [Go 1.22+](clients/go/README.md) · [Python 3.10+](clients/python/README.md) · [React / Vue](docs/chat-ui.md) · [可视化搭建](docs/studio.zh-CN.md)

补货示例使用 npm 已发布版本。体验并发审批、回执恢复和独立成本账本时，请用同一份 [v0.11.0 源码](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.11.0) 构建 Go 或 Python 客户端与网关。[查看版本兼容性](docs/client-compatibility.md)

| 你想做什么 | 从这里开始 |
| --- | --- |
| 接入模型或已有业务 API | [模型网关](docs/model-gateway.zh-CN.md) · [业务连接器](docs/connector-market.zh-CN.md) · [HTTP 认证与编排](docs/http-actions.zh-CN.md) · [OpenAPI 工具](docs/openapi-tools.md) |
| 让多个实例安全处理同一笔申请 | [工具审批](docs/tool-approval.md) · [回执契约](docs/business-receipt-connector.md) · [Go 与 Python 联调](docs/artifact-registry.md) |
| 管理预算与费用 | [模型成本账本](docs/model-ledger.zh-CN.md) · [对账接口](docs/model-costs.openapi.json) |

<a id="系统架构"></a><a id="architecture"></a><a id="技术深度文章"></a><a id="engineering-deep-dives"></a><a id="可选配套应用"></a><a id="深入文档导航"></a>

[官网](https://yuhangwu97.github.io/dsh-app-sdk/) · [架构设计](docs/architecture.md) · [技术文章](https://yuhangwu97.github.io/dsh-app-sdk/articles/) · [模型评测](docs/model-evaluation.zh-CN.md) · [贡献指南](CONTRIBUTING.md)
