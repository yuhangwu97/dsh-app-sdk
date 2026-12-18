# 可观测性中心

从企业工作台的「可观测性中心」按应用和时间定位失败、慢请求、任务积压和用量变化。管理员和审计员都可查看运行指标。队列、定时任务与 Webhook 健康情况仅对管理员开放。

## 从一次失败定位到节点

1. 发布[申请金额分流](flow-controls.zh-CN.md)，应用 ID 为 `intake`。在员工页用不同请求号分别输入 `{"amount":1800}`、`{"amount":"待确认"}`。
2. 打开「可观测性中心」，选择该应用和最近 1 小时。若只有这两次运行，完成 2 次，失败 1 次，成功率为 50%。默认错误率阈值为 10%，此时应出现提示。
3. 点击异常请求号，进入[运行调试](runs.zh-CN.md)核对版本和失败节点。若来自[任务队列](queue.zh-CN.md)，先查任务状态及原业务流水，再决定是否重试。
4. 这个模板不调用模型。需要核对成本时，另选调用过模型的应用，进入[模型与成本](model-center.zh-CN.md)按回执核算。

![按应用查看成功率、延迟与模型费用](assets/studio-operations.png)

## studioMetrics

在受信后端复用 `createEnterpriseConsole` 返回的实例和**本次认证**的管理员身份。只传服务端刚读取的同租户快照。第三个参数可省略，按需传入队列与定时器视图。审计员仅使用前两个参数。

```js
import { studioMetrics } from '@yuhangwu97/dsh-app-sdk'

const snapshot = await instance.view(admin)
const report = studioMetrics(snapshot, {
  app: 'intake', window: '24h', errorRate: 10, slowMs: 5000,
}, {
  queue: await queue.view(admin),
  schedules: await scheduler.view(admin),
})
console.log(report.summary, report.alerts, report.issues[0]?.requestId)
```

管理端也可请求 `POST /api/observability`。使用控制台 Bearer 会话、`Content-Type: application/json` 和匹配的 `X-Console-Tenant`。JSON 正文只传第二个参数。省略 `app` 汇总本企业全部应用。可传 `version` 校验控制台版本，409 时刷新页面后重新查询。

| 参数 | 取值 | 含义 |
| --- | --- | --- |
| `window` | `1h`、`24h`（默认）、`7d` | 从当前时间向前滚动。前两种分为 12 段，7 天分为 7 段 |
| `errorRate` | 0–100，默认 10 | 有失败且失败百分比达到阈值时提示 |
| `slowMs` | 1–3600000 的整数，默认 5000 | P95 达到此值时提示，单个慢请求列在异常明细 |

## 指标口径与限制

- `summary.total` 统计成功和失败次数，暂停单列在 `paused`。成功率单位为百分比。P50 和 P95 取耗时升序后向上取整的对应位次，单位毫秒。没有完成样本时返回 `null`。
- `trend` 分时段，`apps` 分应用。用 `issues` 里的请求号、版本、节点和错误码定位失败、结果未知或慢请求。
- `costs` 按模型回执时间独立汇总。已知 Token 与人民币预估金额只累加已记录部分。检查 `unknownUsage` 与 `unpriced` 的缺失数，不能据此认定费用为零。
- `health` 展示当前状态，按应用过滤，不受时间窗口限制。分别统计等待和重试、逾期超过一分钟、死信和待核查、通知异常、定时任务异常。未接入或没有权限时为 `null`。运行中任务以租约到期时间判断逾期。
- `alerts` 是本次查询的提示，不会向外发送通知。最多取最近 100 个运行记录和 500 条模型回执，先截取再筛选。`capped` 为真时可能缺少更早的记录。长期趋势或外部告警可另接[网关指标与追踪](observability.md#中文说明)。
