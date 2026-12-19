# 智能库存补货 · Inventory replenishment

使用 Node.js 24.9+，首次安装需要访问 npm。Use Node.js 24.9+ with npm access for installation.

```sh
npm install --ignore-scripts
npm start
npm start -- purchase
npm start -- chat
```

默认从西仓调拨 8 件。采购分支依次由采购和财务审核。聊天分支回到原会话查看回执。
The example uses a local ERP, scripted model and simulated reviewers. Transfer fills the gap of eight units. Purchase requires buyer and finance review. Chat shows the receipt on the original turn.

其他示例模式 / More modes: `small` (10000 分，仅采购审批 / buyer only), `enough`, `budget`, `reject`, `withdraw`, `duplicate`, `restart`, `revoked`, `timeout`, `lost-reply`, `manual`, `assign`, `conflict`. Each invocation starts with fresh data. Restart recreates the app in the same process.

上线前替换身份、存储、业务服务和模拟审批。Replace the demo identities, storage, ERP and scripted approvals before deployment.

[接入指南](https://yuhangwu97.github.io/dsh-app-sdk/docs/replenishment/) · [Integration guide](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/replenishment/)
