import { inferAuth } from './http-auth.js'
import { discoverWrites } from './http-discovery.js'
import { reader } from './http-import.js'
import { operationService } from './http-planner.js'
import { compileDocuments, documentError, maxSources, readUpload } from './http-sources.js'

// Match the server's httpResponseEnvelopes. This only proposes an edit. Full
// verification must still check the actual returned data and member scope.
const envelopes = ['data', 'data.records', 'data.items', 'data.rows', 'items', 'records', 'rows', 'result', 'payload']
const stepsOf = plan => [...(plan.steps ?? (plan.before ? [plan.before] : [])), plan.request]
const slot = p => p.in + '.' + (p.in === 'header' ? p.name.toLowerCase() : p.name)

function soleEnvelope(doc, next, previous) {
  const op = doc.paths[next.path].get
  const code = ['200', '201', '202'].find(key => op.responses?.[key])
  if (!code) return false
  const resolve = reader(doc)
  const root = resolve(resolve(op.responses[code]).content['application/json'].schema)
  const present = envelopes.filter(path => {
    let schema = root
    for (const segment of path.split('.')) {
      if (!Object.hasOwn(schema.properties ?? {}, segment)) return false
      schema = resolve(schema.properties[segment])
    }
    return true
  })
  return !present.includes(previous) && present.includes(next.responsePath) &&
    present.every(p => p === next.responsePath || next.responsePath.startsWith(p + '.'))
}

function compare(step, service, operation, doc, write, receiptPath, issuers) {
  const next = operation.step
  const issues = [], notes = []
  const proposed = write?.auth ?? inferAuth(doc, [next], service.baseURL, issuers)
  const auth = proposed.selection
  const kind = service.profile?.kind ?? service.authHeader?.toLowerCase() ?? 'bearer'
  if (auth?.kind !== kind || (kind === 'oauth2' && (auth.path !== service.profile.path ||
      auth.scope.split(' ').some(scope => scope && !service.profile.scope?.split(' ').includes(scope)))))
    issues.push('认证方式、令牌地址或授权范围需核对 · ' + proposed.label)
  for (const param of step.params) {
    const key = slot(param)
    const match = next.params.find(p => slot(p) === key)
    if (!match) issues.push('文档未声明原参数 ' + key)
    else if (param.type !== match.type || (!param.required && match.required))
      issues.push('类型或必填要求变化 · ' + key + ' → ' + match.type + (match.required ? ' 必填' : ''))
  }
  for (const param of next.params) {
    if (step.params.some(p => slot(param) === slot(p))) continue
    if (param.required) issues.push('新增必填参数 ' + slot(param))
    else notes.push('未使用的可选参数 ' + slot(param))
  }
  if (step.list !== next.list) issues.push('列表与单条记录的结构发生变化')
  if (Object.entries(step.owner).some(([key, name]) => name !== next.owner[key]))
    issues.push('企业、员工归属或单号字段不一致')
  const missing = step.outputs.filter(o => !operation.fields.includes(o.field))
  if (missing.length) issues.push('缺失或无法读取的输出字段 · ' + missing.map(o => o.field).join('、'))
  if (write) {
    issues.push(...write.issues)
    if (receiptPath !== write.plan.receiptPath)
      issues.push('回执路径 · ' + receiptPath + ' → ' + (write.plan.receiptPath || '无法唯一匹配'))
  }
  if (step.responsePath !== next.responsePath) {
    const change = '响应层级 · ' + (step.responsePath || '根节点') + ' → ' + (next.responsePath || '根节点')
    if (next.method !== 'GET' || step.when?.otherwise || !envelopes.includes(step.responsePath) ||
        !soleEnvelope(doc, next, step.responsePath) || operation.warnings.length) issues.push(change + '，请人工核对')
    else notes.unshift(change)
  }
  return { issues, notes }
}

function differences(config, catalog, state) {
  const { operations, provenance, warnings } = catalog
  const writes = discoverWrites({ ...catalog, state })
  const plan = structuredClone(config.plan)
  const steps = stepsOf(plan)
  const changes = []
  let first = -1
  for (const [index, step] of steps.entries()) {
    const service = step.service ? config.services.find(s => s.id === step.service) : config
    const base = service.baseURL.replace(/\/$/, '')
    const sameService = operations.filter(op => operationService(op) === base)
    const matches = sameService.filter(op => op.step.method === step.method && op.step.path === step.path)
    const label = step.method + ' ' + base + step.path
    if (matches.length !== 1) {
      const related = operations.some(op => op.step.path === step.path)
      const skip = !sameService.length && !related
      changes.push({ label, skip, notes: [], issues: skip ? [] : [
        matches.length ? '同地址存在多个匹配，请核对文档' :
          !sameService.length ? '相同路径的系统地址发生变化或未声明' : '该系统文档中缺少原方法或路径',
      ] })
      continue
    }
    const [op] = matches
    const { doc, sources } = provenance.get(op)
    const write = writes.find(item => item.operation === op)
    const result = compare(step, service, op, doc, write, plan.receiptPath, state.connectorIssuers)
    changes.push({ label, source: sources.map(s => s.name).join('、'), ...result })
    if (step.method === 'GET' && !result.issues.length && step.responsePath !== op.step.responsePath) {
      if (first < 0) first = index
      step.responsePath = op.step.responsePath
    }
  }
  return { changes, warnings, plan, first }
}

