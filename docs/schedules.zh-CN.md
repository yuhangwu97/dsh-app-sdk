# 应用定时任务

让已发布应用每隔一段时间或每天自动执行。比如，让一位获准读工单的普通成员每天 09:00 汇总未关闭工单。任务只保存固定输入。若需要每天不同的数据，应由应用中的授权插件或检索节点读取。调度器不会自动向外部系统发送生成的正文。

## 创建第一个任务

1. 按[画布指南](studio.zh-CN.md)启动 `npm run studio`。以示例租户 A 管理员身份安装并发布「会议纪要」。内存演示使用成员 `yan`，服务重启后清空任务。[Docker 本机模式](studio-deploy.zh-CN.md)使用 `employee` 和持久化存储。
2. 进入「定时任务」，点击「创建任务」。选择已发布应用和普通成员，输入「周五前提交方案，负责人林可。请提取待办。」选择固定间隔 5 分钟，再点「创建并启用」。首轮在一个间隔后到期。
3. 点击「立即运行」可以提前调用一次，使用当前发布版本和该成员的灰度分组。真实模型和插件可能产生费用。「立即运行」不会推迟尚未到期的下一轮。
4. 点击「刷新」，核对状态、下次执行时间和「调度记录」。按请求号到[运行调试](runs.zh-CN.md)查看节点，到[模型与成本](model-center.zh-CN.md)查看用量。任务详情能查看固定输入。列表时间使用浏览器本地时区，规则显示其指定时区。
5. 演示结束后暂停或删除任务。更换应用、成员、输入或频率时，先暂停原任务，确认没有在途调用，再新建任务。

点击调度记录中带下划线的请求号，直接查看该应用的运行步骤和耗时。超过最近 100 次运行后，调度记录里仍可复制请求号。

![定时任务与调度记录](assets/studio-schedules.png)

## 开启生产调度

- [Docker 生产配置](sso.zh-CN.md)在 `.studio/sessions.json` 顶层加 `"schedules": true`，核对 `sso.app.users` 成员映射和 `grants` 应用授权，重新部署。内置映射只在启动时读取，需要实时撤权时请接入企业目录。
- 企业脚手架在 `createStudioHost({ tenants: [{ ...tenantOptions, schedules: true }] })` 中按租户开启。自建进程调用 `const stop = host.startWorkers()`，退出前 `await stop()`。已使用脚手架启动脚本时无需重复启动。
- 每个租户最多 64 个任务，暂停的也计入。所有副本应共享同一租户的[持久化检查点存储](onboarding.zh-CN.md)，同步系统时钟并配置相同授权。停掉调度进程不会删除计划，重新启动会检查曾错过的任务。长期停用前逐个暂停。

## createStudioScheduler

自建 Node.js 后端可以直接使用 SDK。下面的 `instance` 是已开户的 [EnterpriseConsole](studio.zh-CN.md#createenterpriseconsole)，`store` 是该租户的存储，`grants` 是企业实时授权服务。管理员身份和 `checkAdminSession` 均由宿主根据已验证会话提供，复验失败时抛错。

```js
import { createStudioScheduler } from '@yuhangwu97/dsh-app-sdk/tooling'

const scheduler = createStudioScheduler({
  console: instance,
  store,
  allow: (who, app, signal) => grants.canRun(who, app, signal),
  onError: error => console.error(error.code),
})
const stop = scheduler.start()
```

任务负责人必须仍是有效的租户管理员。自动执行无需保留管理员登录令牌。调度器沿用员工端的 `allow`，在创建、恢复和执行时确认普通成员有效、应用已启用且已发布、租户未暂停。执行中在节点边界复验。停用成员或撤销授权后，下一次检查失败会阻止继续运行。单独退出管理端不会停用任务。

## scheduler.view

`await scheduler.view(admin)` 返回 `{ tenant, version, jobs, events }`。工作台管理端通过 `GET /api/state` 的 `schedules` 字段提供同一结构。任务的 `nextAt`、`last.startedAt` 等时间为 Unix 毫秒。仅启用且无在途调用时使用 `nextAt`。最近 200 条调度事件记载操作者、任务、成员、应用、请求号和错误码，`actor: null` 表示系统事件。

固定输入保存在任务记录中，对本租户管理员可见。不要写入密钥或敏感个人信息。限制存储与备份访问，禁用管理请求和响应正文日志。调度记录不保存模型输出。

## scheduler.manage

`scheduler.manage(admin, command, checkAdminSession?, signal?)` 对应管理端 `POST /api/schedules`。使用管理员会话、`X-Console-Tenant` 和 JSON。每次操作前从最新视图读取 `scheduleVersion`，即 `schedules.version`。可另传控制台 `version`，创建、恢复、立即运行时校验。发生 `REVISION_CONFLICT` 后刷新并核对结果，避免重复提交。

```js
const { version } = await scheduler.view(admin)
const { id } = await scheduler.manage(admin, {
  type: 'scheduleCreate', scheduleVersion: version,
  name: '工单日报', app: 'triage', user: 'worker',
  input: '调用工单查询插件，按负责人汇总未关闭工单。',
  rule: { kind: 'daily', time: '09:00', zone: 'UTC+08:00' },
}, checkAdminSession)
```

将应用和成员 ID 替换为已获授权的实际值。每日时间采用 24 小时制 `HH:mm`，仅支持固定时区 `UTC` 和 `UTC+08:00`。间隔规则示例为 `{ kind: 'interval', minutes: 30 }`，分钟数为 1 到 10080 的整数。

| type | 其他字段 | 结果 |
| --- | --- | --- |
| `scheduleCreate` | `name, app, user, input, rule` | 名称 1 至 64 字符，固定输入 1 至 2000 字符。创建即启用，返回 `{ id }` |
| `scheduleRun` | `id` | 仅启用且空闲时可用。返回 `{ id, last }`，核对 `last.status` 判断是否成功 |
| `schedulePause` | `id` | 阻止新触发。已经发出的外部调用可能继续 |
| `scheduleResume` | `id` | 无在途调用时，当前管理员接任负责人并从现在重新排期 |
| `scheduleRemove` | `id` | 无在途调用时删除任务，保留最近的事件 |
| `scheduleResolve` | `id, requestId` | 核查完成后解除过期占用，状态记为 `unknown`，任务保持暂停 |

对于包含复核步骤的应用，执行成功仅表示已提交复核。按 `last.approvalId` 另查审批结果。

## scheduler.tick

`await scheduler.tick(signal?)` 按到期顺序处理一次，返回本轮的执行回执数组。可由外部调度器调用，或使用 `scheduler.start(intervalMs = 15000)` 立即检查并定时轮询。间隔为 1000 到 3600000 毫秒。计时器不会单独维持进程。退出前调用 `await stop()`，它会取消轮询并等待该轮在途工作结束。授权和执行适配器都应响应取消信号。

- 每次调用先用原子比较交换写入请求号和 `running`，成功后才执行。多副本竞争同一次触发时只有抢占者执行。轮询和执行需要时间，错过多个周期只补一次，执行期间错过的轮次跳过。
- 每次执行有 60 秒取消期限。失败或中止会暂停任务。即使显示 `failed`，也要检查插件外部操作和供应商账单。请求超时不能证明操作未发生。
- 进程在抢占后崩溃或结果保存失败时，任务不会自动重试。90 秒后刷新可见「待核查」。按请求号确认原调用已结束、对账完毕，再点「确认已核查」。需要继续时单独点击「恢复」。90 秒仅为开放人工核查的门槛。
- 外部写入仍应以租户、应用、成员、请求号和节点路径构造幂等键。调度器与外部系统没有共同事务。
