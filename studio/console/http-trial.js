import { probeFields } from './connector-review.js'
import { targetIds } from './http-bundle.js'

const stages = { cleaned: '已全部清理', waiting_receipt: '等待原回执', cleanup_failed: '清理未完成', failed: '写入未通过' }
const results = { completed: '已核验', failed: '已失败', waiting_receipt: '待查回' }
const reasons = {
  MISSING_RECEIPT: '回执尚未确认，请按原号补查，勿重新创建。',
  TENANT_BUSY: '原单仍在处理，请稍后刷新。',
  DENIED: '请核对主应用和各子应用的成员权限、测试别名范围及记录归属。',
  INVALID_INPUT: '请核对主流程参数和创建、清理路径。清理必须使用本次创建的记录 ID。',
  INVALID_OUTPUT: '接口结果未通过核验，请检查回执映射。',
  NOT_CONFIGURED: '请检查已授权的测试系统与凭据。',
  REVISION_CONFLICT: '原版本或授权已变化。请刷新核对原单与上游记录。',
  INSUFFICIENT_EVIDENCE: '未取得可用的首条样本，请检查查询结果和过滤条件。',
  TOOL_FAILED: '上游未确认操作成功，请核对原单。',
  ABORTED: '联调已中断。仅清理已有记录，未继续创建。',
}

