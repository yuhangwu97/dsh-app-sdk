# 独立轻量客户端

已有 DSH App SDK 网关的项目可以只安装 `@yuhangwu97/dsh-app-client`。它和完整 SDK 的 `/client`、`/vercel` 共用源码，包含 ESM 和类型声明，运行时依赖数为零。只在需要聊天界面时由应用提供 React 或 Vue。创建应用、模型调用、业务授权和工具执行仍由服务端负责。

## 使用 npm 安装

在 npm 首次发布完成前，从 [GitHub Release v0.12.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.12.0) 直接安装同版本 TGZ。使用[任务恢复](task-client.md)或[业务卡片](chat-ui.md#业务卡片)时，请在同版本 `0.12.0` 服务端启用对应能力。

```sh
npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-client-0.12.0.tgz
```

## createClient

示例要求服务端在[办公智能体](business.md)中启用 `getStock` 和 `reserveStock`。假设应用网关通过同源 `/ai` 转发，宿主的 `getSessionToken` 返回当前会话令牌，不含 `Bearer ` 前缀。模型密钥只留在服务端。

```ts
import { createClient } from '@yuhangwu97/dsh-app-client'

const client = createClient({ mode: 'app', baseURL: '/ai', token: getSessionToken })
const result = await client.run('查 WH01 仓库的 USB-C 库存，申请预留两件。')
if (result.status === 'completed') console.log(result.text)
else console.log(result.runId, result.approval.message)
```

同一个 `client` 可以访问服务端开放的人事、财务、库存、采购、销售和工单能力。服务端在 `business` 中选择操作、校验权限并持有下游凭据。前端只调用 `client.run` 或 `client.stream`，无需分别对接六套系统。

收到 `pending_approval` 时展示申请摘要，把原 `runId` 交给宿主审批流程。另一位获权用户作出决定后，由服务端调用 `app.resume`。申请人通过宿主查询原单回执，确认库存是否已预留。响应丢失时按原单查回，避免重复提交。

浏览器需要 Fetch、Streams 和 `AbortSignal.any`。在 Node.js 中传入完整的 HTTPS 基地址，本机回环可用 HTTP。基地址不用附加 `/v1/app`。仓库使用 TypeScript 5.9.3 编译，消费端需要 DOM 类型。服务端开启记忆时，为每次调用传入 `{ thread }`。

| 已有导入 | 独立包入口 | 适用场景 |
| --- | --- | --- |
| `@yuhangwu97/dsh-app-sdk/client` | `@yuhangwu97/dsh-app-client` 或其 `/client` | [JSON 和 SSE](client-compatibility.md)、[React 与 Vue](chat-ui.md) |
| `@yuhangwu97/dsh-app-sdk/vercel` | `@yuhangwu97/dsh-app-client/vercel` | `createDshTransport` 支持 `chat`、`ask` |

已有项目可继续沿用完整 SDK。迁移时在同一个应用内统一导入来源，避免混用两个包的 `ClientError` 做 `instanceof` 判断。

## 流协议（SSE）

非组合调用（`run`、`chat`、`team`、`search`、`ask`、`sync`）的 Go/Python 客户端使用与浏览器/JS 客户端相同的严格 SSE 校验：流以 `status` 事件开始，JSON 为 `{"status":"processing"}`；可选 `heartbeat` 的负载必须为 `{}`；只允许一个终态 `response`（或处理后的 `error`）。`response` 之后只允许注释或空行直到干净 EOF。额外帧、未知或多余字段、重复的 `event`/`data` 字段、没有事件的数据、错误的首个 `status`、带字段的心跳或未终止的尾行返回 `INVALID_RESPONSE`；在终态前遇到 EOF 返回 `INCOMPLETE_STREAM`。终态 `error` 立即按其允许的错误码返回，不再读取尾部。`progress` 仅用于组合应用；取消、超时、大小限制与隐私行为不变。Go/Python 旧实现收到首个 `response` 即返回，未校验处理中状态与尾部；请同时升级网关与客户端。

## 恢复原会话

在网关的预设应用启用 `conversations`，前端用上面的 `client` 读取当前用户有权访问的会话。

```ts
const { threads } = await client.conversations.list()
const [thread] = threads
if (thread) {
  const { turns } = await client.conversations.read(thread)
  console.log(turns.at(-1)?.status)
}
```

使用 [React 或 Vue 聊天组件](chat-ui.md#会话恢复与动态表单)时，传入稳定的 `thread` 并设置 `persist: true` 即可恢复提问、表单和待审批状态。自建页面可调用 [client.conversations](refund.md#clientconversations) 提交回答或读取原单回执。查看任务时启用 [followApproval](task-client.md#followapproval) 可跨审批阶段继续订阅。

## 接续任务和呈现卡片

当网关启用任务路由后，使用当前会话恢复已有任务。宿主提供原任务号 `taskId` 和用于停止观察的 `signal`。刷新后继续按原号读取，不要重新提交写入。

```ts
for await (const state of client.tasks.watch(taskId, { signal })) {
  console.log(state.status)
}
```

需要展示业务卡片时，在创建组合客户端时指定 `cards: true`。服务端必须显式配置返回字段。只用本地已注册的组件呈现已校验的数据。

## 离线安装

从 [GitHub Release v0.12.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.12.0) 下载客户端 TGZ 和同一版本的 `SHA256SUMS`，在文件所在目录执行以下命令。

```sh
archive=yuhangwu97-dsh-app-client-0.12.0.tgz
grep -F "  $archive" SHA256SUMS | shasum -a 256 -c - &&
  npm install --offline --ignore-scripts --no-fund --no-audit "./$archive"
```

官网[滚动安装包](https://yuhangwu97.github.io/dsh-app-sdk/downloads/client/dsh-app-client.tgz)随主干更新，使用独立的 [SHA-256](https://yuhangwu97.github.io/dsh-app-sdk/downloads/client/SHA256SUMS) 和[构建提交](https://yuhangwu97.github.io/dsh-app-sdk/downloads/SOURCE_COMMIT)。

## 从源码打包

在 [`v0.12.0` 源码](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.12.0) 根目录用 Node.js 22+ 构建（客户端构建不运行 DSH 运行时）。已有构建依赖时可跳过第一条命令。

```sh
npm ci --ignore-scripts
npm run pack:client
```

第二条命令调用独立包的 `prepack` 编译入口，打包时需允许该脚本运行。根目录生成 `yuhangwu97-dsh-app-client-0.12.0.tgz`。分发时记录源码提交和归档校验值。前端项目只需要这个归档。

## 本地体验

在已打包的仓库根目录运行以下命令，启动[离线订单服务](../examples/app-server.mjs)。

```sh
npm run build:core
node examples/app-server.mjs
```

另开终端，从同一仓库根目录把[客户端示例](../examples/light-client.mjs)和 TGZ 复制到一个空目录。以下两条调用各发起一轮合成会话。

```sh
demo="$(mktemp -d)"
cp examples/light-client.mjs yuhangwu97-dsh-app-client-0.12.0.tgz "$demo/"
cd "$demo"
npm init -y
npm install --offline --ignore-scripts --no-audit --no-fund ./yuhangwu97-dsh-app-client-0.12.0.tgz
node light-client.mjs
node light-client.mjs --json
```

SSE 输出以 `run.start` 开始，在 `run.finish` 显示七天退货政策。JSON 返回 `completed`。示例只连接本机 4319 端口，使用合成会话 `demo`。结束后在服务端终端按 Ctrl+C。
