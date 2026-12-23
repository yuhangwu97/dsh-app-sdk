# 组合应用持续压测

[压测工具](../examples/app-load.mjs)直接使用 `createClient({ mode: 'app' })` 调用 [POST /v1/app](composed.openapi.json)。默认启动本机回环网关，显式授权后也可以测量指定的 HTTPS 部署。原有 [生产可靠性检查](production-reliability.md)继续用于双租户检索与跨主机恢复。

## 先在本机测量

在源码仓库根目录使用 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+）。已有依赖和最新构建时，直接运行第三条命令。

```sh
npm ci --ignore-scripts
npm run build:core
node examples/app-load.mjs --seconds 300 --rps 4 --concurrency 3
```

这次计划安排 1200 个请求时隙。客户端和服务端在同一 Node 进程中通过随机回环端口通信，经过会话校验、组合式应用和 DSH 运行时。脚本模型固定回复七天。默认模式无需密钥，也不会因设置了远程环境变量而切换目标。

| 参数 | 默认值 | 范围或含义 |
| --- | --- | --- |
| `--seconds` | 30 | 1 至 3600 秒。到期停止发起请求，在途请求继续到完成或超时 |
| `--rps` | 4 | 每秒 1 至 128 个时隙。远端另有一秒滑动窗口上限 |
| `--concurrency` | 3 | 最多 1 至 64 个在途请求。本机服务端并发上限与此相同 |
| `--timeout-ms` | 10000 | 每个请求 100 至 90000 毫秒，包括接收全部 SSE 事件 |
| `--transport` | `mixed` | `json`、`sse` 或从 JSON 开始交替使用两者 |

## 连接本机模型

准备专用的、无需密钥且兼容 Chat Completions 流式协议的本机模型服务。显式开启 `--local-model`，并设置模型服务实际使用的端口和模型名。该模式只接受 `http://127.0.0.1:端口/v1`，不允许设置非空 `DSH_APP_API_KEY`，不转发模型凭据，和远端模式互斥。

```sh
DSH_APP_BASE_URL=http://127.0.0.1:18593/v1 DSH_APP_MODEL=default_model \
  node examples/app-load.mjs --local-model --seconds 12 --rps 1 --concurrency 2
```

本机模型模式默认使用上述参数。只允许每秒 1 至 2 个时隙、并发 1 至 2、总共最多 30 个时隙。单次应用请求最多调用一次模型，设置 `max_tokens=64`。请求经过同一应用网关，报告统计成功完成的响应，答案正确性需另行验证。

## 在授权环境运行

1. 选择有压测授权和时间窗口的专用 HTTPS 部署。建议先在与生产配置一致的隔离环境测量。使用只读、无记忆、无写入工具的组合应用和合成账号。输入固定为一条退货期限问题。确认模型、工具和日志都允许处理该请求。
2. 由可信部署配置提供 `DSH_LOAD_URL` 和 `DSH_LOAD_SESSION`。前者为含域名的 HTTPS 服务基址，可包含反代前缀，省略 `/v1/app`。后者为短期原始会话令牌，省略 Bearer。不要写入仓库、命令行或报告。限制网络出口。客户端禁止重定向。
3. 在网关和供应商侧设置配额、并发和费用硬上限。确认压测、可能计费的模型调用和请求总预算后，先做小流量采样。下面的命令最多发起 10 次应用请求。每次请求可能产生多次模型调用。

```sh
node examples/app-load.mjs --remote --allow-load --allow-paid --max-requests 10 \
  --seconds 10 --rps 1 --concurrency 2 --timeout-ms 30000
```

远端必须同时指定这三个开关及最大请求数。若 `seconds × rps` 超过预算，直接拒绝启动。完成首轮后，先核对用量、授权和监控，再决定是否逐级加压。随时可用 Ctrl+C 中止。遇到待审批、访问拒绝、配额耗尽、HTTP 401/403/429 或连续五次失败时，停止调度并取消在途请求。不重试、不自动审批。取消无法撤回下游已接受的请求。

## 怎样解读结果

输出为 JSON，包含运行时间、负载参数和聚合指标。不会输出域名、会话、问题、回答、调用参数或原始错误。默认包括冷启动。对比两轮时请固定模型配置、网关限额、传输方式和机器资源。

