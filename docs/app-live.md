# 用真实模型跑一轮组合应用

[完整示例](../examples/app-live.mjs) 将一个合成订单问题交给 [app.generate](composed-app.md#appgenerate)。模型需要调用只读工具、读取退货政策并按指定结构回答。示例不加载插件、个人配置、业务数据库或脚本模型。

## 选择模型

在 `main` 源码根目录使用 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+）。首次运行先执行 `npm ci --ignore-scripts` 和 `npm run build:core`。通过可信的服务端环境注入密钥，避免把密钥写到命令历史、仓库或报告。

**一次只选一条命令。** 两条命令都可能产生费用。只有显式传入 `--allow-paid` 和一个模型来源才执行。单次运行调用一次组合应用，最多向模型转发 2 个请求，每个请求设 `max_tokens=512`，应用运行超时 90 秒。输入、推理和失败请求可能计费，金额上限由模型账户控制。示例不会因验证失败而重新提交问题。

### DeepSeek

服务端设置 `DEEPSEEK_API_KEY` 后运行以下命令。该路径固定使用 `deepseek-v4-flash`，忽略兼容端点配置。

```sh
node examples/app-live.mjs --official --allow-paid
```

### 兼容 Chat Completions 的服务

选用支持流式响应和工具调用的可信服务。设置 `DSH_APP_BASE_URL`、`DSH_APP_MODEL`，远程服务还需要 `DSH_APP_API_KEY` 和 HTTPS。地址应包含所需版本路径，SDK 会追加 `/chat/completions`，禁止在 URL 中放入凭据。回环服务可用 HTTP 和空密钥。如果切换服务，先清除旧的 `DSH_APP_API_KEY`，只设置属于新端点的密钥。该路径不读取 `DEEPSEEK_API_KEY`。

```sh
node examples/app-live.mjs --compatible --allow-paid
```

## 阅读结果

标准输出为一行 JSON。核对退出码为 0 且 `passed` 为 `true`。每次运行都会重新生成运单号和退货期限，模型须从工具与知识源分别取得。最终回答通过 Zod 结构解析后，`evidence` 展示四项结果。

| 字段 | 含义 |
| --- | --- |
| `tracking` | 运单号与本轮只读工具返回值一致 |
| `returnDays` | 退货天数与本轮政策一致 |
| `receipt` | 仅收到一次获权的 `lookup_order` 工具回执 |
| `citation` | 引用指向 `returns#p1` 的第 7 版 |

`started` 表示开始调用应用，不足以证明上游已经响应。`durationMs` 为示例调用耗时。`modelCalls` 和 `usage` 来自本次组合结果，缺失时为 `null`，不能按零费用处理。报告省略地址、用户问题、模型别名、原始回复、工具参数和密钥。比较多次结果时，另行记录获准公开的实际模型版本和 SDK 提交号。

- `NOT_CONFIGURED` 表示缺少配置。`INVALID_INPUT` 时先检查两个开关及端点格式。
- `MODEL_UNAVAILABLE` 时在服务端查连通性、权限和额度。`MODEL_LIMIT` 表示本轮已达请求上限。
- `MISSING_RECEIPT`、`INVALID_OUTPUT` 或 `INSUFFICIENT_EVIDENCE` 时检查模型的工具选择、JSON 结构及引用能力。`CONTENT_MISMATCH` 说明已得到结构化结果，但至少一项内容与本轮数据不符。

一次通过只覆盖所选服务和当前问题。兼容服务由宿主选择，报告本身不能证明服务端实际加载了哪个模型。更多场景见[真实模型联调](live-evaluation.md#真实模型联调)。批量比较请使用[隔离的评测应用](app-production.md#evaluateapp)，不要向计费端点直接回放压测流量。

## 本机实测与局限

2026-12-18 使用本机 MLX LM 0.32.2、Qwen3-1.7B-4bit 和 Node.js 24.22.3 跑合成订单，详见[脱敏原始记录](app-live-results.json)。初版问题仅描述返回字段，首轮被引用校验拒绝，错误为 `INSUFFICIENT_EVIDENCE`。示例改为给出 JSON 形状，保留校验，随后三次独立调用的四项检查全部通过。每轮调用模型两次，耗时分别为 1094、1084、1037 毫秒。

另用 [PostgreSQL 自动任务](app-worker.md) 交付模型文本时，模型将 7 减 3 答成 1，任务仍正常完成。后续将剩余天数改由宿主按已核实的期限和签收天数计算，得出 4 天，模型仅负责措辞。业务金额、日期、资格和权限应由宿主核定。完成状态只说明执行与交付完成。上述小样本不能代表业务准确率，也未调用 DeepSeek 官方端点。
