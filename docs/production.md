# Production checks · 六项生产验收

[管理控制台](console.md) · [自定义验收](verification.md) · [CLI 和模型测试](../test/production.test.mjs)

Use Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+) with [`@yuhangwu97/dsh-app-sdk@0.12.0`](distribution.md). From `0.12.0`, `verify --production` loads the separate [`@yuhangwu97/dsh-app-studio`](studio-package.md) package (install `npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-studio-0.12.0.tgz`); the CLI prints a `NOT_CONFIGURED` install hint when it is missing. Run the strict gate without credentials first. The strict gate exits with code 1 until all eight local checks and six target checks pass. Only include sections approved for this run. A paid model and a load test each require an explicit switch. Never put the configuration in a browser, a repository or CI logs.

## 先看缺口

[从 npm 安装 `@yuhangwu97/dsh-app-sdk@0.12.0`](distribution.md#中文说明)后，在业务项目目录中运行 `npx --no-install dsh-app verify --production --json --output checks-01`（0.12.0 起该命令还需要安装 [`@yuhangwu97/dsh-app-studio`](studio-package.md)）。下文其他命令中的 `node dist/cli.js` 也可换成 `npx --no-install dsh-app`。

若选择从 `main`（或 `v0.12.0` 标签）源码运行，在仓库根目录执行以下命令。

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js verify --production --json --output checks-01
```

无配置时只跑本地合成场景，六项目标检查均为 `pending`，命令退出码为 1。需要单独判断本地回归时使用 `verify --enterprise`。两种模式都能生成独立 HTML 和 JSON。每轮指定新目录，已有路径会在发起请求前拒绝。可将 report.json 导入控制台或在官网验收中心本地查看。

| 私有配置字段 | 通过需要的证据 | 还需人工核对 |
| --- | --- | --- |
| [directory](production-access.md) | 同一未过期会话先命中指定文档，停用后被拒，目录复查仍停用 | 测试员工真实登录、停用及后续恢复 |
| [externalKnowledge](production-access.md) | Dify 与 RAGFlow 的授权命中、隔离拒绝和对照复读 | 受限密钥的实际权限和文档版本 |
| liveModel | DeepSeek 三次独立调用，报销结论、金额、引用和用量均符合预期 | 大样本业务评测、模型版本和真实价格 |
| [billing](production-billing.md) | 本地与供应商独立导出逐笔用量、金额和总额匹配 | 原始账单与请求 ID 映射的完整性 |
| [restore](production-reliability.md) | 异机恢复证据、审批与批次摘要、读回与隔离、RTO/RPO | 资产清单、备份来源及实际恢复过程 |
| [sustainedLoad](production-reliability.md) | 授权窗口内达到持续时间、速率、并发和 P95 阈值，无错误 | 主机资源、重启、长稳及真实业务负载 |

## 配置与执行

按表中链接将需要的顶层对象合并为一份私有 JSON。未知字段和不合法的配置会在请求前被拒绝。只从受信运维清单选择目标，限制 DNS、证书信任及网络出口。统一入口要求 HTTPS 域名。不要接受用户上传的目标地址。文件放在仓库外，最多 16 MiB。在 Unix 上必须由当前用户持有，权限为 0600，不能使用文件软链接。在 Windows 上自行限制文件 ACL。

```sh
# 仅配置已授权的目录、知识库、对账或恢复检查
node dist/cli.js verify --production --config "$HOME/.config/dsh/checks.json" --output checks-02

# 仅在批准费用和压测速率、并发、时长后运行包含这两项的配置
node dist/cli.js verify --production --config "$HOME/.config/dsh/full.json" --allow-paid --allow-load --output checks-03
```

按表内顺序串行执行。单项失败后仍会继续其他已授权检查。按 Ctrl+C 取消在途请求，无法撤回已产生的费用。缺项为待验，执行中出错或超时为失败。只有 14 项全部通过时严格模式的 `ok` 和 `complete` 才同时为 true。报告中的 `evidence` 只含固定数字字段。报告校验无法证明数据来源，请在独立受控位置保留原始回执和运行配置版本。

## DeepSeek 模型样例

```json
{
  "liveModel": {
    "apiKey": "REPLACE_WITH_PRIVATE_KEY",
    "model": "deepseek-example",
    "rates": {"inputPerMillion": 2, "cachedInputPerMillion": 1, "outputPerMillion": 3},
    "maxMicrounits": 20000,
    "timeoutMs": 45000
  }
}
```

模型名与数字均为占位示例。按账号可用模型和实际费率替换。发送到固定的 [DeepSeek Chat Completion 接口](https://api-docs.deepseek.com/api/create-chat-completion/)，不重试，不跟随重定向。模型需支持 JSON 输出、关闭推理和用量统计。每次随机生成合成凭证，分别考查期限内报销、逾期、缺少制度时拒答。每次输出最多 256 tokens。结论错误即使引用正确也无法通过。

费率是同一币种每百万 tokens 的价格，金额上限以该币种的百万分之一计。调用前按每次 2,048 输入、256 输出和较高的输入费率预估三次费用。超预算不发起调用。请求后按返回用量复算。预估上限不能约束供应商扣款，应在供应商侧另设硬限额。配置缓存差异费率时必须有相应的缓存用量。

## SDK

```js
import { productionSchema, verifyProduction } from '@yuhangwu97/dsh-app-studio'

if (!productionSchema.safeParse(config).success) throw Error('Invalid configuration')
const report = await verifyProduction(config, { signal, allowPaid: false, allowLoad: false })
if (!report.complete) process.exitCode = 1
```

可分别调用 `checkDirectory`、`checkExternalKnowledge`、`checkLiveModel`、`checkBilling`、`checkRestore`、`checkSustainedLoad`。单独调用压测函数将直接发送负载，只有授权的运维进程可以使用。独立模型调用须显式传入第三个参数 true。自定义业务阈值可用 [verifyEnterprise](verification.md) 的宿主回调实现。CLI 的 `--max-p95-ms` 只约束本地隔离项，目标限值由 `sustainedLoad.maxP95Ms` 单独配置。