| 字段 | 读法 |
| --- | --- |
| `planned`、`started`、`completed`、`failures` | 计划时隙、实际发起、收到有效完成结果、请求失败。检查 `errors` 中各错误码的次数 |
| `skippedBusy`、`skippedLate`、`unscheduled` | 客户端并发已满、调度迟到、提前停止后剩余时隙。跳过后不补发。即使请求零失败，也应核对计划覆盖率 |
| `peakConcurrency`、`completedPerSecond` | 实际在途峰值及平均成功吞吐。吞吐按成功数除以含收尾的总秒数计算 |
| `latencyMs.all/json/sse` | 成功请求的端到端耗时。按升序向上取整计算 P50、P95 和 P99，同时列出最大值和样本数。无样本时为 `null` |
| `latencyMs.firstText` | 成功 SSE 请求从开始到首个 `text.delta` 的时间。受保护应用可能在最终校验后才发文本，不能直接当作模型首 Token 延迟 |

只有拿到 `completed` 才计成功，SSE 需要收到有效终帧并正常结束。退出码 0 表示时隙全部发起且全部成功，1 表示中止、请求失败或无完成样本，2 表示参数、启动或运行异常，3 表示已发起的请求均成功但有时隙被跳过。应结合服务端 CPU、内存、队列、限流、供应商用量和业务 SLO 判断容量。

本机数据来自合成账号、单台机器和不含业务工具与数据库的应用。正式验收应另行记录经授权的目标版本与资源、业务负载、时间窗口、可接受的尾延迟和错误率。

相对 `8f175c7`，按代码路径静态核算，`app.run` 单模型调用一次的纯知识问答成功路径，知识来源读取从 6 次减至 4 次，包括 1 次初检和 3 次全证据复核。该路径无流式输出、会话记忆、工具、插件、历史复核、审批、结构化输出、自定义验答、审计、配额、额外授权策略或异步副作用。Dify / RAGFlow 配置 `reloadPassages` 后，3 次重检索可改为按片段 ID 批量回读。额外边界上的检查仍会执行，P95 和线上性能需另行实测。

Compared with `8f175c7`, a static count of knowledge-source reads on a successful `app.run` Q&A path with one model call drops from six to four, with one initial search and three checks of all passages supplied to the model. This path has no streaming, conversation memory, tools, plugins, history revalidation, approvals, structured output, custom answer validation, audit, quota, extra authorization policy, or asynchronous side effects. With `reloadPassages`, Dify and RAGFlow can replace the three repeat searches with batched reads by passage ID. Checks at additional boundaries still apply. P95 and production performance require separate measurement.

## 本机采样记录

无插件的 `createAgent` 实例可直接调用 `run()`，在首个真实模型请求转发前核验完整工具清单，省去一次独立的 Harness 启动。若已发起 `ready()`，直调会等待该探测。`/v1/app` 原本就在无插件请求中使用首请求校验，下表保留原端到端采样口径。

A plugin-free `createAgent` instance can run directly and check the full tool inventory before forwarding its first real model request, saving a separate Harness startup. A direct run still waits for an already-started `ready()` probe. Plugin-free `/v1/app` requests already use this first-request check. The historical figures below keep their original end-to-end measurement scope.

[脱敏 JSON 报告](app-load-results.json)保留三次独立运行的时间、参数、错误和延迟分布。采样环境为 macOS arm64、14 个逻辑 CPU、Node.js 24.22.3。前两轮为脚本模型，并发上限 3。第三轮为本机 MLX Qwen3-1.7B-4bit，并发上限 2。三轮均混合传输，单请求超时 10 秒。

| 模型 | 秒 | 目标 RPS | 计划 | 发起 | 完成 | 失败 | 跳过 | 峰值并发 | 完成/秒 | P50 ms | P95 ms | P99 ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 脚本 | 300 | 4 | 1200 | 1200 | 1200 | 0 | 0 | 3 | 4 | 366.51 | 394.8 | 455.09 |
| 脚本 | 15 | 12 | 180 | 105 | 105 | 0 | 75 | 3 | 6.87 | 362.42 | 412.38 | 839.27 |
| MLX | 12 | 1 | 12 | 12 | 12 | 0 | 0 | 1 | 1 | 557.06 | 642.03 | 642.03 |

第一轮用于观察持续负载。第二轮保持并发上限，使用 `--seconds 15 --rps 12` 短时加压。跳过的时隙没有进入网关，不能把计划 RPS 当作实际吞吐。
第三轮交替发起 6 次 JSON 和 6 次 SSE，SSE 首段文本 P95 为 515.96 毫秒。12 次样本的 P95 和 P99 均为最大值。该轮只反映单机小样本现象，未达到并发上限。