export function trialPanel({ state, node, button, field, showDialog, manageConnector, refresh, probeMember }) {
  const box = (cls, ...children) => node('div', cls, ...children)
  const hint = value => node('small', '', value)
  const checkbox = () => Object.assign(node('input'), { type: 'checkbox' })
  const demo = state.connectorHosts?.includes('https://example.invalid')
  const journal = state.connectorTrials ?? []
  const pending = journal.filter(r => ['waiting_receipt', 'cleanup_failed'].includes(r.phase))
  const grants = state.connectorStagingSources ?? []

  function open(row) {
    const dialog = node('dialog', 'cx-dialog cx-designer cx-stage')
    const title = row ? '测试写入与清理 · ' + row.id : '测试写入记录'
    dialog.setAttribute('aria-label', title)
    const close = button('关闭', () => dialog.close(), 'compact')
    const controls = node('fieldset', 'cx-live-controls')
    const report = box('cx-stage-report')
    report.setAttribute('role', 'status')
    const history = box('cx-stage-body')
    let busy = false, sent = false
    dialog.oncancel = event => { if (busy) event.preventDefault() }
    dialog.addEventListener('close', () => { if (sent) refresh() })
    const fail = value => report.replaceChildren(node('strong', 'error', value))
    function details(entry) {
      const { id, user, trialId, steps = [], phase, owner, slot, revision, at, total, created, cleaned, code } = entry
      const interrupted = code === 'ABORTED' && phase === 'failed' && created > 0 && cleaned === created
      const panel = box('cx-stage-state' + (phase === 'cleaned' ? '' : ' cx-stage-alert'),
        node('strong', '', id + ' · ' + (interrupted ? '联调中断，已清理全部已建记录' : stages[phase] ?? '结果未确认')),
        hint('原号 ' + trialId),
        hint('成员 ' + user + (owner ? ' · 发起人 ' + owner : '') + (at ? ' · ' + new Date(at).toLocaleString('zh-CN') : '')),
        revision ? hint((slot === 'draft' ? '草稿' : '在线版') + ' · ' + revision.slice(0, 8) +
          ' · 创建 ' + created + '/' + total + ' · 清理 ' + cleaned + '/' + created) : null,
        ...steps.map(s => hint((s.operation === 'write' ? '创建' : '清理') + ' · ' + s.app + ' · ' +
          results[s.status] + ' · ' + s.runId)),
        code ? hint(reasons[code] ?? '请核对原单和最新状态。') : null)
      if (phase === 'cleanup_failed') panel.append(hint('请按运行号在测试系统核对剩余记录并处理，避免再次创建。'))
      if ((!phase || phase === 'waiting_receipt') && owner === state.actor && !state.policy.paused) {
        if (entry.autoCleanup) panel.append(hint('已授权后台补查和清理。'))
        panel.append(button('按原号补查并清理', () =>
          send({ id, user, trialId, resume: true }), 'compact'))
      }
      return panel
    }
    async function send(args) {
      if (busy || (sent && !args.resume)) return
      busy = sent = controls.disabled = close.disabled = true
      for (const el of history.querySelectorAll('button')) el.disabled = true
      report.replaceChildren(hint('原号 ' + args.trialId),
        hint(args.resume ? '正在查回原回执，继续逆序清理…' : '正在查询样本、逐阶段创建、核对回执并逆序清理…'))
      report.scrollIntoView({ block: 'nearest' })
      try {
        const entry = await manageConnector({ type: 'stageWrite', confirm: true, ...args })
        report.replaceChildren(details(entry))
      } catch (error) {
        // Preserve the original ID on any uncertain delivery. Never generate a
        // fresh ID for a retry or resubmit the original test arguments.
        report.replaceChildren(details({ id: args.id, user: args.user, owner: state.actor, trialId: args.trialId }),
          hint(reasons[error.message] ?? '未确认结果。请刷新核对测试写入记录，再按原号补查。'))
      } finally {
        busy = close.disabled = false
        close.textContent = '关闭并刷新'
        report.scrollIntoView({ block: 'nearest' })
      }
    }
    if (row) {
      const { id } = row
      const slots = node('select')
      for (const slot of ['draft', 'live']) {
        const saved = row[slot]
        if (saved?.config.plan?.review?.after)
          slots.add(new Option((slot === 'draft' ? '草稿' : '在线版') + ' · ' + saved.revision.slice(0, 8), slot))
      }
      const body = box('cx-stage-body')
      controls.append(field('联调版本', slots), body)
      function render() {
        const slot = slots.value
        const { config, revision } = row[slot]
        const { plan } = config
        const user = node('select')
        for (const m of state.members.filter(m => m.active && m.role === 'member'))
          user.add(new Option(m.name + ' · ' + m.id, m.id))
        const preferred = probeMember(config)
        if (preferred) user.value = preferred.id
        const inputs = box('cx-debug-form', field('测试成员', user))
        const input = probeFields(plan, inputs, { node, field })
        const systems = box('cx-stage-sources')
        const steps = [...(plan.steps ?? (plan.before ? [plan.before] : [])), plan.request]
        const readers = new Map()
        const actions = []
        let ready = true
        function pick(title, ids, write) {
          if (demo) return
          const choices = grants.filter(g => !!g.trialWrite === write && ids.every(id => g.connectors.includes(id)))
          const select = node('select', '', new Option('请选择测试凭据', ''))
          for (const g of choices) select.add(new Option(g.alias + ' · ' + g.baseURL, g.alias))
          if (choices.length === 1) select.value = choices[0].alias
          else if (!choices.length) ready = false
          systems.append(field(title, select, choices.length ? ids.join('、') :
            '请在向导添加' + (write ? '创建与清理' : '只读') + '凭据并授权 ' + ids.join('、')))
          return select
        }
        for (const key of new Set(['primary', ...steps.map(s => s.service ?? 'primary')])) {
          const paths = steps.filter(s => (s.service ?? 'primary') === key).map(s => s.path)
          if (!demo) readers.set(key, pick((key === 'primary' ? '主系统' : '系统 ' + key.slice(-1)) + ' · 查询', [id], false))
          systems.append(hint('查询 · ' + paths.join('、')))
        }
        const after = plan.review.after
        const sequence = [after, ...(after.next ?? [])]
        for (const [index, s] of sequence.entries()) {
          const ids = [s.app, s.compensate?.app]
          const pair = ids.map(key => state.connectorVault.find(r => r.id === key)?.[slot])
          systems.append(node('strong', '', '阶段 ' + (index + 1) + ' · ' + s.app + ' → ' + (s.compensate?.app ?? '缺少清理操作')))
          if (!pair.every((r, i) => r?.config.flowOwner === id && r.config.plan?.request.method === (i ? 'DELETE' : 'POST'))) {
            systems.append(hint('需同一版本下归属于主流程的 POST 创建与 DELETE 清理操作。'))
            ready = false
            continue
          }
          const select = pick('创建与清理专用凭据', ids, true)
          pair.forEach(({ config, revision }, i) => {
            const { request, receiptPath } = config.plan
            systems.append(hint(request.method + ' ' + request.path + ' · 回执 GET ' + receiptPath))
            actions.push({ id: ids[i], revision, select })
          })
        }
        if (targetIds(plan).length !== sequence.length * 2) ready = false
        const auto = checkbox()
        auto.checked = true
        const confirm = checkbox()
        const submit = button(demo ? '演示创建与清理' : '确认测试写入并清理', () => {
          if (!ready || !confirm.checked || !user.value) return fail('请先确认测试成员、权限和操作范围。')
          if (!demo && ([...readers.values()].some(s => !s.value) || actions.some(a => !a.select.value)))
            return fail('请为各系统选择已授权的测试凭据。')
          let values
          try { values = input() } catch { return fail('请检查测试参数。') }
          send({ id, slot, revision, trialId: crypto.randomUUID(), user: user.value, input: values,
            autoCleanup: auto.checked, sources: Object.fromEntries([...readers].map(([key, el]) => [key, el.value])),
            actions: actions.map(({ id, revision, select }) => ({ id, revision, ...(select && { sourceId: select.value }) })) })
        }, 'primary')
        const unresolved = pending.some(r => r.id === id && r.phase === 'waiting_receipt')
        submit.disabled = true
        body.oninput = event => {
          if (event.target !== confirm) confirm.checked = false
          submit.disabled = !ready || !confirm.checked || !user.value || unresolved || state.policy.paused
        }
        body.replaceChildren(inputs, systems,
          hint('请为测试成员授权主应用及每个子应用。仅取首条样本，每阶段至多创建一条，按回执中的 ID 逆序删除。'),
          node('label', 'cx-repair-consent', auto, '回执暂缺时按原号自动补查并清理，不再发起新建'),
          node('label', 'cx-repair-consent', confirm, demo ? '确认使用演示数据执行创建与清理' :
            '已核对测试账号和独立环境，授权本次实际创建、查回执与逆序删除'),
          ...(!ready || unresolved ? [hint(unresolved ? '有待核对原单，请先补查并清理。' : '请补齐各阶段操作和测试凭据。')] : []),
          submit)
        report.replaceChildren()
      }
      slots.onchange = render
      render()
    }
    const previous = row ? journal.filter(r => r.id === row.id) : journal
    if (previous.length) history.append(node('strong', '', '最近的测试写入'), ...previous.map(details))
    dialog.append(box('sheet', box('cx-header', node('h2', '', title), close),
      hint(demo ? '仅使用本机演示数据。' : '仅调用独立的测试系统。若回执未确认，会暂停后续操作，保留原号。'),
      controls, report, history))
    showDialog(dialog)
  }

  return {
    history: journal.length ? button('测试写入记录' + (pending.length ? ' · ' + pending.length + ' 待处理' : ''), () => open()) : null,
    action: row => [row.draft, row.live].some(r => r?.config.plan?.review?.after)
      ? button('测试写入与清理', () => open(row), 'compact') : null,
  }
}
