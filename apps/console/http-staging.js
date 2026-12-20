import { probeFields } from './connector-review.js'
import { httpAssistRoutes } from './http-assist.js'
import { contractReview, repairRound, requestRepair, stableContract, verifiedPlan } from './http-repair.js'

const statuses = {
  healthy: '联调通过', blocked: '未通过核验', repaired: '已生成修复草稿', drift: '发现响应变化',
  canary: '灰度中', rolled_back: '已自动回滚', promoted: '已全量发布', stopped: '已停止',
}
const reasons = {
  query: '查询规则已改变', approval: '审批条件不一致', flow: '写入、补偿或版本不一致',
  input: '参数映射不一致', receipt: '缺少可信回执', output: '回执字段不一致',
}
const errors = {
  __proto__: null,
  DENIED: '请核对管理员权限、测试凭据的授权范围和记录归属。',
  INVALID_INPUT: '请核对接口配置、成员、测试输入和各系统的测试来源。',
  INVALID_OUTPUT: '请核对响应层级、字段和归属信息。系统不会猜测不明确的映射。',
  REVISION_CONFLICT: '配置或授权已变化，请刷新并重新核对。',
  NOT_CONFIGURED: '测试来源不可用，请在宿主配置测试凭据和授权。',
  DRAFT_EXISTS: '已有待处理草稿，未启用灰度。',
  REGRESSION_FAILED: '历史原单核验未通过，请检查回执与业务规则。',
  NO_HISTORY: '缺少可供回归的历史记录，未启用灰度。',
  PROBE_CHANGED: '复查时响应再次变化，已撤回灰度。',
  RELEASE_CHANGED: '关联应用版本或授权已变化，已撤回灰度。',
  GROUP_REVERTED: '管理员已撤回整组发布，自动放量已暂停。',
  CANARY_FAILED: '灰度请求未通过，已恢复原查询配置。',
  ACTIVATION_BLOCKED: '全量发布条件不再满足，灰度已撤回。',
  POST_RELEASE_FAILED: '全量观察期间发现异常，已恢复上一版本。',
  ROLLBACK_BLOCKED: '版本或待办冲突，暂时无法自动回滚，请人工核对。',
  STAGING_CHANGED: '测试环境配置已变化，请重新核验测试来源和授权。',
  MISSING_RECEIPT: '请先在测试写入记录或审批收件箱核对原单和待完成的业务。',
  INSUFFICIENT_EVIDENCE: '未取得完整核验依据，请检查主路径、查询数据和原单回执。',
  TOOL_FAILED: '测试接口未正常响应，请核对服务状态和访问范围。',
  ABORTED: '请求已中断，请刷新核对当前状态。',
}
const steps = plan => [...(plan.steps ?? (plan.before ? [plan.before] : [])), plan.request]
const time = at => new Date(at).toLocaleString('zh-CN', { hour12: false })
const isGet = entry => entry?.config.plan?.request.method === 'GET'
const describe = history => history.basis === 'query' ?
  (history.status === 'no_history' ? '暂无同版本的成功 GET 记录' :
    '查询结构回归 · ' + (history.status === 'passed' ? '通过 ' : '未通过 ') +
    history.passed + '/' + history.checked + ' 次记录') :
  history.status === 'no_history' ? '暂无可用的历史业务回执' :
  '历史回归' + (history.status === 'passed' ? '通过' : '未通过') + ' · ' +
  history.passed + '/' + history.checked + ' 张原单 · ' + history.receipts + ' 笔回执' +
  (reasons[history.reason] ? ' · ' + reasons[history.reason] : '')
const changes = edits => edits.map(e => '第 ' + e.step + ' 步 · ' + [
  ...(e.responsePath ? ['响应层级 → ' + e.responsePath] : []),
  ...(e.fields ?? []).map(f => f.from + ' → ' + f.to + '（' + f.type + '）'),
].join('，')).join(' · ')

