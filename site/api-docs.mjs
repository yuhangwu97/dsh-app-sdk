// Route names, bounds, required fields and both examples come from the shipped OpenAPI file.
const endpoints = {
  search: ['检索当前用户可读的段落。无命中时返回空数组，命中项包含原文、段落 ID 和版本。', 'Find visible passages. An empty array means no match. Each hit includes text, ID and revision.'],
  ask: ['按 query 检索，再用 question 提问。回答带段落 ID 和版本。证据不足时返回 422。', 'Retrieve with query and ask question. Citations contain passage IDs and revisions. Insufficient evidence returns 422.'],
  run: ['执行一次 Agent 请求。核对 executedTools 与 receipts，usage 为 null 时没有可用的用量统计。', 'Run a single agent request. Check executedTools and receipts. A null usage means no usage data was reported.'],
  chat: ['在当前用户的会话线程中对话。宿主负责配置记忆和保留策略。', 'Chat within a user-scoped thread. The host controls memory and retention.'],
  team: ['把任务交给服务端配置的 Agent 团队。成员、工具和委派预算由宿主确定。', 'Delegate to a host-configured agent team. Members, tools and budgets are controlled by the host.'],
  sync: ['向获准的数据源同步文档。默认关闭，写入前先用 dryRun 预览变更。', 'Sync changes to an authorized source. Disabled by default. Preview changes with dryRun before writing.'],
}
const fields = {
  input: ['本次请求的内容', 'Task or message'],
  query: ['用于匹配段落的关键词', 'Retrieval terms'],
  question: ['交给模型的完整问题', 'Full question for the model'],
  thread: ['同一用户多轮对话共用的线程标识', 'Stable thread identifier scoped to the user'],
  limit: ['最多返回的段落数', 'Maximum passage count'],
  changes: ['变更数组。新增或更新用 upsert，删除用 remove。删除时需要 expectedRevision。', 'Changes. Use upsert or remove. Removal requires expectedRevision.'],
  reportPartial: ['冲突时报告已完成的部分', 'Report the processed prefix on a conflict'],
  dryRun: ['只预览，不执行写入', 'Preview without writing'],
}
const errors = [
  [400, '只传文档列出的字段，检查类型、长度和取值范围。', 'Send only documented fields. Check types, lengths and ranges.'],
  [401, '核对 Bearer 头是否缺失、重复或格式有误。', 'Check for a missing, duplicate or malformed Bearer header.'],
  [403, '先核对会话，再查租户与操作授权。', 'Verify the session, tenant and operation grants.'],
  [404, '核对完整路径，不要附加查询参数。', 'Check the exact path and omit query parameters.'],
  [405, '业务接口只接受 POST。', 'Use POST for business operations.'],
  [409, '重读文档版本或会话。同步返回 completed 时，核对已完成的部分再继续。', 'Reload the revision or thread. Reconcile completed sync changes before retrying.'],
  [413, '减小请求体，默认上限 64 KiB。', 'Reduce the body size. The default limit is 64 KiB.'],
  [415, '发送未压缩的 UTF-8 JSON，检查 Content-Type。', 'Send uncompressed UTF-8 JSON and check Content-Type.'],
  [422, '证据不足。核对文档权限、召回内容与引用版本。', 'Check reader permissions, retrieved passages and citation revisions.'],
  [429, '租户并发已满时退避重试。额度耗尽时先核对计费窗口。', 'Back off on concurrency limits. For quota errors check the quota window.'],
  [500, '按请求记录检查服务端运行日志。', 'Inspect the server logs for this request.'],
  [502, '按错误码检查模型、工具回执、调用次数和委派上限。', 'Check the model, tool receipts, call count or delegation budget.'],
  [503, '检查租户是否配置了该能力。', 'Check the tenant configuration for this operation.'],
  [504, '请求被取消或超时。默认超时 60 秒。涉及写入先查业务结果。', 'Cancelled or timed out. Default timeout is 60 seconds. Reconcile writes first.'],
]
const json = value => ['```json', JSON.stringify(value, null, 2), '```'].join('\n')

