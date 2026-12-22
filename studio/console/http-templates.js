// Generic contracts for the Studio demo. No service endpoint, secret or approval is included.
const prefix = '/tenants/{tenantId}/employees/{employeeId}'
const owner = () => ({ tenant: 'tenantId', user: 'employeeId', id: 'id' })
const scope = () => [
  { in: 'path', name: 'tenantId', from: 'tenant', type: 'string', required: true },
  { in: 'path', name: 'employeeId', from: 'user', type: 'string', required: true },
]
const input = (location, name, type = 'string', value = name) =>
  ({ in: location, name, from: 'input', type, required: location !== 'query', value })
const output = (field, transform = 'keep', alias = field) => ({ field, alias, transform })
const template = (id, name, category, summary, plan) => ({ id, app: id, name, category, summary, plan })

function tickets(chained = false) {
  const request = {
    method: 'GET', path: prefix + '/tickets',
    params: [
      ...scope(),
      ...(chained ? [{ in: 'query', name: 'customerId', from: 'previous', value: 'customerId', type: 'string', required: true }] : []),
      input('query', 'status'), input('query', 'priority'),
      { in: 'header', name: 'Accept-Language', from: 'constant', value: 'zh-CN', type: 'string', required: true },
    ],
    responsePath: 'data.records', list: true, owner: owner(),
    outputs: [
      output('id'), output('status', 'upper'), output('priority'), output('customer.name', 'trim', 'customerName'),
      ...(chained ? [output('customerId')] : []),
    ],
  }
  if (!chained) return { request }
  const before = {
    method: 'GET', path: prefix + '/current-customer', params: scope(),
    responsePath: 'data', list: false, owner: owner(), outputs: [output('customerId', 'string')],
  }
  return { before, request }
}

function write(method, resource, fields, outputs) {
  const existing = method !== 'POST'
  return {
    request: {
      method, path: prefix + '/' + resource + (existing ? '/{id}' : ''),
      params: [
        ...scope(), ...(existing ? [input('path', 'id')] : []),
        { in: 'header', name: 'X-Business-Source', from: 'constant', value: 'studio', type: 'string', required: true },
        ...fields,
      ],
      responsePath: 'data', list: false, owner: owner(),
      outputs: [output('id'), output('status'), ...outputs],
    },
    receiptPath: prefix.replace('{employeeId}', '{userId}') + '/receipts/{idempotencyKey}',
  }
}

function ticketDetails() {
  const { before, request: list } = tickets(true)
  return {
    steps: [before, list],
    request: {
      method: 'GET', path: prefix + '/tickets/{id}/priority',
      params: [...scope(), { in: 'path', name: 'id', from: 'previous', value: 'id', type: 'string', required: true }],
      when: { field: 'priority', op: 'eq', value: 'high', otherwise: prefix + '/tickets/{id}/standard' },
      responsePath: 'data', list: false, owner: owner(),
      outputs: [output('id'), output('title'), output('channel'), output('amount', 'number')],
    },
  }
}

function crossSystemTickets() {
  const plan = ticketDetails()
  const list = plan.steps[1]
  // The separate ticketing API accepts only the customer ID and the caller's identity.
  list.service = 'service2'
  list.params = list.params.filter(p => p.in === 'path' || p.from === 'previous')
  list.outputs = [output('id'), output('status'), output('priority'), output('customerId')]
  plan.request.service = 'service2'
  delete plan.request.when
  return plan
}

function customerCare() {
  const plan = crossSystemTickets()
  const [customer, list] = plan.steps
  const benefits = { ...structuredClone(customer), independent: true, service: 'service2',
    path: prefix + '/current-plan', outputs: [output('planId', 'string')] }
  list.params.find(p => p.name === 'customerId').sourceStep = 1
  list.params.push({ in: 'query', name: 'planId', from: 'previous', value: 'planId', type: 'string', required: true },
    input('query', 'status'))
  list.service = plan.request.service = 'service3'
  plan.steps = [customer, benefits, list]
  return plan
}

function ticketEscalation() {
  const plan = customerCare()
  Object.assign(plan.request, { when: { field: 'status', op: 'ne', value: 'closed' }, eachLimit: 10, onError: 'skip' })
  return { ...plan, review: { label: '工单升级审批' } }
}

export const httpTemplates = [
  template('ticket_escalation', '工单升级审批', '客户服务', '并行查客户与权益，取前 10 条工单，逐条读未关闭的详情。若跳过服务异常，则不提审。', ticketEscalation()),
  template('customer_care', '客户权益工单', '客户服务', '并行查询客户和权益方案，汇合后查工单列表，再逐条取详情。请配置三套系统的认证。', customerCare()),
  template('crm_tickets', '跨系统客户工单', '客户服务', '主系统查询当前客户，系统 2 按客户编号查工单，再逐条读取详情。请分别选择两套系统的凭据。', crossSystemTickets()),
  template('ticket_details', '工单分级处理', '客户服务', '查当前客户 → 筛选工单列表 → 逐单按优先级选择详情接口。留空查看两种通道。', ticketDetails()),
  template('tickets', '工单列表', '客户服务', '按状态和优先级筛选本人记录。可试填 open 和 high。', tickets()),
  template('customer_tickets', '客户工单联查', '客户服务', '先查本人当前客户，再按客户编号、状态和优先级查询工单。', tickets(true)),
  template('create_ticket', '创建工单', '客户服务', '填写工单标题，批准后返回工单号与受理状态。',
    write('POST', 'tickets', [input('body', 'title')], [output('title')])),
  template('cancel_ticket', '撤销工单', '客户服务', '按已创建的工单编号撤销，适用于创建工单后的失败补偿。需业务系统提供对应接口及回执。',
    write('DELETE', 'tickets', [], [])),
  template('create_task', '创建任务', '办公协作', '将上一步返回的工单编号传给任务系统，取得独立任务编号。',
    write('POST', 'tasks', [input('body', 'ticketId', 'string', 'id')], [])),
  template('cancel_task', '撤销任务', '办公协作', '用创建任务回执中的任务编号撤销任务。',
    write('DELETE', 'tasks', [], [])),
  template('expense_claim', '提交报销', '财务', '填写事由与金额。请按财务系统要求确认金额单位与精度。',
    write('POST', 'expenses', [input('body', 'reason'), input('body', 'amount', 'number')], [output('amount', 'number')])),
  template('approval', '发起审批', '办公协作', '填写标题和申请事由，批准后向业务系统创建审批单。',
    write('POST', 'approvals', [
      input('body', 'title'), input('body', 'details.reason', 'string', 'reason'),
      { in: 'body', name: 'runId', from: 'runId', type: 'string', required: true },
    ], [output('title')])),
  template('update_order', '修改订单', '订单', '按订单编号修改标题，返回核验过的订单号与标题。',
    write('PATCH', 'orders', [input('body', 'title')], [output('title')])),
  template('cancel_booking', '取消预约', '办公协作', '按预约编号取消，使用查询参数传递取消原因。',
    write('DELETE', 'bookings', [{ ...input('query', 'reason'), required: true }], [])),
]
