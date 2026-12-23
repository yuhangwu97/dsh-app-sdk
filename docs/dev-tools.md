# 在本地调试组合应用

## dsh-app dev

在已有 npm 项目中使用 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+）。

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.12.0
npx --no-install dsh-app dev
```

打开终端输出的 `origin`，点击「运行应用」。默认使用固定的订单 A41、退货条款和脚本模型，无需模型密钥。修改问题仍演示相同的业务步骤。可选 `--port 4320` 指定端口，默认使用随机端口。Ctrl+C 退出。

传入本地调试模块时，`dsh-app dev` 会监视该入口模块并热重载其默认导出的目标，无需重启调试器：`origin`、端口与页面令牌保持不变；重载成功时在 stderr 输出 `[dsh-app dev] reloaded <file>`，重载失败（语法错误、缺少默认导出或目标无效）时保留上一个可用目标并输出 `[dsh-app dev] reload failed; keeping previous target (<code>)` 警告。重载成功后会尽力关闭上一个目标的应用：支持目标顶层 `close` 或 `app.close`，同步抛错或 Promise 拒绝会被忽略，不会阻止重载或服务；没有 `close` 的目标不变。`handle.close()` 是幂等的，并会关闭当前目标的应用（固定目标与离线目标也一样）。只重载入口模块本身，其静态导入的兄弟模块仍留在 Node 模块缓存中；带查询参数入口模块与静态导入无法由 Node 驱逐，长时间会话请重启调试器。离线模式（不带模块参数）不启用监视。`close()` 或 Ctrl+C 会停止监视与 HTTP 服务。

- 左侧显示本次回复和状态。右侧显示 [app.stream](runtime-events.md#appstream) 事件距开始的毫秒数、模型调用次数和用量。连续文本片段合并为一行，最多显示最近 200 行。用量缺失时显示横线。
- 正常顺序为检索、调用和返回工具、回复文本、引用、用量、完成。待审批只展示摘要，由宿主在 [app.resume](tool-approval.md#appresume) 中单独处理。
- 「停止」会断开请求，并向应用传递取消信号。已发生的写入须按原单核对。请勿用重发问题代替查询回执。

## startAppDebugger

要调试自己的应用，在本机可信的 ESM 文件中默认导出 `{ app, session }`，按需增加 `thread` 和 `query`。开启记忆必须设置线程。可以将[示例模块](../examples/debug.mjs)保存为项目根目录的 `debug.mjs`。

```sh
npx --no-install dsh-app dev ./debug.mjs --port 4320
```

也可以在服务启动脚本中调用以下方法，结束时执行 `await inspector.close()`。

```ts
import { startAppDebugger } from '@yuhangwu97/dsh-app-sdk/tooling'

const inspector = await startAppDebugger({ app, session })
console.log(inspector.origin)
```

调试器仅绑定本机 IPv4 回环地址，校验 Host、Origin 和页面请求令牌；热重载只重新加载 CLI 指定的入口文件，不接受请求触发的任意文件加载。一次运行一轮，问题最多 4096 个 UTF-16 单元，请求体最多 16 KiB，120 秒后发送取消信号。页面只提交问题，服务端保留会话。调试器不保存运行历史，应用自己的记忆、日志、配额与下游操作仍然生效。

仅在可信单用户机器上使用。不要做端口转发或公开代理。加载模块会执行本地代码。连接真实应用可能产生费用和写入，推荐使用隔离账号与只读工具。对话界面集成见 [React 和 Vue](chat-ui.md)。
