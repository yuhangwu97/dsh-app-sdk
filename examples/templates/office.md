# 办公智能体 · Office agent

使用 Node.js `^24.22.3 || >=26.13.1`（DSH 0.3 引擎范围，Node 25 不支持；宿主模式支持 Node.js 22+），在本目录执行以下命令。首次安装需要访问 npm，演示无需模型密钥。

Use Node.js `^24.22.3 || >=26.13.1`（DSH 0.3 引擎范围，Node 25 不支持；宿主模式支持 Node.js 22+） in this directory. Installation requires npm access. The demo needs no model key.

```sh
npm install --ignore-scripts
npm start
```

每次启动使用独立的模拟数据。助手查假期、预算和库存，仓管批准预留后库存从 12 变成 10。运行 `npm start -- --reject` 查看拒绝流程，库存仍为 12。

Each run starts with fresh fixtures. The agent checks leave, budget and stock. Approval reserves two items and reduces stock from 12 to 10. Run `npm start -- --reject` to decline and keep all 12.

- [应用入口 · App](app.mjs) · [本地模拟服务 · Local demo](office-demo.mjs)
- [真实系统接入](https://yuhangwu97.github.io/dsh-app-sdk/docs/business/) · [Integration guide](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/business/)

上线前替换模拟身份、模型、内存存储和业务网关，审批决定必须由有权的另一位用户作出。请保留随附的 SDK 压缩包，项目从本地文件安装该版本。

Replace the demo sessions, model, memory store and gateway before deployment. Require a separate authorized reviewer to make each decision. Keep the bundled SDK archive as the project installs it from disk.
