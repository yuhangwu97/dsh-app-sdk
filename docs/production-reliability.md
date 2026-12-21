# Recovery and sustained load · 跨主机恢复与持续压测

[本机演练](../scripts/exercise-load.mjs) · [协议与边界测试](../test/production-reliability.test.mjs)

These opt-in checks require trusted HTTPS gateways and synthetic tenant data. Recovery validates a completed drill using independently collected evidence and live reads. The load check sends paced searches to one approved target. Local rehearsal results do not establish production capacity or independent hosts.

## 先准备两个隔离的测试租户

仅在授权窗口测试。将下面的配置片段合并到仓库外仅本人可读的 JSON 文件，替换所有示例值。由运维从可信清单选择允许访问的 HTTPS 域名并限制网络出口，禁止浏览器提交目标地址。域名须包含分隔点，地址不能包含账户、查询参数或片段。检查器不跟随重定向。令牌按用途分别签发，生命周期覆盖整个演练。

为两个租户各准备一个专用只读账号和一条无敏感信息的文档。文档 ID 相同，正文和唯一检索词分别不同。每个账号使用自己的 Bearer 令牌请求 `POST /v1/search`，请求体为 `{"query":"唯一检索词","limit":5}`。查询本租户须且仅须返回一条完全匹配配置的 `{id,revision,text}`，查询另一租户必须返回空数组。两种请求均须返回 HTTP 200。认证失败、额外字段、意外内容或超时都会失败。检查器不会写入或删除文档。

## 持续负载

```json
{
  "sustainedLoad": {
    "baseURL": "https://gateway.example.org",
    "readers": [
      {"token":"REPLACE_A","query":"marker-alpha","id":"marker","revision":"1","text":"marker-alpha"},
      {"token":"REPLACE_B","query":"marker-beta","id":"marker","revision":"1","text":"marker-beta"}
    ],
    "durationSeconds": 300,
    "concurrency": 4,
    "requestsPerSecond": 10,
    "requestTimeoutMs": 2000,
    "maxP95Ms": 500
  }
}
```

- `durationSeconds` 为 300 至 86400 秒。按批次并发，滑动一秒内最多发起 `requestsPerSecond` 次请求（2 至 256），每批最多 `concurrency` 次（2 至 128，不能大于每秒速率）。批次之间等待上一批完成。
- `requestTimeoutMs` 为 100 至 30000 毫秒。成功请求的第 95 百分位延迟须不超过 `maxP95Ms`，该阈值为正整数且不超过单次超时。按毫秒向上取整，包含读完响应及内容核验。错误会终止压测，不重试。
- 验收须跑满指定时长、达到设定的在途并发峰值，两种查询各至少完成两次，成功总数至少为时长乘每秒速率的 95%。调度间隔超过 3 秒、中断或取消都会失败。请另行规划长稳测试所需的持续时间和业务负载。
- 指标包含 `elapsedMs`、`requests`、`verifiedReads`、`foreignReadsDenied`、`errors`、`p95Ms`、`peak`、`maxGapMs` 和 `interrupted`。结果只覆盖当前检索链路、数据量和授权范围。

本机可运行 `npm run build`，再运行 `node scripts/exercise-load.mjs 300`。脚本在 127.0.0.1 随机端口启动 SDK HTTP 网关，使用两个内存租户和合成数据，结束后关闭服务。支持 2 至 86400 秒，输出标为 `scope: "loopback"`，不能用作生产验收。

## 跨主机恢复

由企业运维先完成备份和异机恢复。检查器只读取证据和检索结果，不发起停机、备份、回滚或故障注入。源端和恢复端使用不同域名、主机 ID 和集群 ID。两侧从独立资产清单核实真实身份，不能把同一主机的两个别名当作独立部署。每侧配置自己的证据令牌和两枚读令牌，六枚令牌必须互异。除令牌外，读账号的验收样本及顺序保持一致。