// Only retry transient GET failures. A failed peer, a partial field repair or
// a permission check must halt retries, including parallel GETs.
function retrySuggestion(plan, result, tried) {
  if (result.ok !== false || !['TOOL_FAILED', 'INSUFFICIENT_EVIDENCE'].includes(result.code)) return
  const transient = status => [500, 502, 503].includes(status)
  if (result.rounds.some(trace => trace.some(t => t.responseDrift || t.fieldRepairs || t.alternate ||
      (t.httpStatus !== undefined && !transient(t.httpStatus)) ||
      ((t.failed || t.failure || t.skippedErrors) && (!transient(t.httpStatus) ||
        (t.failure !== 'http' && !t.skippedErrors)))))) return
  const trace = result.rounds.at(-1)
  if (!trace?.length) return
  const failed = trace.find(t => t.failed)
  const failure = failed && { step: failed.step, message: result.code }
  const fix = repairRound(plan, trace, failure, tried)
  if (fix?.repair.issue === 'unavailable' && transient(fix.repair.httpStatus) && fix.repair.calls > 0) return fix
}

export function httpStaging({ state, node, button, field, showDialog, manageConnector, designConnector, refresh, flash, probeMember }) {
  const box = (cls, ...children) => node('div', cls, ...children)
  const hint = text => node('small', '', text)
  const demo = state.connectorHosts?.includes('https://example.invalid')
  const release = id => state.connectorReleases?.find(r => r.id === id)
  function summary(id) {
    const current = release(id)
    if (!current) return
    const { last, watch, schedule, canary, observation, lastRollback } = current
    const manual = last.code === 'GROUP_REVERTED'
    const alarm = last.status === 'blocked' || last.status === 'rolled_back' || last.code === 'ROLLBACK_BLOCKED' || schedule?.failures
    return box('cx-stage-state' + (alarm ? ' cx-stage-alert' : ''),
      node('strong', '', (manual ? '已整组撤回' : last.code === 'ROLLBACK_BLOCKED' ? '回滚受阻' : statuses[last.status]) +
        ' · ' + (last.slot === 'live' ? '在线版' : '草稿')),
      hint(time(last.at) + ' · ' + last.count + ' 条记录'),
      last.repairs.length ? hint(changes(last.repairs)) : null,
      last.history ? hint(describe(last.history)) : null,
      last.code ? hint(errors[last.code] ?? '请核对应用、授权及接口变更。') : null,
      lastRollback && last.status !== 'rolled_back'
        ? hint('上次回滚 · ' + time(lastRollback.at) + ' · ' + (errors[lastRollback.code] ?? '灰度异常')) : null,
      canary ? hint('灰度 ' + canary.percent + '% · 成功样本 ' + canary.successes + '/' + canary.minSuccess) : null,
      observation ? hint('全量观察中 · 通过 ' + observation.successes + '/' + observation.minSuccess + ' 次，异常自动回滚') : null,
      watch?.group ? hint('发布组 · ' + watch.group.members.join('、') + '。请在「整组发布」中调整监测或撤回。') : null,
      watch ? hint('持续监测 · ' + (watch.autoCanary ? '允许自动灰度' : '只监测') +
        (schedule?.running ? ' · 正在检查' : schedule?.nextAt ? ' · 下次 ' + time(schedule.nextAt) : ' · 等待调度')) : null,
      schedule?.failures ? hint('连续失败 ' + schedule.failures + ' 次 · ' + (errors[schedule.code] ?? '已延后重试。')) : null)
  }

  function open(row, preview) {
    const { id } = row
    const current = preview ? undefined : release(id)
    const grouped = !!current?.watch?.group
    const dialog = node('dialog', 'cx-designer cx-dialog cx-stage')
    const title = preview || !isGet(row.live) ? '测试环境联调' : '联调与灰度'
    dialog.setAttribute('aria-label', title)
    const close = button('关闭', () => dialog.close(), 'compact')
    const controls = node('fieldset', 'cx-live-controls')
    const report = box('cx-stage-report')
    report.setAttribute('role', 'status')
    const buttons = box('cx-tools')
    const models = preview && !demo && !state.policy.paused ? httpAssistRoutes(state) : []
    const route = node('select', '', ...models.map(r => new Option(r.label)))
    const consent = Object.assign(node('input'), { type: 'checkbox' })
    const receipts = box('cx-stage-report')
    receipts.setAttribute('role', 'status')
    const ai = models.length ? box('cx-stage-options',
      field('AI 修复 · 授权应用与模型', route),
      hint('仅发送步骤、计数、状态、循环与重试设置、字段类型和变化类别、下游是否写入及备选动作。最多 2 次模型调用，按用量计费。最多 3 次联调，每次含复验不超过 48 次 GET。'),
      node('label', 'cx-repair-consent', consent, '同意本次由 AI 选择 GET 重试或核对契约修复。复验通过的契约修改自动填入画布，不保存或发布')) :
      preview ? hint('自动核验响应层级和字段改名。配置并授权模型后可由 AI 判断是否复验回填。') : null
    let stopped = false
    const stopTrials = button('停止后续调用', () => {
      stopped = true
      stopTrials.disabled = true
      receipts.append(hint('已停止后续调用。已发出的请求可能计费。'))
    }, 'compact')
    stopTrials.hidden = true
    const active = () => !stopped && dialog.open && dialog.isConnected
    const source = node('select')
    for (const key of ['live', 'draft']) if (isGet(row[key]))
      source.add(new Option((key === 'live' ? '在线版' : preview ? '当前画布' : '草稿') +
        (row[key].revision ? ' · ' + row[key].revision.slice(0, 8) : ''), key))
    const body = box('cx-stage-body')
    const target = field('联调版本', source)
    target.hidden = source.length < 2
    controls.append(target, body)
    let busy = false, changed = false, applied = false
    const fail = text => report.replaceChildren(node('p', 'cx-live-message error', text))
    async function askModel(model, repair) {
      const requestId = crypto.randomUUID()
      const receipt = hint('AI 请求号 ' + requestId)
      receipts.append(receipt)
      let answer
      try { answer = await requestRepair(designConnector, model, requestId, repair) }
      catch {
        receipts.append(hint('未取得可信的模型建议。请按请求号核对授权和用量。'))
        return
      }
      if (!answer.usage) {
        receipts.append(hint('缺少模型用量回执，已停止。请核对原请求。'))
        return
      }
      receipt.textContent += ' · ' + answer.usage.totalTokens + ' tokens'
      if (active()) return answer.choice
    }
    async function reviewContract(model, candidate, result, remaining) {
      if (!remaining || !stableContract(result)) {
        receipts.append(hint(remaining ? '缺少完整稳定的复验依据，请人工核对。' : '本次模型调用额度已用完，请人工核对契约变化。'))
        return false
      }
      const copy = verifiedPlan(candidate.config.plan, result.repairs)
      preview.validate(copy)
      receipts.append(hint('已确认唯一候选 · ' + changes(result.repairs)))
      report.replaceChildren(hint('正在请求 AI 核对契约修复证据…'))
      const choice = await askModel(model, contractReview(candidate.config.plan, result))
      if (choice !== 0) {
        if (choice === 1) receipts.append(hint('AI 建议人工核对契约变化。'))
        return false
      }
      report.replaceChildren(hint('AI 建议采用候选，正在对修改后的完整流程复验…'))
      const checked = await manageConnector({ ...candidate, config: { ...candidate.config, plan: copy }, reverify: true })
      if (!active()) return false
      if (checked.repairs?.length || !stableContract(checked, result)) {
        receipts.append(hint('复验未通过或接口再次变化。请重新联调。'))
        return false
      }
      if (JSON.stringify(preview.snapshot()) !== JSON.stringify(row.draft.config.plan)) throw Error('REVISION_CONFLICT')
      preview.load(copy)
      receipts.append(hint('AI 复验通过 · ' + checked.count + ' 条记录，整条流程未再发生适配。'))
      return true
    }
    async function send(action, onResult) {
      if (busy || changed || applied) return
      const model = consent.checked && action.type === 'stagePreview' ? models[route.selectedIndex] : undefined
      consent.checked = false
      stopped = false
      stopTrials.disabled = stopTrials.hidden = !model
      receipts.replaceChildren()
      busy = controls.disabled = close.disabled = true
      report.replaceChildren(hint(action.type === 'stopStage' ? '正在停止…' : '正在逐步查询，自动修复后将关闭适配再复验…'))
      try {
        const candidate = model ? structuredClone(action) : action
        const tried = []
        let result = await manageConnector(candidate)
        while (model && active() && tried.length < 2) {
          const fix = retrySuggestion(candidate.config.plan, result, tried)
          if (!fix) break
          receipts.append(hint('第 ' + (fix.index + 1) + ' 步 · ' + fix.reason))
          report.replaceChildren(hint('正在请求 AI 判断是否重试…'))
          const selected = await askModel(model, fix.repair)
          if (selected === undefined) break
          const choice = fix.choices[selected]
          receipts.append(hint('AI · ' + choice.text))
          if (!['retryOnce', 'retryTwice'].includes(choice.action)) break
          fix.apply(choice)
          candidate.reverify = true
          tried.push({ step: fix.index + 1, action: choice.action })
          report.replaceChildren(hint('正在第 ' + tried.length + ' 次复验重试设置…'))
          result = await manageConnector(candidate)
        }
        const reviewed = model && active() && result.ok && result.repairs?.length
          ? await reviewContract(model, candidate, result, 2 - tried.length) : undefined
        if (!active()) {
          report.replaceChildren(hint('联调已停止，画布未修改。'))
          return
        }
        changed = action.type === 'stopStage' || action.type === 'stage' && action.mode !== 'inspect'
        onResult(result, candidate.config?.plan, tried.length, reviewed)
        if (reviewed) {
          applied = true
          close.textContent = '返回画布核对'
        }
        if (changed) close.textContent = '关闭并刷新'
      } catch (error) {
        fail(errors[error.message] ?? '未能确认结果，请刷新后核对。')
      } finally {
        busy = close.disabled = false
        controls.disabled = changed || applied
        stopTrials.hidden = true
        if (dialog.open) report.scrollIntoView({ block: 'nearest' })
      }
    }
    dialog.oncancel = event => { if (busy) event.preventDefault() }
    dialog.addEventListener('close', () => { if (changed) refresh() })
    function render() {
      const slot = source.value
      const { config, revision } = row[slot]
      const { plan } = config
      const chain = steps(plan)
      const slots = [...new Set(['primary', ...chain.map(s => s.service ?? 'primary')])]
      const live = slot === 'live'
      const watch = live ? current?.watch : undefined
      const user = node('select')
      for (const member of state.members.filter(m => m.active && m.role === 'member'))
        user.add(new Option(member.name + ' · ' + member.id, member.id))
      const preferred = watch?.user ?? probeMember(config)?.id
      if ([...user.options].some(o => o.value === preferred)) user.value = preferred
      const params = box('cx-debug-form', field('核验成员', user))
      const input = probeFields(plan, params, { node, field })
      const grants = (state.connectorStagingSources ?? []).filter(g => !g.trialWrite && g.connectors.includes(id))
      const addresses = box('cx-stage-sources')
      const pick = new Map()
      const simulate = Object.assign(node('input'), { type: 'checkbox', checked: !!watch?.demoChange })
      if (demo) {
        addresses.append(node('label', 'cx-repair-consent', simulate, '模拟第 1 步 GET 响应层级变化'),
          hint('演示仅使用合成数据。若灰度版本与线上演示结构不一致，命中灰度的请求将触发回滚。'))
      } else if (!grants.length) {
        addresses.append(hint('没有授予 ' + id + ' 的测试凭据。请在宿主配置测试来源，并将该连接器 ID 加入授权范围。'))
      } else for (const key of slots) {
        const select = node('select', '', new Option('请选择测试来源', ''))
        for (const grant of grants) select.add(new Option(grant.alias + ' · ' + grant.baseURL, grant.alias))
        const saved = watch?.sources[key]
        select.value = saved ?? (grants.length === 1 && slots.length === 1 ? grants[0].alias : '')
        const paths = chain.filter(s => (s.service ?? 'primary') === key).map(s => s.path)
        const name = key === 'primary' ? '主系统' : '系统 ' + key.slice(-1)
        addresses.append(field(name + ' · 测试凭据', select, paths.join('、')))
        pick.set(key, select)
      }

      const mode = node('select', '', new Option('仅核验并查看修复建议', 'inspect'))
      if (!preview && !grouped && !(live && row.draft) && !current?.canary && !current?.observation)
        mode.add(new Option(live ? '修复后生成草稿' : '修复并更新当前草稿', 'repair'))
      if (live && !grouped && !current?.canary && !current?.observation) {
        // Canary traffic always starts from an approved live version.
        mode.add(new Option(watch ? '更新持续监测' : '开启持续监测', 'watch'))
        if (!row.draft) mode.add(new Option('核验通过后灰度发布', 'canary'))
      }
      const interval = node('select')
      const periods = new Map([[60000, '每分钟'], [300000, '每 5 分钟'], [900000, '每 15 分钟'],
        [3600000, '每小时'], [21600000, '每 6 小时'], [86400000, '每天']])
      if (demo) interval.add(new Option('每 10 秒 · 演示', '10000'))
      for (const [ms, label] of periods) interval.add(new Option(label, String(ms)))
      interval.value = String(watch?.intervalMs ?? (demo ? 10000 : 3600000))
      const automatic = Object.assign(node('input'), { type: 'checkbox', disabled: !!row.draft, checked: !!watch?.autoCanary && !row.draft })
      const monitor = box('cx-stage-options', field('检查频率', interval),
        node('label', 'cx-repair-consent', automatic, '通过回归后自动灰度发布'),
        hint(row.draft ? '请先处理已有草稿，当前只能监测。' : '立即检查一次，定期使用本次测试参数和授权。失败后延长重试间隔。'))
      const number = (max, value) => Object.assign(node('input'), { type: 'number', min: 1, max, value, required: true })
      const percent = number(99, watch?.percent ?? (demo ? 50 : 10))
      const minSuccess = number(100, watch?.minSuccess ?? 3)
      const rollout = box('cx-stage-options', box('cx-live-form-grid', field('灰度员工比例（%）', percent), field('全量发布前的成功样本数', minSuccess)),
        hint('仅对通过历史回归的 GET 响应层级或字段拼写变更按员工分流。写入须等审批和回执完成才计成功。达标且无待办后自动全量发布，灰度及全量观察期间异常自动回滚。'))
      const choices = box('cx-stage-modes', field('核验后操作', mode), monitor, rollout)
      choices.hidden = !!preview || grouped
      const submit = button('', () => {
        let values
        try { values = input() } catch { return fail('请检查测试输入中的必填项和数值格式。') }
        if (!user.value) return fail('请选择有权查询的成员。')
        if (!demo && (!pick.size || [...pick.values()].some(s => !s.value))) return fail('请为每个系统选择测试凭据。')
        if (!rollout.hidden && (!percent.checkValidity() || !minSuccess.checkValidity()))
          return fail('请填写 1 至 99 的整数比例和 1 至 100 的成功样本数。')
        const sources = Object.fromEntries([...pick].map(([key, el]) => [key, el.value]))
        const shared = { user: user.value, input: values, sources, ...(demo && { demoChange: simulate.checked }) }
        // Staging destinations are derived solely from server-authorized aliases.
        // Never include credential fields or a production connection in a preview.
        const url = key => demo ? 'https://example.invalid' : grants.find(g => g.alias === sources[key]).baseURL
        const services = slots.slice(1).map(id => ({ id, baseURL: url(id) }))
        const action = preview ? { type: 'stagePreview', config: { ...config, baseURL: url('primary'), services }, ...shared }
          : { type: 'stage', id, revision, slot, mode: mode.value, ...shared,
              ...(!monitor.hidden && { intervalMs: Number(interval.value), autoCanary: automatic.checked }),
              ...(!rollout.hidden && { percent: Number(percent.value), minSuccess: Number(minSuccess.value) }) }
        send(action, (result, candidate, retried, reviewed) => {
          const { rounds = [], result: last = result } = result
          const { count, repairs = [], code } = last
          const history = last.history ?? result.history
          const blocked = !result.ok || reviewed === false || last.status === 'blocked' || last.status === 'rolled_back'
          const status = reviewed === false ? '候选需人工核对' : statuses[last.status] ?? (blocked ? '联调未通过' : '联调通过')
          report.replaceChildren(node('strong', blocked ? 'error' : '', status + ' · ' + (count ?? 0) + ' 条记录'))
          if (code) report.append(hint(errors[code] ?? '请核对测试数据及历史业务回执。'))
          if (history) report.append(hint(describe(history)))
          if (action.mode === 'watch') report.append(hint('已保存持续监测设置，请关闭窗口并刷新查看调度状态。'))
          if (action.mode === 'canary' && last.status === 'healthy') report.append(hint('未检测到可修复的契约变更，未开启灰度。'))
          if (repairs.length) report.append(hint('契约变更 · ' + changes(repairs)))
          for (const [i, trace] of rounds.entries()) {
            report.append(node('strong', '', i === 0 ? '逐步联调' : '关闭自动适配后复验'),
              ...trace.map(t => hint('第 ' + t.step + ' 步 · ' + t.calls + ' 次 GET · ' + t.records + ' 条' +
                (t.responseRepair ? ' · 调整为 ' + t.responseRepair : t.failed || t.failure ? ' · 未通过' : t.skippedErrors || t.alternate ? ' · 主路径未覆盖' : '') +
                (t.fieldRepairs?.length ? ' · ' + t.fieldRepairs.length + ' 项字段改名' : ''))))
          }
          if (reviewed !== undefined) {
            report.append(node('strong', reviewed ? '' : 'error', reviewed
              ? '已回填当前画布，核对后可保存草稿。' : '暂未回填画布。请核对上方诊断，再决定是否单独联调。'))
          } else if (preview && result.ok && (retried || repairs.length)) {
            report.append(button('将修复应用到画布', () => {
              try {
                if (JSON.stringify(preview.snapshot()) !== JSON.stringify(plan)) return fail('画布已改变，请重新联调。')
                const copy = verifiedPlan(candidate, repairs)
                preview.validate(copy)
                preview.load(copy)
                dialog.close()
                flash('已更新画布。核对后可保存草稿。')
              } catch { fail('未能应用，请返回画布检查映射。') }
            }, 'primary'))
          }
        })
      }, 'primary')
      submit.disabled = (!demo && !grants.length) || state.policy.paused
      const sync = () => {
        monitor.hidden = mode.value !== 'watch'
        rollout.hidden = mode.value !== 'canary' && (monitor.hidden || !automatic.checked)
        submit.textContent = ({ inspect: '开始联调', repair: '联调并保存修复', watch: automatic.checked ? '开启监测与自动灰度' : '确认持续监测', canary: '联调并灰度发布' })[mode.value]
      }
      mode.onchange = automatic.onchange = sync
      sync()
      report.replaceChildren()
      buttons.replaceChildren(submit)
      body.replaceChildren(params, addresses, choices, ...(ai ? [ai] : []), buttons)
      body.oninput = event => {
        if (event.target !== consent) consent.checked = false
        report.replaceChildren()
        receipts.replaceChildren()
      }
    }
    source.onchange = render
    render()
    dialog.append(box('sheet', box('cx-header', node('h2', '', title + ' · ' + id), close),
      node('p', 'hint', demo ? '只访问演示数据，不发送外部请求。' :
        '只在测试环境调用 GET，每轮最多 24 次，发现可确认的变化后再复验一轮。不会提审或写入业务系统。'),
      current ? summary(id) : null, controls, receipts, stopTrials, report))
    if (!grouped && (current?.watch || current?.canary || current?.observation)) {
      const stopLabel = current.observation ? (current.watch ? '停止监测并结束全量观察' : '结束全量观察')
        : current.canary ? (current.watch ? '停止监测并撤销灰度' : '撤销灰度') : '停止监测'
      if (current.observation) controls.append(hint('结束观察会保留全量版本，停止自动回滚。'))
      const stop = button(stopLabel, () => send({ type: 'stopStage', id }, () => {
        report.replaceChildren(hint('已停止，请关闭窗口查看最新状态。'))
        stop.disabled = true
      }), 'compact cx-revoke')
      controls.append(stop)
    }
    showDialog(dialog)
  }
  return { summary, open, preview: (config, editor) => open({ id: config.id, draft: { config } }, editor) }
}
