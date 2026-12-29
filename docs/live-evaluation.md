# Live model evaluation

[中文说明](#真实模型联调) · [Evaluation code](../examples/live.mjs) · [Adapter tests](../test/model.test.mjs)

`npm test` uses local fixtures and does not call a hosted model. `npm run test:live` requires explicit model configuration. It sends synthetic questions, document fragments and tool results to that model. Hosted providers may charge for these requests. The optional `--plugins` flag executes installed third-party code.

**Historical runs.** The recorded runs below (2026-12-12 and 2026-12-14) were measured against DSH `0.2.2-rc.5`; the SDK now pins the optional DSH packages at `0.3.0-rc.4`. They are kept as historical evidence and were not re-run by the DSH 0.3 upgrade.

## Official model catalog preflight

After building the source and configuring `DEEPSEEK_API_KEY`, run `node examples/live.mjs --official --preflight --json`. It sends one GET to the official model catalog. Use `DSH_APP_MODEL` to select the model to check. A successful check confirms catalog visibility. Inference access, tool calls and billing are verified separately by live evaluation.

中文预检命令同上。该命令只请求模型目录，不发送提示词或触发推理。

## Official evaluation report

From the current source checkout, install dependencies with `npm ci --ignore-scripts` and supply `DEEPSEEK_API_KEY` in the host environment. The official route ignores compatible endpoint overrides. To get a single JSON document on standard output, run these commands after reviewing the billing and data scope above.

```sh
npm run build
node examples/live.mjs --official --json
```

Check both the exit status and `passed`. Each entry in `checks` includes the scenario, duration, pass flag and a failure code when applicable. A missing key produces `NOT_CONFIGURED`, an empty list and exit status 1. The `search-revocation` case checks local operation grants for two tenants with the same user name. It does not invoke a model. The other required cases exercise two cited answers and tool selection. Add `--plugins` only after reviewing the plugin code. The report excludes credentials, prompts, answers and host URLs.

## Run against a local server

Use an OpenAI-compatible server that supports streaming Chat Completions and tool calls. The following example uses [MLX LM](https://github.com/ml-explore/mlx-lm/blob/main/mlx_lm/SERVER.md) on Apple silicon. Use your own trusted model directory and run the server in its own terminal.

```sh
mlx_lm.server --host 127.0.0.1 --port 8080 --model ./model \
  --chat-template-args '{"enable_thinking":false}' --temp 0 --max-tokens 512
```

From the SDK checkout after `npm ci --ignore-scripts`, run the following in a second terminal.

```sh
DSH_APP_BASE_URL=http://127.0.0.1:8080/v1 DSH_APP_MODEL=default_model npm run test:live -- --plugins
```

A remote compatible endpoint requires HTTPS and `DSH_APP_API_KEY`. Use a trusted host configuration. The SDK appends `/chat/completions` to the base path. The host will not follow redirects. To use the [DeepSeek Messages API](https://api-docs.deepseek.com/guides/anthropic_api/), leave `DSH_APP_BASE_URL` unset, provide `DEEPSEEK_API_KEY` in the server environment and run `npm run test:live`. The default model for that route is `deepseek-v4-flash`. Use `DSH_APP_MODEL` to select another supported model. The SDK does not load a personal DSH profile.

Use the same adapter in an application with `createAgent`. Model names, API keys and endpoints belong in server configuration.

```js
import { createAgent } from '@yuhangwu97/dsh-app-sdk'

const agent = createAgent({
  model: { protocol: 'openai', baseURL: 'http://127.0.0.1:8080/v1', name: 'default_model' },
  maxModelCalls: 3, maxTokens: 512, timeoutMs: 90_000
})
const result = await agent.run('Reply with OK', { tenant: 'demo', user: 'lin' })
console.log(result.text, result.modelCalls)
```

The OpenAI-compatible route uses the [DSH pi-ai adapter](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/llm/llm-pi-ai/README.md). The host pins the upstream URL and model, supplies the provider key and streams responses to the runtime over loopback. The child receives short-lived tokens. `maxModelCalls` limits forwarded model requests per Agent run and defaults to 8. `maxTokens` sets the output limit requested per call. Neither enforces a billing cap. `ready()` is a separate scripted capability check. Use a live evaluation to test provider authentication and model behavior.

## Recorded run on 2026-12-14

Six local runs used [Qwen3-1.7B-4bit](https://huggingface.co/mlx-community/Qwen3-1.7B-4bit/tree/3b1b1768f8f8cf8351c712464f906e86c2b8269e), MLX LM 0.32.2, MLX 0.32.5, Node.js 24.22.3 and DSH 0.2.2-rc.5. The server listened on loopback. Three runs used the default checks and three added `--plugins`. No official DeepSeek request was made.

| Check | Passed | What was measured |
| --- | --- | --- |
| Tenant-specific answers | 12/12 | Two tenants with the same user and document IDs, different room numbers and exact citations |
| Order lookup | 6/6 | Selection and execution of the authorized order tool with a random tracking number |
| Community calculator | 3/3 | Plugin execution and expected arithmetic result |
| Local revocation | 6/6 | Search revoked in one tenant while the other retained access, without calling a model |

The first three rows cover 21 synthetic model scenarios. These results describe this exact setup. Production behavior, task accuracy and DeepSeek service quality require independent evaluation.

## Recorded run on 2026-12-12

The local model was [Qwen3-1.7B-4bit](https://huggingface.co/mlx-community/Qwen3-1.7B-4bit/tree/3b1b1768f8f8cf8351c712464f906e86c2b8269e) with MLX LM 0.32.2, Node.js 26.13.1, DSH 0.2.2-rc.5 and macOS arm64. Three consecutive runs used fresh room and tracking numbers. Each row is one check per run.

| Scenario | Required evidence | Passed |
| --- | --- | --- |
| School A | Correct submission room, no other school or defense room, exact citation `delivery#p1@1` | 3/3 |
| School B | Same user, document and revision, different room, exact citation | 3/3 |
| Order A41 | Host receipt for `lookup_order` and the random tracking number, with a stock tool present | 3/3 |
| Community calculator | Successful tool event and the result of 157 × 263 | 3/3 |

A failed assertion, invalid output or runtime error sets a nonzero exit status. The script checks outputs and receipts without printing prompts, customer data or credentials. These are four small, repeatable integration cases. They give no estimate of general answer accuracy or production reliability. The official hosted DeepSeek endpoint was covered with an intercepted HTTP fixture only.

For a business pilot, use a separate reviewed dataset with expected document revisions, disallowed records, ambiguous questions and cases that should be escalated. Measure retrieval recall, correct citations, unsupported claims, tool and argument accuracy, latency and cost per task. Review errors and retries alongside aggregate numbers.

## 真实模型联调

在当前源码中安装依赖并执行 `npm run build`，在服务端配置 `DEEPSEEK_API_KEY` 后运行 `node examples/live.mjs --official --json`。该模式忽略兼容服务地址，返回脱敏 JSON，按场景记录耗时、是否通过和失败码。缺少密钥时返回 `NOT_CONFIGURED`、空检查列表和非零退出码。验收时同时检查退出码与 `passed`。其中 `search-revocation` 仅验证本地操作撤权和跨租户同名用户授权，不能作为官方推理成功的证据。两次带引用问答和一次工具选择需要真实模型。

`npm test` 不请求付费模型。上面的命令用本地 MLX LM 实际推理。换用兼容服务时，设置 `DSH_APP_BASE_URL`、`DSH_APP_MODEL`，非本机回环地址还需要 HTTPS 和 `DSH_APP_API_KEY`。要调用 DeepSeek 官方服务，清除兼容服务地址，在服务端注入 `DEEPSEEK_API_KEY`，执行 `npm run test:live`。按需追加 `-- --plugins` 测试第三方插件。模型会收到合成文档、问题和工具结果，在线调用可能产生费用。

2026-12-14 用本机 Qwen3-1.7B-4bit、MLX LM 0.32.2 和 Node.js 24.22.3 完成六轮，后三轮启用 `--plugins`。两租户带引用问答 12/12、订单工具 6/6、计算器调用 3/3。另有 6 次不调用模型的检索撤权检查全部通过。以上为合成数据上的兼容接口联调，未请求官方 DeepSeek 服务。

2026-12-12 的记录中，本机使用 Qwen3-1.7B-4bit 连跑三轮，两个租户的问答和段落引用、订单工具选择、计算器调用共 12 项检查通过。每轮重新生成教室与运单号，并设置答辩教室作为干扰信息。官方 DeepSeek 路径只验证了请求格式、凭据路由和错误处理。真实业务准确率、拒答率、延迟和成本仍需用目标客户的授权样本独立评估。
