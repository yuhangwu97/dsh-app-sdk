# 自动化模型评测

**v0.11.0 未发布候选（`main` 源码）**。管理员可用固定样本和 Prompt 版本自动判定模型直出的通过率。工作流、知识检索、插件和审批需在应用中另行验收。评测由管理员明确发起，不自动发布应用，也不后台定时调用。

## 在 Studio 运行

1. 在 Studio 管理端打开「自动化模型评测」（`#regressions`）。创建评测集，填写名称、输入与规则并保存。每租户最多 20 个评测集，每集 1 至 5 个用例。
2. 选择已启用且已正式发布的应用、评测集及其当前版本、Prompt 及指定版本。选择 1 至 4 条不同的、已授权供该应用使用的路由。真实和模拟路由分别开批，候选数乘以用例数最多为 12。
3. 核对调用数、预算和计费授权，确认运行。使用合成或已脱敏且获准外发的输入。模型收到 Prompt 指令和用例输入，判分规则留在服务端。
4. 查看各候选的通过率和逐条结果。比较趋势时，应用 ID、评测集 ID 及版本、路由 ID、模型 ID 和模拟或真实组须一致。应用发布版本和 Prompt 版本可以变化，通过率差异不能证明由哪项变更造成。

评测集的输入正文和判分规则作为租户配置持久化，租户管理员可读。自动评测不留存回答正文，上游供应商可能保留输入和输出。

## 脱敏工单示例

为已发布的「工单分流」应用保存「固定工单回归」评测集。创建 `triage-prompt` 对应的 Prompt 版本，指令示例为「只输出一行。明确申请退款时输出『售后退款｜转人工』，仅查询包裹进度时输出『物流咨询｜无需转人工』。不要承诺退款或送达结果。」[Prompt 管理](prompt-center.zh-CN.md)

| 固定输入 | 规则 |
| --- | --- |
| 收到的商品破损，我想申请退款。 | 精确匹配 `售后退款｜转人工` |
| 想查一下包裹送到哪里了。 | 必含 `物流咨询` 和 `无需转人工`，禁含 `承诺送达` |

判分时先对回答执行 `trim()`。精确匹配要求全文逐字一致。短语规则要求包含全部必含项且不含任何禁含项。中英文均区分大小写，正则元字符按普通字符处理。

## 用内置模拟路由快速自验

选择一个已启用并正式发布的应用，使用其已授权的内置模拟路由 `echo`（本机回显）和 `compact`（本机简报）。新建只有一条用例的评测集，输入「请帮我查一下订单」，必含「售后退款」。保持同一评测集版本，分别用同一 Prompt 的旧版「请简要回复。」和新版「请简要回复，并加上『售后退款』。」各跑一批。

预期 `echo` 的通过率从 0% 升至 100%，`compact` 两批均为 0%。这组预期仅适用于模拟路由，真实模型质量需另行验证。

## 接口

管理员在每次写入或发起评测前先读 `GET /api/state`，核对租户当前 `version`、评测集和 Prompt 版本、应用发布状态与路由授权。请求携带 `X-Console-Tenant` 指定当前租户，`Origin` 必须与控制台同源。租户版本用于本次请求，评测集版本和 Prompt 版本分别固定测试正文和指令，应用发布版本由服务端写入 `batch.revision`。示例 ID 和版本请换成实际值。

### 保存评测集

使用 `POST /api/action`。新增时 `baseRevision` 必须传 `null`，更新时传该评测集当前 `revision`。评测集 ID 由 1 至 64 个 ASCII 字母、数字、下划线或连字符组成，名称为非空单行且最多 60 字符。

```json
{
  "type": "suiteSave", "version": 12, "id": "triage-fixed", "baseRevision": null,
  "name": "固定工单回归", "confirm": true,
  "cases": [
    {"input": "收到的商品破损，我想申请退款。", "include": [], "exclude": [], "exact": "售后退款｜转人工"},
    {"input": "想查一下包裹送到哪里了。", "include": ["物流咨询", "无需转人工"], "exclude": ["承诺送达"]}
  ]
}
```

输入去除首尾空白后须非空且最多 1000 字符。必含和禁含短语逐项去除首尾空白并去重，每组最多 5 条，每条非空且最多 100 字符。使用短语规则时至少填一组。只有某条必含短语包含禁含短语时才构成矛盾，必含「退款」且禁含「退款已到账」可以保存。精确匹配值去除首尾空白后须非空且最多 500 字符，此时两个短语数组都须为空。输入和规则长度按 JavaScript 字符串 `length` 计算。

评测集只保存最新版 `{id, name, cases, revision, at, actor}`，`revision` 等于保存后的租户版本，`at` 为 ISO 时间字符串，`actor` 为操作者 ID。历史批次仍按当时的评测集版本比较，旧版用例正文不保留。

### 发起自动评测

使用 `POST /api/evaluations`，与[盲评](model-evaluation.zh-CN.md)共用接口。批次 `id` 使用新 UUID。`prompt` 必填，`promptRevision` 从 `state.prompts` 中对应 Prompt 的 `versions[].revision` 选取。核实本批费用及授权后传 `confirm: true`。

```json
{
  "type": "regress", "id": "3cf42b92-9581-44c3-9bba-1722b71c2299", "version": 15,
  "app": "triage", "suite": "triage-fixed", "suiteRevision": 13,
  "prompt": "triage-prompt", "promptRevision": 8,
  "providers": ["route-a", "route-b"], "confirm": true
}
```

## 结果和对账

接口返回 `{version, batch}`。`batch.regression` 记录 `{suite, suiteRevision, suiteName, prompt, promptRevision}`，`batch.results` 沿用候选对比数据和逐条请求号。自动评测不返回回答正文。

批次完成且至少一条调用成功时，状态为 `scored`。通过项为 `score: 5`，规则未通过项为 `score: 1`，并以 `row.reason` 记录 `mismatch`（精确匹配失败）、`missing`（缺少必含短语）或 `forbidden`（命中禁含短语）。调用失败项带 `code`，无 `score`，无需人工补分。全部调用失败时批次为 `failed`，仍返回 `results`。合格率以每个候选的全部用例为分母，调用失败计入分母。

自动评测与盲评共享 `state.evaluations` 中最近 20 批摘要，通过 `.filter(batch => batch.regression)` 筛出自动评测。遇到中断可能没有 `results`，先按原批次 ID 查历史，再按行内 `requestId` 或批次预分配的 `requestIds` 核对预算流水与供应商账单。预分配请求号本身无法确认是否已扣费，费用未知时不能按零计。按原请求号对账，勿重发评测。

## 删除评测集

删除使用 `POST /api/action`。发起前重新读取 `GET /api/state`，用最新租户版本填写 `version`，用该评测集的当前版本填写 `baseRevision`。若回读租户版本为 17、评测集版本为 13，请求如下。

```json
{"type": "suiteDelete", "id": "triage-fixed", "version": 17, "baseRevision": 13}
```
