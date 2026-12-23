# Enterprise verification · 企业验收

[六项生产验收 / Production checks](production.md) · [管理控制台 / Console](console.md) · [中文指南](#中文指南) · [Pilot guide](enterprise-guide.md) · [CLI checks](../test/enterprise.test.mjs) · [Sample report](validation/enterprise-demo.json)

Use Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+) with [`@yuhangwu97/dsh-app-sdk@0.12.0`](distribution.md). From `0.12.0`, `verify --enterprise` loads the separate [`@yuhangwu97/dsh-app-studio`](studio-package.md) package (install `npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-studio-0.12.0.tgz`); the CLI prints a `NOT_CONFIGURED` install hint when it is missing. The older GitHub `dev.10` downloads predate these commands. In a project with the SDK installed, skip the first two lines and replace `node dist/cli.js` with `npx --no-install dsh-app`.

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js verify --enterprise --json --output checks-01
node dist/cli.js pilot --json
node dist/cli.js init pilot-finance ./finance
cd finance
npm install --ignore-scripts
npm test
npm start
```

The output directory must be new. Keep both report.json and report.html. The HTML is self-contained. The [viewer](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/acceptance/) parses a local file up to 64 KiB. Format checks do not prove the origin or truth of a report.

## Local vs target

Eight offline checks use synthetic accounts and in-memory stores. They exercise membership changes, row and field filtering, a read connector, citation and answer validation, authenticated audit records, workflow reopening, budgets, policy expiry and a single burst of 100 in-process searches. Set `--max-p95-ms 50` to fail on a local p95 above 50 ms. This burst excludes HTTP, external models, PostgreSQL and long-running traffic. The two answer cases and illustrative rates measure the fixture only.

The CLI returns nonzero on failure. An offline pass has `ok: true` and `complete: false`. Six pending target checks require your own authorized services and acceptance criteria. Use the SDK in a trusted test harness for a strict gate. Do not expose probes as agent tools. The harness owns credentials, authorization, cleanup and evidence. Supply only callable checks, never user-provided code. Run read-only lookups and isolated test writes.

```ts
import {
  verifyEnterprise,
  enterpriseReportHtml,
  type EnterpriseVerification,
} from '@yuhangwu97/dsh-app-studio'

export async function verifyDeployment(probes: EnterpriseVerification['probes']) {
  const report = await verifyEnterprise({ probes, requireTarget: true, timeoutMs: 120000 })
  if (!report.complete) process.exitCode = 1
  return { report, html: enterpriseReportHtml(report) }
}
```

Only a literal true passes. Errors, timeouts and negative checks fail even when requireTarget is false. Missing probes remain pending and block strict mode. Probes run sequentially with individual abort signals. Observe cancellation in your transport and stop work on timeout. A timeout cannot roll back a remote side effect. The output excludes exception text, prompts and identifiers.

## 中文指南

按页首命令在 `main`（或 `v0.12.0` 标签）源码根目录运行，或在[从 npm 安装核心与 Studio](distribution.md#中文说明)后直接执行 `npx --no-install dsh-app verify --enterprise --json --output checks-01`。默认不访问外部服务。用新目录保存 JSON 与独立 HTML，已有目录会拒绝覆盖。可在[企业验收中心](https://yuhangwu97.github.io/dsh-app-sdk/preview/acceptance/)打开文件，按结果筛选。本地样例的 `ok` 仅表示本轮执行的检查达标。目标环境准入需使用上面的严格模式，并核对原始回执。

| 检查项 | 宿主应验证的事实 |
| --- | --- |
| directory | 员工登录正确，调岗、停用后旧会话不能继续访问 |
| externalKnowledge | 用已知文档和版本核对权限，撤权后无结果泄露 |
| liveModel | 独立标注业务集上结论、引用及拒答表现达标 |
| billing | 按调用记录核对费用、未知用量和超支预警 |
| restore | 在隔离目标恢复并复核审批、批次和租户隔离 |
| sustainedLoad | 在目标负载与持续时长下核对延迟、错误率和重启记录 |

本地 100 个并发请求只覆盖进程内检索。报销金额检查用两条脚本回答，估算费用使用模拟费率。请在独立环境验证真实模型、目录、账单和容灾。报告只验格式和状态一致性，来源及内容仍需核实。

[组织权限](organization.md) · [连接器](connectors.md) · [知识治理](governance.md) · [审计](audit.md) · [预算](budget.md) · [行业试点](pilots.md)
