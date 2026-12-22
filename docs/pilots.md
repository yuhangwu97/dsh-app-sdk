# Industry pilots · 行业试点

从九个只读示例中选一个，替换成自己的业务数据。安装 [`@yuhangwu97/dsh-app-sdk@0.12.0`](distribution.md#中文说明) 后，运行 `npx --no-install dsh-app pilot --json` 可先查看合成记录的结果。试用不需要模型密钥。

[Runnable example](../examples/pilots.mjs) · [Business tests](../test/pilots.test.mjs) · [组织权限](organization.md) · [企业连接器](connectors.md)

Run all nine read-only rules on synthetic records or select one ID. No network service, model token or live customer data is required after installation. With [`@yuhangwu97/dsh-app-sdk@0.12.0`](distribution.md) installed, run `npx --no-install dsh-app pilot --json`. To include the tests, run the commands below from a `v0.8.0` source checkout.

```sh
npm ci --ignore-scripts
npm run build
node examples/pilots.mjs
node examples/pilots.mjs finance
node --test test/pilots.test.mjs
```

每类试点都使用组织授权和只读连接器。23 个业务样本覆盖正常、边界和例外分支，每类另测跨租户访问和读取期间撤权，共 41 项检查。每个试点只生成建议，正式流程中的审批、付款、联系客户和发布等操作由宿主另行授权。本页采用合成规则，接入前需要业务负责人核对。

| ID | Scenario · 试点场景 | Trusted scalar fields · 宿主字段 |
| --- | --- | --- |
| office | Room capacity · 会议室空闲且容量充足 | free, seats, attendees |
| hr | Leave balance · 余额足够时计算申请后剩余天数 | balance, days |
| finance | Hotel receipt · 截止日前含当日按实报销且受上限约束 | amount, limit, days, deadline |
| education | Course progress · 计算未完成课时 | completed, total |
| engineering | Release review · 先核对测试结果，再检查评审人数 | testsPassed, reviewers, required |
| sales | Follow-up · 核对联系意愿与跟进间隔 | consent, elapsedDays, intervalDays |
| support | Ticket deadline · 达到响应时限时建议升级 | waitingMinutes, targetMinutes |
| manufacturing | Batch inspection · 比较抽检缺陷率与百分比阈值 | inspected, defects, allowedPercent |
| government | Document checklist · 检查表单与附件后转人工 | form, attachments |

## Scaffold a local project · 生成可编辑项目

以下示例在已构建的源码目录运行。安装 `@yuhangwu97/dsh-app-sdk@0.12.0` 后，将 `node dist/cli.js` 换成 `npx --no-install dsh-app`。

```sh
node dist/cli.js pilot finance --json
node dist/cli.js init pilot-finance finance-demo
cd finance-demo
npm install --ignore-scripts
npm test
npm start
```

Replace `finance` with any ID in the table. Use a new directory. Edit `fixture.json` and run `npm start` to evaluate your inputs. The project's `npm test` replays the built-in controls independently of the editable record. Keep the bundled runtime archive when copying the project.

## Connect a record source · 接入业务记录

Bind the rule and data reader on the server. Supply your own `directory` and `claims` below. Read methods receive a trusted principal and cancellation signal. A valid claim includes text `tenant`, `owner` and `id` fields plus the four positive or nonnegative integer amounts and day counts defined by this synthetic rule. Use whole yuan. Never copy thresholds from a prompt.

```ts
import { createOrganizationPolicy } from '@yuhangwu97/dsh-app-sdk/governance'
import { createPilotTool, enterprisePilots } from '@yuhangwu97/dsh-app-sdk/tooling'

const pilot = 'finance'
const fields = enterprisePilots.find(p => p.id === pilot)!.fields
const policy = createOrganizationPolicy({
  tenant: 'school',
  member: (who, signal) => directory.activeMember(who, signal),
  grants: [{ role: 'staff', operations: ['run'] }],
  resources: [{ role: 'staff', resource: pilot, scope: 'own', fields }],
})
const tool = createPilotTool({
  pilot, policy,
  authorize: (who, id) => claims.canRead(who, id),
  read: (id, { principal, signal }) => claims.forUser(principal, id, signal),
})
```

Register the result as a business tool in the tenant agent. The agent may supply only a record ID. The tool checks the operation and record permissions, verifies row identity, applies column projection, validates input ranges and emits a decision code with an optional integer value. Missing fields and invalid source data prevent disclosure.

在模型之外准备真实员工目录和业务系统授权，按租户与读者查询记录。模型只能提交记录标识。接入新规则时请独立维护预期样本，复查错误放行和误拒，并在目标环境补测真实服务权限与稳定性。

## Generate an editable project · 生成独立试点

```sh
node dist/cli.js pilot --json
node dist/cli.js init pilot-finance ./expense-pilot
cd expense-pilot
npm install --ignore-scripts
npm test
npm start
docker build -t dsh-pilot .
docker run --rm --network none dsh-pilot
```

Replace finance with any scenario ID above. Edit fixture.json for your own synthetic inputs. The tests use independent built-in fixtures. The project contains a read-only rule, a sample identity, a connector, a test command and a Dockerfile. A preview build includes its SDK archive. Keep it beside package.json. No paid model runs.

将 finance 换成表中的任一行业 ID。修改 fixture.json 后执行 npm start，npm test 仍核对内置用例。真实业务需要替换身份提供方和数据源，并另行接入审批。示例只输出建议。