export function apiReference(spec, t) {
  const { schemas, responses } = spec.components
  const ref = item => item.$ref.split('/').pop()
  const routes = Object.entries(spec.paths).sort(([a], [b]) => {
    const order = Object.keys(endpoints)
    return order.indexOf(a.split('/').pop()) - order.indexOf(b.split('/').pop())
  })
  const errorRows = errors.map(([status, zh, en]) => {
    const codes = new Set()
    for (const [, { post }] of routes) {
      const error = post.responses[status]
      if (!error) continue
      const { schema, example } = responses[ref(error)].content['application/json']
      for (const item of schema.allOf || []) {
        for (const code of item.properties?.error.properties.code.enum || []) codes.add(code)
      }
      if (example?.error?.code) codes.add(example.error.code)
    }
    return '| ' + status + ' | ' + [...codes].map(code => '`' + code + '`').join(', ') + ' | ' + t(zh,en) + ' |'
  })
  const operations = routes.map(([path, { post }]) => {
    const request = post.requestBody.content['application/json']
    const body = schemas[ref(request.schema)]
    const response = responses[ref(post.responses['200'])].content['application/json']
    const rows = Object.entries(body.properties).map(([key, field]) => {
      const limits = []
      if (field.pattern) limits.push(t('不能全为空白', 'nonblank'))
      if (field.maxLength) limits.push(t('最多 ', 'max ') + field.maxLength + ' UTF-16 ' + t('码元', 'code units'))
      if (field.minItems) limits.push(field.minItems + '–' + field.maxItems + t(' 项', ' items'))
      if (field.minimum !== undefined) limits.push(field.minimum + '–' + field.maximum)
      if (field.default !== undefined) limits.push(t('默认 ', 'default ') + field.default)
      const hint = [t(...(fields[key] ?? [key, key])), ...limits].join(t('，', ', '))
      return '| `' + key + '` | ' + field.type + ' | ' + (body.required.includes(key) ? t('必填', 'Required') : t('可选', 'Optional')) + ' | ' + hint + ' |'
    })
    return [
      '## POST ' + path,
      t('对应方法', 'SDK method') + ' [`gateway.' + post.operationId + '()`](' +
        t('gateway-api.zh-CN.md', 'gateway-api.md') + '#gateway' + post.operationId + ')',
      t(...(endpoints[path.split('/').pop()] ?? [post.summary,post.summary])),
      ['| ' + t('请求字段 | 类型 | 要求 | 说明','Field | Type | Rule | Description') + ' |', '| --- | --- | --- | --- |', ...rows].join('\n'),
      ...(post.operationId === 'sync' ? [
        t('每项变更都要提供 `op` 和 `id`。新增使用 `upsert` 并提供 `markdown`。修改已有内容时还要带当前 `expectedRevision`。删除使用 `remove` 并提供当前版本。首次建议显式设置 `dryRun: true`。', 'Supply op and id for each change. Use upsert with markdown to create a document. Changing existing content also requires the current expectedRevision. Use remove with the current revision to delete. Start with dryRun set to true.'),
      ] : []),
      t('**请求体示例**', '**Request body**'), json(request.example),
      t('**成功响应示例**','**Successful response**'), json(response.example),
    ].join('\n\n')
  })
  return [
    t('以下六个接口由 Node.js 网关提供。企业工作空间默认只开放检索。问答和智能体需要开启在线模型，对话记忆、团队协作和写入需单独配置。', 'These six operations belong to the Node.js gateway. The workspace starts with search only. Enable the model for answers and agent runs. Configure memory, teams and writes separately.'),
    '[OpenAPI 3.1](openapi.json) · [HTTP / SSE](http.md) · ' + t('[搭建只读服务](service.zh-CN.md)', '[Build a search service](service.md)'),
    t('## 请求与鉴权','## Requests and authentication'),
    t('所有业务接口使用 POST。请求头传入业务会话，模型密钥留在服务端。下方 JSON 是协议示例，实际内容由资料和租户配置决定。', 'Use POST with a business session. Keep provider credentials on the server. Example payloads illustrate the contract. Actual values depend on data and tenant configuration.'),
    '```http\nAuthorization: Bearer <session>\nContent-Type: application/json\nAccept: application/json\n```',
    t('在 Node.js 中直接调用时，请看[网关方法](gateway-api.zh-CN.md)。HTTP 只返回公开字段，调用跟踪和团队委派详情保留在服务端。', 'See [gateway methods](gateway-api.md) for direct calls. Traces and team delegations stay on the server.'),
    ...operations,
    t('## 处理错误和事件流','## Errors and streaming'),
    t('普通失败返回形如 `{"error":{"code":"DENIED"}}` 的 JSON。请求事件流时设置 `Accept: text/event-stream`，先判断响应类型。HTTP 200 只代表流已打开，最终以 `response` 或 `error` 事件为准。流中途断开时，结果未知。', 'A JSON error looks like `{"error":{"code":"DENIED"}}`. For SSE, send `Accept: text/event-stream` and inspect the response type first. HTTP 200 only opens the stream. Wait for response or error. A disconnect before either leaves the outcome unknown.'),
    ['| HTTP | ' + t('错误码 | 排查建议','Code | What to check') + ' |','| --- | --- | --- |', ...errorRows].join('\n'),
  ].join('\n\n')
}
