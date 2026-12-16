## 企业管理控制台与生产验收

[中文指南](https://yuhangwu97.github.io/dsh-app-sdk/docs/console/) · [English](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/distribution/) · [版本差异](https://github.com/yuhangwu97/dsh-app-sdk/compare/v0.1.0-dev.10...v0.1.0-dev.11)

这是 GitHub 预览版。Node.js 24.9+ 可直接安装以下 TGZ，无需 npm 账号或模型密钥。npm 和 PyPI 尚未上架。

```sh
npm install --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz
npx --no-install dsh-app doctor
npx --no-install dsh-app console --demo
```

打开终端输出的回环地址。演示使用合成数据，可以切换管理员、审批员和审计员。按 Ctrl+C 停止。请勿将演示服务暴露到公网。

- 控制台支持成员撤权、应用预算预占及结算、审批防重、审计回看和报告导入。可接入宿主会话和 PostgreSQL。
- SDK 新增操作授权、答案与引用核对、审批恢复、部分写入对账、知识治理及九个行业试点。
- 运行 `npx --no-install dsh-app verify --enterprise --output checks-01` 生成本地 JSON 和 HTML 报告。使用 [严格验收](https://yuhangwu97.github.io/dsh-app-sdk/docs/production/) 核对目录撤权、外部知识库、真实模型、供应商账单、恢复演练和持续负载。没有目标配置时六项均为待验，严格检查退出码为 1。

## Downloads

Install the Node.js preview from the GitHub URL above. The console is a loopback demo. The [SDK regression run](https://github.com/yuhangwu97/dsh-app-sdk/actions/runs/49768800748) covers offline scenarios, OAuth, PostgreSQL recovery and installations from the packed SDK. Production acceptance requires independent target evidence.

| Asset | Use |
| --- | --- |
| `yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz` | Node.js SDK, types, CLI and console |
| `dsh_app_sdk-0.1.0.dev11-py3-none-any.whl` and `.tar.gz` | Python 3.10+ client and source distribution |
| `dsh-app-java-0.1.0-dev.11.zip` | Java 17 Maven repository layout |
| `clients/go/v0.1.0-dev.11` | Go module tag, install with `go get github.com/yuhangwu97/dsh-app-sdk/clients/go@v0.1.0-dev.11` |
| `knowledge-check.html`, `check.mjs`, `sample.json`, `sample-trace.json` | Offline knowledge evaluation kit |
| `plugin-directory.html` | Offline searchable community snapshot |
| `compatibility.json` | SDK catalog compatibility checks for the pinned versions |
| `community-checks.json` | Four historical community plugin runs from 2026-12-13 |
| `SHA256SUMS` | Verify all eleven uploaded files with `shasum -a 256 -c SHA256SUMS` |
