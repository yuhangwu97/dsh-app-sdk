# 工作流控制与复核

一条申请可以按金额分流，缺少字段时再转人工核对。内置「申请金额分流」模板只处理文本，不调用模型或外部工具，也不会批准申请或付款。

## 在画布上体验

1. 按[启动指南](studio.zh-CN.md)进入管理员工作台，在「应用市场」安装「申请金额分流」，保留 ID `intake`。点击「进入编排」。
2. 选中「读取申请金额」，查看输出模板和成功、异常两条连线。选中「金额是否达到 1000」，可修改比较值或增加其他条件。
3. 点击「填入示例」后试运行，再分别输入下表中的 JSON。展开预览记录查看选中的路径。预览不创建审批单。
4. 发布后从员工页运行相同输入。用不同请求号提交不同申请。在「运行调试」查看实际节点，到「审批收件箱」核对待复核项。画布预览与已发布版本相互独立。

![金额条件分支与人工复核路径](assets/studio-flow.png)

| 输入 | 默认模板的路径 | 发布后的结果 |
| --- | --- | --- |
| `{"amount":1800}` | 提取 → 命中 → 大额申请 | 返回材料提醒，`approvalId` 为空 |
| `{"amount":200}` | 提取 → 否则 → 常规申请 | 返回材料提醒，`approvalId` 为空 |
| `{}` | 缺字段 → 异常 → 人工复核 | 返回草稿和审批单号 |
| `{"amount":"待确认"}` | 提取成功，数值比较失败 | `INVALID_INPUT`，不产生审批单 |

## StudioStep

在 [createEnterpriseConsole](studio.zh-CN.md#createenterpriseconsole) 实例上使用已验证的管理员身份。以下代码假定已安装 `intake`，最后一行会正式发布当前草稿。保存、预览和发布都要使用最新版本号。

```js
const { studio, version } = await instance.view(admin)
const { id, steps } = studio.installed.find(app => app.id === 'intake')
const preview = await instance.runStudio(admin, {
  id, steps, version, input: JSON.stringify({ amount: 1800 }),
})
console.log(preview.trace.map(({ id, route }) => [id, route]))
await instance.apply(admin, { type: 'flow', id, steps, version, publish: true })
```

`kind: 'map'` 定义文本映射，可用于顶层流程或一层内联子流程。下面是一个节点，需在同一张图里定义所有目标节点。启用异常分支时 `next` 顺序固定为成功、异常。

```js
{ kind: 'map', id: 'extract', x: 200, y: 50, label: 'Extract',
  instruction: '{{input.amount}}', onError: true, next: ['threshold', 'check'] }
```

| 模板变量 | 可见范围 |
| --- | --- |
| `{{input}}` | 当前节点收到的文本。入口接收请求输入，后续节点接收实际执行的上游输出 |
| `{{input.order.lines.0.sku}}` | 将当前输入解析为 JSON，并依次读取自有字段和从 0 开始的数组元素 |
| `{{from.price}}` | 直接连入当前节点且本次实际选择了这条连线的 `price` 节点输出 |
| `{{from.price.total}}` | 按父节点 ID 指定一个 JSON 来源，适合并行汇合时取值 |

模板只替换一次。默认汇合输入由实际父节点输出以两个换行连接，多个 JSON 文本汇合后请用 `from` 指定来源。旧式串行数组没有稳定的父节点 ID，请使用 `input`。不能读取未走到的分支、跨越脱敏节点访问原文、访问环境变量或执行函数。增加连线后请重新确认哪些字段能进入后续工具。

模板最多 600 个 UTF-16 单元、24 个占位符，单个路径最多 160 个单元和 8 层字段。字段名限字母、数字、下划线或短横线，禁用 `constructor`、`prototype`、`__proto__`。字段值支持非空文本、有限数字和布尔值。输出为普通文本，写入结构化接口前由宿主再次验证和编码。输出超过 16,000 个 UTF-16 单元会终止执行。

## conditions

「条件分支」默认按区分大小写的关键词匹配。选择「满足全部条件」或「满足任一条件」后，`instruction` 留空，用 `conditions` 定义 1 至 6 条规则。第一条出线表示命中，第二条表示否则。两条出线都收到未经改写的当前输入，但只会执行选中的一条。

```js
{
  kind: 'branch', id: 'route', x: 200, y: 50, label: 'Priority',
  instruction: '', next: ['priority', 'standard'],
  conditions: {
    mode: 'all',
    rules: [
      { field: 'input.amount', op: 'gte', value: '1000' },
      { field: 'input.category', op: 'eq', value: 'travel' },
    ],
  },
}
```

- `field` 使用与映射相同的路径，去掉双花括号。`value` 是去除首尾空白的字符串，最长 160 个单元。
- `eq`、`neq`、`contains`、`startsWith` 分别按文本执行相等、不等、包含、前缀匹配，区分大小写。
- `gt`、`gte`、`lt`、`lte` 比较普通十进制数字，不接受单位、指数文本或超出安全整数范围的值。实际业务金额建议在宿主先换算为最小货币单位的整数。
- `exists` 检查是否得到有效的非空标量，`value` 传空字符串。其他运算遇到缺字段或无效数值直接报 `INVALID_INPUT`。所有规则都会求值，`any` 不会跳过错误。需要先检查字段时，用独立的 `exists` 分支或带异常路径的映射节点。

## onlyOnError

`review` 只能位于唯一出口，默认每次到达都送审。选「仅异常路径复核」对应 `onlyOnError: true`，要求流程中存在启用 `onError` 的映射或检索节点。只有实际走过异常连线才会送审，包含内联子流程里的异常路径。正常路径保留原输出。需要强制复核的业务请保留默认设置。

- 映射字段缺失、值为空、JSON 无效或无法读取标量时，异常路径只收到 `[映射异常 · 缺少有效字段]`。没有异常路径时返回 `INVALID_INPUT`。错误模板或无效连线在保存前拒绝。
- 检索只允许未命中、繁忙重试耗尽走异常路径。授权失败、预算不足、取消、模型和插件错误都会终止运行。审批节点不会撤回先前已执行的业务操作。
- 预览的 `trace[].route` 和[运行记录](runs.zh-CN.md#instanceview)的 `nodes[].route` 表示选择结果。条件为 `matched / otherwise`，映射或检索分流为 `success / fallback`，复核为 `submitted / skipped`。判断是否已经产生审批单，应核对正式响应的 `approvalId` 和审批记录。
- [断点恢复](recovery.zh-CN.md)会复验权限、步骤输出摘要和所选路径。系统不会自动重发结果未知的外部写操作。
