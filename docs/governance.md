# 知识版本与反馈 · Knowledge governance

[检索与评测](retrieval.md) · [组织权限](organization.md) · [结论校验](answer-validation.md) · [Tests](../test/governance.test.mjs)

差旅制度从 1 月起调整额度。跨年报销按住宿日期匹配当时有效的制度，读者仍要具备今天的查阅权限。若制度被撤回，即使历史日期吻合也不会向模型提供原文。

## 选择适用版本

以下代码可以在已构建的源码目录保存为 `pilot.mjs` 后运行。用两个独立文档保存历史版本，避免被同名更新覆盖。

```js
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { createKnowledgeGovernance } from '@yuhangwu97/dsh-app-sdk/governance'

const who = { tenant: 'school', user: 'lee' }
const source = markdownKnowledge()
const change = Date.parse('2026-01-01T00:00:00+08:00')
for (const [id, revision, limit] of [['old', '1', 400], ['new', '2', 500]]) {
  source.upsert({
    tenant: who.tenant, id, revision, readers: [who.user],
    markdown: '住宿上限 ' + limit + ' 元',
  })
}
const policy = createKnowledgeGovernance({
  tenant: who.tenant,
  source,
  effectiveAt: change - 1,
  versions: () => [
    { policy: 'hotel', revision: '1', passages: ['old#p1'], from: 0, until: change },
    { policy: 'hotel', revision: '2', passages: ['new#p1'], from: change },
  ],
})

console.log(await policy.knowledge.search('住宿', who)) // old#p1, revision 1
policy.feedback('useful')
console.log(policy.summary())
```

- 宿主从可信业务单据确定 `effectiveAt`，每个历史问题单独创建实例。默认使用当前时间。所有时间均为 Unix 毫秒，生效区间包含 `from`，不包含 `until`。禁止使用未来日期。
- `versions(tenant, signal)` 每次返回本租户的受控目录。每条记录列出同一制度版本的全部片段 ID。必须包含同一制度的所有候选版本，不能仅提供检索命中的版本。原始文档修订时同步更新目录，片段和版本不匹配即隐藏。撤回时设置 `withdrawn: true`。
- 角色、部门、岗位、组条件分别使用 `role`、`department`、`position`、`group`。配置与[组织权限](organization.md)相同的 `member` 回调，所有指定条件都须匹配。缺少回调时隐藏有限制的版本。已配置的目录或成员查询失败、超过 3 秒、人员失效或租户不符时拒绝。
- 先通过网关完成身份和操作授权。源索引继续按当前用户筛选读者。包装器对返回的候选片段再次过滤，无权或过期的候选可能占据原始结果名额。仅将 `policy.knowledge` 传给网关或 `askKnowledge`，保留原始检索与重读检查。若命中的制度存在多个适用版本，抛出 `INSUFFICIENT_EVIDENCE`，业务侧应转人工核实。

## 日常巡检

定时执行 `await policy.expiring(7 * 86400000)` 获取未来七天内到期的生效版本，按到期先后排序。宿主负责提醒负责人和更新原始索引，巡检结果只供管理员使用。

`summary()` 统计当前实例内成功完成的检索次数、空结果次数和版本冲突次数。无重读接口时，答复前的再次检索也计数。空结果既可能是知识缺失，也可能源于权限限制。`coverage` 为非空检索占比。宿主校验反馈来源后调用 `feedback('useful' | 'incorrect' | 'outdated' | 'missing')`，`usefulRate` 为有用反馈占比。没有样本时相应比率为 `null`。计数器不保存问题、原文或用户信息。跨实例汇总、去重和持久化由宿主负责。

## Applying the policy

Keep separate historical documents and return the complete tenant catalog for each check. Match exact passage IDs and revisions. Use a trusted business date in milliseconds, inclusive start and exclusive end. Current membership, original source ACLs and withdrawals still apply to historical queries. Role, department, position and group conditions must all match.

Pass only `policy.knowledge` to the gateway or `askKnowledge`. It filters the original top results and rechecks the catalog during evidence verification. A matching policy with overlapping applicable versions raises `INSUFFICIENT_EVIDENCE`. Escalate to a reviewer. The host owns ingestion, expiry notifications and validation of feedback. Coverage measures nonempty searches. Useful rate measures positive votes. Both are per-instance observations, with null for an empty sample.
