# Host runtime · 宿主模型运行时

[中文说明](#中文说明) · [Client compatibility](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/client-compatibility.md#conversations-and-cards)

This guide covers **local builds from `main`** with Host packaging support. Check published versions separately. During normal `createAgent().run()` execution, `protocol: 'host'` selects the in-process runner and bypasses `runOnce`. It starts no DSH subprocess or loopback service. Your model adapter can call its configured provider.

## Build and install

**Regular SDK tarball.** The five direct DSH dependencies are `optionalDependencies`. A default install still includes them when available. If you already have a regular tarball built from source, run this command in your application directory.

```sh
npm install --omit=optional /path/to/regular-sdk.tgz
```

`--omit=optional` skips installing all optional dependencies, including optional packages unrelated to DSH. DSH entries can still appear in `package-lock.json`.

**Slim Host tarball.** From the SDK source checkout, use Node.js 22+ (host runtime needs no DSH subprocess) and pass the absolute path to an existing output directory. DSH-backed components still require Node.js `^24.22.3 || >=26.13.1`.

```sh
npm ci --ignore-scripts
npm run pack:host -- --pack-destination /path/to/existing-output-dir
```

In a separate, empty consumer directory, substitute the actual path to the Host tarball in this command.

```sh
npm install --ignore-scripts /path/to/actual-host.tgz
```

The Host tarball keeps the original SDK package name, version, and public Host import paths, including `@yuhangwu97/dsh-app-sdk/runtime`. Its manifest has `"private": true` and no DSH dependency entries, so `--omit=optional` is unnecessary. The tarball omits the `/native` export and the DSH CLI. Choose one tarball per application because both use the same package name.

For archiving real artifacts from cross-language workflows, see the [artifact archive guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/artifact-archive.md).

## Connect an existing model adapter

Import `createAgent` and the types from the public `@yuhangwu97/dsh-app-sdk/runtime` subpath of the same `main` build. Pass your existing, trusted host callback as `step`. It receives the run input, available tools and completed tool results from this run. Convert `tools[].parameters`, the SDK’s parameter-description map, to your provider’s format and supply any structure it requires for a complete JSON Schema. Each step can return synchronously or via a promise. Map the provider response to `{ text }` or a single `{ tool, args }`, with optional `usage`, and leave tool dispatch to the SDK. Keep credentials and the adapter on the server.

```ts
import { createAgent, type AgentOptions, type HostModel, type HostStep } from '@yuhangwu97/dsh-app-sdk/runtime'

export function createHostAgent(
  name: string,
  step: HostStep,
  options: Pick<AgentOptions, 'tools' | 'requiredTools' | 'checkAccess'> = {},
) {
  const model: HostModel = { protocol: 'host', name, step }
  return createAgent({
    ...options,
    model,
    maxModelCalls: 4,
    maxTokens: 1024,
    timeoutMs: 30_000,
  })
}
```

Call `agent.ready()` for the local inventory of registered tools. It does not call the provider or exercise a tool. Call `agent.run(input, principal, signal)` with the authenticated principal and caller’s abort signal. The SDK dispatches registered tools and adds receipts after actual successful calls. `requiredTools` checks those receipts.

- `maxModelCalls` caps step calls per run. `maxTokens` is passed to each step for the adapter to enforce as a per-call output limit. The adapter also owns provider context and request limits. Forward the supplied `AbortSignal` to provider I/O so caller cancellation and the run deadline can stop it. Set timeouts for external `checkAccess` and tool I/O and honor cancellation. Capture the caller’s signal in `checkAccess` and use `ctx.signal` in tools. The runtime waits for a started tool to settle, and a timeout cannot roll back committed operations.
- Report actual token usage per step. After strict validation, the SDK treats a step with zero input or output tokens as unknown. If any step has missing, `null` or unknown usage, the run reports `null`. Otherwise the SDK totals the valid counts.
- Tool results are limited to 64,000 UTF-8 bytes each. Oversized results fail with `INVALID_OUTPUT` before entering the result history, and the runtime does not retry the tool. The SDK counts model calls and applies configured access checks, approval scopes and budgeting policies at their existing entry points. Use the composed approval flow for protected writes and keep business authorization in the host tools.
- DSH plugins and `conversations.nativeQuestions` are unavailable in host mode. Use `conversations.prepare` to pause for a stored form, or `await ctx.ask(form)` in a supported interactive foreground tool. The latter waits within the live run’s deadline. The [conversation client contract](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/client-compatibility.md#conversations-and-cards) covers answers and authorized cards.

## 中文说明

本文适用于支持 Host 打包的 `main` 源码本地构建，线上发行情况需单独核对。正常执行 `createAgent().run()` 时，`protocol: 'host'` 选择进程内运行器并跳过 `runOnce`，不启动 DSH 子进程或回环服务。宿主模型适配器仍可访问它配置的模型供应商。

### 构建与安装

**普通 SDK 归档。** 主包的五个直接 DSH 依赖列在 `optionalDependencies` 中，默认安装仍会安装可获取的 DSH 依赖。若已有从源码构建的普通归档，在应用目录执行下面的命令，可跳过所有可选依赖，包括其他可选项。`package-lock.json` 中仍可能保留 DSH 条目。

```sh
npm install --omit=optional /path/to/regular-sdk.tgz
```

**精简 Host 归档。** 在 SDK 源码目录使用 Node.js 22+（Host 运行时不需要 DSH 子进程），将输出路径设为已有目录的绝对路径。DSH 支持的组件仍需要 Node.js `^24.22.3 || >=26.13.1`。

```sh
npm ci --ignore-scripts
npm run pack:host -- --pack-destination /path/to/existing-output-dir
```

另建一个空的应用目录，使用实际 Host 归档路径安装。

```sh
npm install --ignore-scripts /path/to/actual-host.tgz
```

精简归档沿用 SDK 的包名、版本和公开 Host 导入路径，包括 `@yuhangwu97/dsh-app-sdk/runtime`。其包清单包含 `"private": true`，无 DSH 依赖条目，安装时无需 `--omit=optional`。精简归档不提供 `/native` 导出和 DSH CLI。两种归档的包名相同，同一个应用只安装其中一种。

跨语言真实制品入库见[制品入库手册](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/artifact-archive.md)。

### 接入已有模型适配器

按[上方 TypeScript 接线示例](#connect-an-existing-model-adapter)，从同一 `main` 构建的公共子路径 `@yuhangwu97/dsh-app-sdk/runtime` 导入 `createAgent` 和类型，传入可信宿主已有的 `step` 回调。每步收到运行输入、可用工具和本轮已完成的工具结果，返回 `{ text }` 或一个 `{ tool, args }`，可附实际用量。`tools[].parameters` 是 SDK 的参数描述映射，需按供应方要求转换，供应方要求完整 JSON Schema 时须补齐相应结构。模型凭据和适配器留在服务端。`agent.ready()` 读取本地工具清单，无需调用模型或执行工具。用已认证的主体和取消信号调用 `agent.run(input, principal, signal)`。SDK 执行已注册工具，成功执行后才记录回执，`requiredTools` 检查实际回执。

- `maxModelCalls` 限制单轮步数，`maxTokens` 由适配器落实为每步输出上限。供应商的上下文和请求限制也由适配器处理。将收到的 `AbortSignal` 传给供应商请求，使调用方取消或运行超时能中止请求。外部 `checkAccess` 和工具 I/O 须自行设置超时并处理取消。`checkAccess` 捕获调用方的 signal，工具使用 `ctx.signal`。运行时会等已启动的工具返回或抛错，超时不会回滚已写入的业务操作。
- 按步返回真实 token 用量。严格校验通过后，任一步输入或输出 token 为零、用量缺失或为 `null`，整轮用量记为 `null`。各步用量均有效时正常累计。
- 单次工具结果最多 64,000 UTF-8 字节。超限返回 `INVALID_OUTPUT`，结果不会写入历史，工具不会重试。SDK 继续统计模型调用，并在原入口应用已配置的权限检查、审批范围和预算策略。受保护的写操作通过组合应用的审批流程，工具仍负责校验业务权限。
- 宿主模式不支持 DSH 插件和 `conversations.nativeQuestions`。动态表单可通过 `conversations.prepare` 保存待答表单并暂停，或在支持交互的前台工具内用 `await ctx.ask(form)` 在运行时限内等候回答。答案与授权卡片见[客户端兼容性](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/client-compatibility.md#中文说明)。