```json
{
  "restore": {
    "drillId": "drill-042",
    "source": {
      "baseURL": "https://source.example.org",
      "hostId": "node-a",
      "clusterId": "east",
      "evidenceToken": "REPLACE_SOURCE_OBSERVER",
      "readers": [
        {"token":"REPLACE_SOURCE_A","query":"marker-alpha","id":"marker","revision":"1","text":"marker-alpha"},
        {"token":"REPLACE_SOURCE_B","query":"marker-beta","id":"marker","revision":"1","text":"marker-beta"}
      ]
    },
    "target": {
      "baseURL": "https://recovery.example.org",
      "hostId": "node-b",
      "clusterId": "west",
      "evidenceToken": "REPLACE_TARGET_OBSERVER",
      "readers": [
        {"token":"REPLACE_TARGET_A","query":"marker-alpha","id":"marker","revision":"1","text":"marker-alpha"},
        {"token":"REPLACE_TARGET_B","query":"marker-beta","id":"marker","revision":"1","text":"marker-beta"}
      ]
    },
    "maxRtoMs": 600000,
    "maxRpoMs": 60000,
    "requestTimeoutMs": 5000
  }
}
```

两侧宿主须实现受保护的只读接口 `GET /v1/recovery-evidence/{drillId}`，用各自的 `evidenceToken` 鉴权。SDK 网关默认不提供该端点。绑定本次唯一演练编号，仅授权观察员读取对应记录。下面是恢复端的 HTTP 200 JSON 结构示例，时间和摘要须替换为本次演练实测值。源端去掉 `restoredAtMs` 并使用自己的 `hostId` 和 `clusterId`。响应上限为 64 KiB，不接受额外字段。

```json
{
  "drillId": "drill-042",
  "hostId": "node-b",
  "clusterId": "west",
  "backupSha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "approvalsSha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "batchesSha256": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
  "pendingReviews": 2,
  "partialBatches": 1,
  "duplicateWrites": 0,
  "recoveryPointMs": 1800000000000,
  "incidentMs": 1800000030000,
  "restoredAtMs": 1800000330000
}
```

1. 两侧独立计算实际备份文件的 SHA-256。源端按恢复点的数据库快照计算审批、批次摘要。恢复端重新读取恢复后的业务表独立计算，禁止复制源端结果。两侧使用相同字段、稳定顺序和编码，包含租户、行标识、业务状态、幂等键与执行回执。摘要为 64 位小写十六进制，三项须分别一致。
2. 准备未决审批和部分失败批次，各至少一条。两侧按业务表实测数量并比对。检查回执与实际写入流水，重复写入必须为零。
3. 时间戳为 Unix 毫秒。两端的恢复点和事发时间须相同。恢复完成时间不得晚于当前时间，且距验收至多 24 小时。RPO 等于事发时间减恢复点，RTO 等于服务恢复时间减事发时间，均须非负且不超过对应上限。
4. 核对证据后，检查器再从两端各执行四次检索。通过时 `instances=2`、`verifiedReads=4`、`foreignReadsDenied=4`，另有 `rtoMs` 和 `rpoMs`。宿主对证据采集、时钟同步和硬件身份负责。请留存资产清单、恢复记录和业务对账记录供复核。模拟响应或本机备份回读无法证明真实跨主机恢复。

## SDK 调用

```js
import { checkRestore, checkSustainedLoad } from '@yuhangwu97/dsh-app-sdk/tooling'

// config comes from the trusted operator's private file.
const restore = await checkRestore(config.restore, AbortSignal.timeout(60000))
const load = config.sustainedLoad
const deadline = load.durationSeconds * 1000 + load.requestTimeoutMs + 10000
const result = await checkSustainedLoad(load, AbortSignal.timeout(deadline))
if (!restore.passed || !result.passed) process.exitCode = 1
```

使用 `restoreSchema.safeParse` 和 `sustainedLoadSchema.safeParse` 离线预检，仅记录 `success`。配置不合法时调用检查器会抛出 `INVALID_INPUT`。运行结果只返回 `passed` 和数值指标。保护配置文件和原始证据，勿将凭据、原始异常或业务响应写入日志和版本库。
