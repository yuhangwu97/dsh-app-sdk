<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/"><img src="site/assets/sdk-banner.svg" width="100%" alt="DSH App SDK"></a>
</p>

<p align="center"><strong>用 TypeScript、Go 或 Python 把 AI 智能体接入现有业务系统。</strong></p>

<p align="center">
  <a href="https://yuhangwu97.github.io/dsh-app-sdk/preview/"><strong>在线体验</strong></a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#接入自己的应用">接入指南</a> ·
  <a href="README.zh-CN.md">中文文档</a> ·
  <a href="README.en.md">English</a>
</p>

<a id="项目简介"></a><a id="核心功能清单"></a><a id="核心优势"></a><a id="核心架构边界"></a>

- **查询业务数据**　接入知识库和业务 API，用动态表单补齐参数，用卡片展示结果。
- **审批与执行**　写入前按规则送审。遇到超时或断线，先查原单回执，避免重复提交。
- **核对费用**　按请求查看模型用量、预估费用和账单金额，业务失败后仍可对账。

## 快速开始

用库存补货示例跑一次采购审批。需要 **Node.js 24.9+** 和网络连接。示例使用模拟库存和审批人，无需模型密钥。

```sh
npx --package=@yuhangwu97/dsh-app-sdk@0.11.0 dsh-app init replenishment ./restock-agent
cd restock-agent
npm install --ignore-scripts
npm start -- purchase
```

东仓缺 8 件，西仓调不出足够库存。智能体核对报价和预算，经采购、财务两级审批后，终端会显示采购申请号 **`PO-001`**。

再运行 `npm start -- lost-reply`，模拟调拨成功后断线。台账会显示一次写入（`writeCalls: 1`）和一次回执查询（`receiptQueries: 1`）。[更多补货场景 →](docs/replenishment.md)

<a id="三语言能力一览"></a><a id="three-language-sdk"></a><a id="10-秒看懂代码"></a>

## 接入自己的应用

[TypeScript / Node.js](docs/node-api.zh-CN.md) · [Go 1.22+](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/go/README.md#中文说明) · [Python 3.10+](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/clients/python/README.md#中文说明) · [React / Vue](docs/chat-ui.md) · [可视化编排](docs/studio.zh-CN.md)

| 你想做什么 | 推荐入口 |
| --- | --- |
| 接入已有模型和知识库 | [模型网关](docs/model-gateway.zh-CN.md) · [进程内运行](docs/host-runtime.md#中文说明) · [知识库与权限](docs/knowledge-api.zh-CN.md) |
| 从接口文档生成业务流程 | [HTTP 认证与编排](docs/http-actions.zh-CN.md) · [OpenAPI 工具](docs/openapi-tools.md) |
| 跨语言办理同一笔申请 | [Go 与 Python 本机联调](docs/artifact-archive.md) · [表单、审批与回执](docs/client-compatibility.md#conversations-and-cards) |
| 多实例执行与故障恢复 | [幂等写入与回执](docs/business-receipt-connector.md) · [外部制品库联调](docs/artifact-registry.md) · [PostgreSQL 主从切换](docs/postgres-ha.zh-CN.md) |
| 管理模型费用 | [成本账本](docs/model-ledger.zh-CN.md) · [计量恢复与批量对账](docs/postgres-model-ledger.zh-CN.md) |

**版本选择**　补货示例使用 [npm 0.11.0](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.11.0)。使用单轮查询（`readTurn`）或 PostgreSQL 计量恢复时，请从 `main` 的同一提交构建网关和客户端。[查看版本兼容性](docs/client-compatibility.md#中文说明)

<a id="系统架构"></a><a id="architecture"></a><a id="技术深度文章"></a><a id="engineering-deep-dives"></a><a id="可选配套应用"></a><a id="深入文档导航"></a>

---

[官网](https://yuhangwu97.github.io/dsh-app-sdk/) · [架构设计](docs/architecture.md#中文架构概览) · [技术文章](https://yuhangwu97.github.io/dsh-app-sdk/articles/) · [更新日志](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CHANGELOG.md) · [参与贡献](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/CONTRIBUTING.md) · [MIT 许可](LICENSE)
