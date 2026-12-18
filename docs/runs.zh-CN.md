# 多 Agent 协作与运行回放

把同一份项目记录交给事实核对员和风险分析师，再让汇总 Agent 整理结论。发布后可按请求号定位每个角色的耗时与异常。回放只读取已经保存的路径，不重复调用模型、插件或审批。

要继续执行失败的任务，请在首次调用前启用[工作流断点恢复](recovery.zh-CN.md)。管理端可以用「含断点记录」筛选同一请求的多次尝试。原调用者在员工页查询最新状态并确认恢复。

## 从画布到运行记录

1. 按[画布指南](studio.zh-CN.md)启动工作台，用管理员账号安装「会议纪要」并进入编排。选中最后一个普通 Agent，点击「多 Agent」。
2. 节点右侧已有「事实核对员」和「风险分析师」。修改任务或增加角色，填写汇总指令。点击「填入示例」和「试运行」，展开「多角色协作」查看两个角色各自的提示词。预览不会调用模型，也不会生成正式记录。
3. [发布应用](publishing.zh-CN.md)。从员工页运行「采购合同已签，交付时间待确认」，复制结果页的请求号。返回管理端刷新，打开 `/#runs`，按请求号筛选。
4. 点击某个节点或拖动滑块，使用「上一步」「下一步」逐条查看。横条表示相对开始时间和耗时，并行任务的时间会重叠。协作节点的横条覆盖成员分工与汇总，全程耗时不能通过累加节点耗时得到。
5. 查看「模型与成本」核对同一请求的各次执行。内置演示按字符模拟用量。切换为真实适配器前请核对[供应商、费率和预算](model-center.zh-CN.md)。

想查看失败路径，可另装「制度问答」，将检索来源改成「企业知识库」，保留关闭异常分支的默认设置。在空的演示知识库中发布并提交员工请求，刷新后选择「执行失败」。点击「定位失败」可以找到 `INSUFFICIENT_EVIDENCE` 对应的检索节点。补充有权读取的资料后，使用新请求号重新提交。

![运行调试与逐步回放](assets/studio-runs.png)

## StudioStep

![会议纪要中的多角色协作节点](assets/studio-team.png)

以下服务端示例假定已有租户控制台 `instance`、经验证的管理员 `admin` 和独立的 `summary` 应用。示例会替换该应用的草稿，不改变已发布版本。

```js
const steps = [{
  kind: 'team',
  label: '项目复盘',
  members: [
    { id: 'facts', role: '事实核对员', task: '只列出有依据的事实和日期。' },
    { id: 'risk', role: '风险分析师', task: '列出风险和需要核实的事项。' },
  ],
  instruction: '综合两份意见，分组列出事实、待确认事项和行动项。',
}]

const { version } = await instance.view(admin)
const preview = await instance.runStudio(admin, {
  id: 'summary', steps, version, input: '采购合同已签，交付时间待确认。',
})
console.log(preview.trace[0].children?.map(row => row.id))
await instance.apply(admin, { type: 'flow', id: 'summary', version, steps, publish: false })
```

| 字段 | 契约 |
| --- | --- |
| `kind: 'team'` | 用于顶层线性步骤或画布图节点，不嵌入子流程。画布节点还需 `id`、`x`、`y` 和 `next` |
| `members` | 2 至 4 个成员，每个成员有本节点内唯一的 `id` 和不重复的 `role`。ID 限 1 至 64 位 ASCII 字母、数字、短横线或下划线 |
| `role`、`task` | 角色名和任务必填，最多分别为 40 和 600 个字符。角色名忽略大小写检查重复 |
| `instruction` | 汇总任务，必填，最多 600 个字符。整个节点完成时共调用成员数加 1 次 Agent，计入展开上限 32 步 |

## StudioContext

- 成员使用同一份节点输入，无法自动看到其他成员结果。若要先脱敏，在团队前放置获准的脱敏节点。汇总 Agent 的输入是 JSON 文本，包含 `context` 和按配置顺序排列的 `reports: [{role, output}]`。只将汇总结果交给后续步骤。汇总输入和单次输出均受 16,000 字符限制。
- 所有角色共用本次调用者的 `principal`，由当前租户的模型适配器执行。宿主收到可选 `ctx.role` 和组合了角色与任务的 `ctx.instruction`。角色仅描述任务，不能用于授权。共享上下文只覆盖本次执行，跨请求记忆由宿主自行设计。
- 同层只有一个团队任务时，最多 4 个角色并行。与其他节点同层并行时，团队内部依次调用。每次角色执行前后均复核权限。失败会中止后续汇总，已发出的外部请求仍可能计费。不要自动重发。
- `ctx.nodeId` 使用完整路径。上例中两名成员分别对应 `step-1/facts` 和 `step-1/risk`，汇总为 `step-1/@lead`。幂等键应包含租户、应用、成员、请求号与完整路径。令牌、密钥和用户正文不能作为标识符。

## instance.view

管理接口 `GET /api/state` 和 SDK `instance.view(who)` 仅向当前企业的管理员和审计员返回 `runs`。本例中的 `requestId` 来自员工运行回执。

```js
const { runs } = await instance.view(admin)
const row = runs?.find(item => item.app === 'summary' && item.requestId === requestId)
if (row) {
  console.log(row.revision, row.status, row.durationMs)
  for (const step of row.nodes) {
    console.log(step.id, step.offsetMs, step.durationMs, step.code ?? step.status)
  }
}
```

| 字段 | 说明 |
| --- | --- |
| `app`、`revision`、`requestId` | 应用 ID、该成员实际执行的版本和请求号。灰度期间请核对版本，当前草稿可能不同 |
| `at`、`durationMs` | 开始时间和到生成记录时的耗时，单位毫秒，不含员工端网络往返 |
| `status`、`code` | `ok`、`failed` 或 `paused`。失败时仅保存受支持的错误码，未知异常归为 `RUNTIME_FAILED` |
| `checkpoint` | 可选，记录当次断点的状态、已完成路径、过期时间及可选待确认路径。后续尝试不会改写此前记录 |
| `nodes[].route` | 可选[路径记录](flow-controls.zh-CN.md#onlyonerror)。区分条件命中、异常路径和复核判断。审批是否已提交请核对正式返回的 `approvalId` 及审批记录 |
| `nodes` | 按开始顺序列出实际进入的节点，含 `id`、`kind`、`offsetMs`、`durationMs`、`status` 及可选 `code`。循环与子流程有独立子记录，未走到的分支不计入。恢复时 `reused: true` 表示已有模型或插件结果，其耗时包含本次校验，不是原调用耗时 |

每个租户保留最近 100 次正式执行记录。记录不保存正文、检索结果、提示词、原始异常或模型回复。请求进入执行器前的拒绝不产生记录。成功记录和运行事件一起写入，失败记录单独尝试保存一次。存储冲突或故障可能导致失败记录缺失。若节点均成功而整次执行失败，请检查最终授权与状态提交。生产审计、长周期留档、计费和对账应接入独立系统。
