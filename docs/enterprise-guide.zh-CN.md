# 企业接入与验收

[企业验收命令](verification.md) · [身份与组织权限](organization.md) · [操作审计](audit.md) · [行业试点](pilots.md) · [知识治理](governance.md) · [预算](budget.md)

从一个只读问题开始。员工在杭州出差，住宿一晚花了 350 元，制度上限是 400 元。**怎样让助手查到本人适用的制度，给出 350 元的结论，并让财务能核对依据？**

先用合成数据验证答案，再接入企业身份和知识库。审批和支付由业务系统单独授权。

## 先跑通一张发票

旧版 dev.10 会忽略 `validateAnswer`。下面固定使用 [v0.8.0 正式发布标签](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.8.0)（同版本的 [npm 包](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.12.0)）。在新目录使用 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+），安装依赖后可离线运行，无需模型密钥。

```sh
git clone https://github.com/yuhangwu97/dsh-app-sdk.git expense-pilot
cd expense-pilot
git switch --detach v0.8.0
npm ci --ignore-scripts
npm run build
node examples/expense-policy.mjs
node --test test/expense-policy.test.mjs
```

[示例](../examples/expense-policy.mjs)先断言报销 400 元的错误回答会被拒绝，再打印通过的 350 元回答。检查引用是否为 `hotel#p1` 第 2 版。这里员工在截止日提交，按制度可报销票面金额。

在另一组[报销测试](answer-validation.md)中，15 个候选回答都引用了正确制度。业务规则接受了 5 个正确结论，拦截了 10 个错误结论。另有一句含义正确的改写因格式不符被误拒。试点时请财务独立标注样本，分别统计放过的错误和误拒的正确答案。

## 把示例接到业务系统

| 环节 | 由谁控制 | 验收时怎么测 |
| --- | --- | --- |
| [登录与租户](tenant-gateway.md) | 后端从已有会话确定员工、组织和可执行的操作 | 用两个租户的同名员工查询同编号制度，各自只能看到本租户的条款。检索途中撤权，结果应被扣留。 |
| [制度检索](rag.md) | 知识库管理员指定数据集和文档权限，财务确认适用版本 | 修改制度后重查，核对原文和版本。无权用户应看不到受限段落。 |
| [金额校验](answer-validation.md) | 财务服务提供发票、日期、城市和适用上限 | 同一张发票分别在截止日和次日提交。前者应给出 350 元，后者应提示逾期。收到 `INSUFFICIENT_EVIDENCE` 时隐藏答案，转人工核对。 |
| [审批与恢复](durable.md) | 开启写入前，由业务服务核验审批人并保存下游回执 | 在沙箱模拟下游已提交但响应丢失。确认原任务停止后，用原幂等键核对回执，验证只有一笔记录。结果未知时暂停重试。 |

若使用 OAuth，参考[提交 26422d4 的接入示例](https://github.com/yuhangwu97/dsh-app-sdk/blob/26422d49ebd9fd980c0d54ed944ac5b20a9128b2/docs/enterprise-identity.md)。在这份源码中可单独测试令牌吊销和组织关系移除。企业目录必须实时确认成员资格，调用方提交的租户编号不能作为授权依据。

## 判断是否可以扩大试点

[恢复实测](production-checks.md)覆盖同一台主机上的两个独立 PostgreSQL 实例。恢复后重复审批被拒绝，原库待审状态保持不变。

[2026 年 12 月 16 日的独立验收记录](https://github.com/yuhangwu97/dsh-app-sdk/blob/26422d49ebd9fd980c0d54ed944ac5b20a9128b2/docs/validation/2026-12-16-enterprise.json)区分了两组环境。该轮核心测试 297 项、PostgreSQL 测试 28 项全部通过。

- **本地 OAuth** 使用临时服务账号和内存组织目录，在内存知识库、PostgreSQL 上各通过 6 组场景。
- **私有部署** 使用角色令牌。开发期间低负载观察 360 秒，核对 5,368 次授权读取，拒绝 270 次跨租户读取。最终版检查脚本另行识别了主动中断和网关重启，恢复后短测通过。

记录试点环境、代码提交、账号角色、制度版本、预期与实际结果，保留脱敏回执。扩大范围前，在目标环境补验员工单点登录与离职撤权、所选[模型服务](live-evaluation.md)和外部知识库、持续负载与跨主机恢复。上述记录未覆盖 DeepSeek 付费接口或真实 Dify、RAGFlow 实例。