export function reviewChanges({ row, state, node, button, field, showDialog, designConnector, editPlan }) {
  const { config, revision } = row.live
  const box = (cls, ...children) => node('div', cls, ...children)
  const hint = text => node('small', '', text)
  const title = '核对新版文档'
  const dialog = node('dialog', 'cx-designer ha')
  dialog.setAttribute('aria-label', title)
  const close = button('关闭', () => dialog.close(), 'compact')
  const files = Object.assign(node('input'), { type: 'file', multiple: true, accept: '.docx,.pdf,.md,.txt,.json,.yaml,.yml' })
  const source = Object.assign(node('textarea'), { rows: 3, spellcheck: false,
    placeholder: '粘贴接口文档，保留 HTTPS 地址、认证声明、参数和响应结构。' })
  const result = box('')
  const status = hint('')
  status.setAttribute('role', 'status')
  const scan = button('核对变更', inspect, 'primary')
  const controls = node('fieldset', 'cx-live-controls ha-source',
    field('新版接口文档', files, '可多选，合计最多 ' + maxSources + ' 份。仅 Word 和 PDF 需送至当前宿主提取正文。'),
    field('或粘贴新版正文', source),
    box('ha-line', status, scan))
  const reset = () => { status.textContent = ''; result.replaceChildren() }
  files.onchange = source.oninput = reset

  async function inspect() {
    if (controls.disabled) return
    reset()
    const items = []
    try {
      const text = source.value.trim()
      if (text) items.push({ name: '粘贴正文', text })
      const count = files.files.length + items.length
      if (!count || count > maxSources) throw Error('请选择或粘贴 1 至 ' + maxSources + ' 份新版文档。')
      controls.disabled = true
      status.textContent = '正在核对参数、响应及回执…'
      for (const file of files.files) {
        if (!dialog.open) return
        items.push({ name: file.name, ...await readUpload(file, designConnector) })
      }
      if (!dialog.open) return
      const catalog = await compileDocuments(items)
      if (!dialog.open) return
      const { changes, warnings, plan, first } = differences(config, catalog, state)
      const covered = changes.filter(c => !c.skip).length
      const blocked = changes.some(c => c.issues.length) || warnings.length > 0
      status.textContent = '已核对 ' + covered + ' / ' + changes.length + ' 步'
      result.append(box('ha-info', node('strong', '', !covered ? '未覆盖当前系统，请核对服务地址' :
        blocked ? '存在需要人工核对的变化' : first >= 0 ? '可预览新的响应层级' : '已覆盖步骤未发现映射冲突')),
        box('ha-steps', ...changes.map(({ label, source, skip, issues, notes }, i) =>
          box('ha-step', node('strong', '', String(i + 1).padStart(2, '0')),
            box('', node('code', '', label), source && hint('来源 · ' + source),
              ...issues.map(s => node('small', 'ha-error', s)), ...notes.map(hint)),
            hint(skip ? '未覆盖' : issues.length ? '需核对' : notes.length ? '有差异' : '一致')))))
      if (warnings.length) result.append(box('ha-notes', ...warnings.map(hint)))
      if (row.draft) result.append(box('ha-notes', '已有未发布草稿，本次仅展示差异。请先处理已有草稿。'))
      if (!blocked && !row.draft && first >= 0) {
        result.append(box('ha-footer', hint('只更新匹配步骤的响应层级，保存后需核验完整流程。'),
          button('在设计器中核对修复', () => { dialog.close(); editPlan(plan, first) }, 'primary')))
      }
    } catch (error) {
      status.textContent = items.find(d => d.error)?.error ?? documentError(error)
    } finally { controls.disabled = false }
  }
  dialog.append(box('sheet', box('ha-line', node('h2', '', title), close),
    hint(config.name + ' · 已发布版本 ' + revision),
    hint('对比当前连接器的服务地址、认证、参数、归属及输出字段。写入与补偿请分别在对应连接器核对回执。不会请求业务接口或修改线上配置。'),
    controls, result))
  showDialog(dialog)
}
