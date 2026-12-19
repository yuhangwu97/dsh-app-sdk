import { hasKnowledgeAnswer } from './designer.js'

const protectedPacket = packet => packet.template?.format === 'dsh.studio/2'
const standaloneKnowledge = steps => steps.length === 1 && steps[0]?.kind === 'knowledgeAnswer' &&
  (steps[0].next === undefined || (Array.isArray(steps[0].next) && steps[0].next.length === 0))
const only = (object, fields) => Object.keys(object).every(key => fields.includes(key))
const portableKnowledge = (packet, steps) => typeof packet.sha256 === 'string' &&
  /^[a-f0-9]{64}$/.test(packet.sha256) && only(packet, ['template', 'sha256']) &&
  only(packet.template, ['format', 'name', 'steps']) && standaloneKnowledge(steps) &&
  steps[0].knowledgeRef === '' && only(steps[0], ['id', 'x', 'y', 'next', 'label', 'instruction', 'kind', 'knowledgeRef'])

export function exchange({ state, node, icon, button, admin, field, textInput, idInput, edit, offers, select }) {
  const div = (cls, ...children) => node('div', cls, ...children)
  const hint = text => node('small', '', text)
  if (!admin()) return div('panel empty', '仅企业管理员可管理私有模板。')
  const { templates, templateRecipients, studio, policy } = state
  const drafts = studio.installed.filter(app => standaloneKnowledge(app.steps) || !hasKnowledgeAnswer(app.steps))
  const protectedFlow = '受保护知识问答只支持独立单节点的私有模板。'
  const rebinding = '安装后须在新应用的画布显式选择已授权的知识来源，即使来源同名。'
  const portable = '受保护模板仅复用节点名称、回答指令和画布位置。' + rebinding
  const review = '请核对所有节点、角色任务和内嵌指令，移除敏感信息。模板不携带授权、模型配置或知识文档。'
  const entry = (label, onClick, primary = false) => {
    const result = button(label, onClick, primary ? 'primary' : 'compact')
    result.disabled = policy.paused
    return result
  }
  const inspect = value => node('pre', 'ex-code', JSON.stringify(value, null, 2))
  function choose(rows, label) {
    const input = node('select', '')
    rows.forEach(r => input.add(new Option(label(r), r.id)))
    input.required = true
    return input
  }
  function unique(base, rows) {
    let id = base
    for (let i = 2; rows.some(r => r.id === id); i++) id = base.slice(0, 58) + '-' + i
    return id
  }
  function create() {
    const app = choose(drafts, a => a.name + ' · ' + a.id)
    const id = idInput(), name = textInput(), preview = div('')
    app.onchange = () => {
      const source = drafts.find(a => a.id === app.value)
      id.value = unique(source.id, templates)
      name.value = source.name
      if (standaloneKnowledge(source.steps)) {
        const { label, instruction, x, y } = source.steps[0]
        preview.replaceChildren(hint(portable), inspect([{ kind: 'knowledgeAnswer', label, instruction, x, y, knowledgeRef: '' }]))
      } else preview.replaceChildren(inspect(source.steps))
    }
    app.onchange()
    edit('从草稿创建模板', [field('已保存的应用草稿', app), field('模板 ID', id),
      field('模板名称', name), hint(review), preview],
      () => ({ type: 'saveTemplate', app: app.value, id: id.value, name: name.value }), '创建模板')
  }
  function receive(packet, from) {
    const id = idInput()
    const file = node('input', '')
    file.type = 'file'
    file.required = true
    file.accept = '.json,application/json'
    const preview = div('')
    function display(data) {
      const steps = data.template?.steps ?? data.steps
      const protectedFormat = protectedPacket(data)
      if (protectedFormat ? !portableKnowledge(data, steps) : hasKnowledgeAnswer(steps)) {
        packet = null
        preview.replaceChildren(hint('请让发送方通过私有市场重新导出受保护模板。受保护模板须为 dsh.studio/2，且知识来源为空。'))
        return
      }
      packet = data
      id.value = unique(data.sha256 ? 'app-' + data.sha256.slice(0, 8) : data.id, templates)
      preview.replaceChildren(hint(data.sha256 ? '请与发送方核对摘要，校验值不能证明来源。' : '画布草稿没有校验摘要，请核对来源。'))
      if (protectedFormat) preview.append(hint(portable))
      preview.append(inspect(data))
    }
    if (packet) display(packet)
    let selection = 0
    file.onchange = async () => {
      const current = ++selection
      packet = null
      preview.replaceChildren()
      const source = file.files[0]
      if (!source) return
      try {
        if (source.size > 60000) throw Error()
        const data = JSON.parse(await source.text())
        if (current !== selection) return
        if (!Array.isArray(data?.template?.steps ?? data?.steps) ||
          !(typeof data?.sha256 === 'string' || typeof data?.id === 'string')) throw Error()
        display(data)
      } catch {
        if (current === selection) preview.replaceChildren(hint('请选择有效模板或画布导出的 JSON 文件，最多 60,000 字节。'))
      }
    }
    edit(from ? '收录共享模板' : '导入模板', [from ? hint('来自企业 ' + from) : field('模板或画布 JSON', file),
      field('本企业模板 ID', id), hint(review), preview], () => {
      if (!packet) throw Error('请读取有效模板。')
      if (templates.some(t => t.id === id.value)) throw Error('模板 ID 已存在。')
      return { type: 'importTemplate', id: id.value, packet }
    }, '收录到私有市场')
  }
  function install(row) {
    const id = idInput()
    id.value = unique(row.id, state.apps)
    const name = textInput(row.packet.template.name)
    edit('安装为应用草稿', [field('应用 ID', id), field('应用名称', name),
      hint(protectedPacket(row.packet) ? '初始预算为 0。' + rebinding + ' 请配置本应用的模型路由和预算，再进行试运行与发布。' :
        '初始预算为 0。请在本企业重新核对插件、检索来源与预算，再从画布发布。'), inspect(row.packet.template.steps)],
      () => ({ type: 'installTemplate', id: id.value, name: name.value, template: row.id, budget: 0 }), '安装草稿')
  }
  function download(row) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(row.packet)], { type: 'application/json' }))
    const a = node('a', '')
    a.href = url
    a.download = row.id + '.dsh.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  function distribute(row, recipient) {
    const targets = templateRecipients.filter(id => !row.shared.includes(id))
    const target = choose(targets.map(id => ({ id })), t => t.id)
    const enabled = !recipient
    edit(enabled ? '定向分发模板' : '撤回模板', [
      enabled ? field('接收企业 ID', target) : hint('接收企业 · ' + recipient),
      node('strong', '', row.packet.template.name),
      hint(enabled ? review + ' 接收方管理员可查看和保存完整副本。' : '撤回会停止展示。对方已经收录或下载的副本会保留。'),
      enabled && protectedPacket(row.packet) ? hint(portable) : null,
      inspect(row.packet.template.steps),
    ], () => ({ type: 'shareTemplate', id: row.id, recipient: recipient || target.value, enabled }), enabled ? '确认分发' : '确认撤回')
  }
  function card(row) {
    const { template, sha256 } = row.packet
    const actions = div('ex-actions')
    if (row.from) actions.append(entry('收录模板', () => receive(row.packet, row.from), true))
    else {
      actions.append(entry('安装草稿', () => install(row), true), button('导出 JSON', () => download(row), 'compact'))
      if (templateRecipients.some(t => !row.shared.includes(t))) actions.append(entry('分发', () => distribute(row)))
      actions.append(button('移除', () => edit('移除私有模板', [
        node('p', '', '将移除「' + template.name + '」并停止分发。已安装的应用和已收录的副本不受影响。'),
      ], () => ({ type: 'removeTemplate', id: row.id }), '确认移除'), 'plain'))
    }
    const plugins = template.steps.filter(s => s.kind === 'plugin').map(s => s.plugin)
    return node('article', 'panel ex-card',
      div('ex-head', div('ex-icon', icon('exchange')), div('', hint(row.from ? '来自企业 · ' + row.from : '私有模板 · ' + row.id),
        node('h2', '', template.name))),
      hint(protectedPacket(row.packet) ? '受保护知识问答 · 安装后须绑定知识来源' :
        template.steps.length + ' 个节点 · ' + (plugins.length ? '依赖 ' + [...new Set(plugins)].join('、') : '无需插件')),
      div('ex-path', ...template.steps.map(step => node('span', '', step.label))),
      node('details', '', node('summary', '', '检查编排与摘要'), node('code', '', 'SHA-256 ' + sha256), inspect(template.steps)),
      row.shared?.length ? div('ex-actions', ...row.shared.map(t => button('撤回 · ' + t, () => distribute(row, t), 'compact'))) : null, actions)
  }
  const createButton = entry('从草稿创建', create, true)
  if (!drafts.length) {
    createButton.disabled = true
    if (studio.installed.length) createButton.title = protectedFlow
  }
  const find = node('input', '')
  find.type = 'search'
  find.placeholder = '搜索名称或模板 ID'
  find.setAttribute('aria-label', find.placeholder)
  const list = div('ex-grid')
  const own = button('企业模板 · ' + templates.length, () => show(false))
  const inbox = button('其他企业共享', () => show(true))
  let incoming = false, rows = templates
  function render() {
    const term = find.value.toLowerCase().trim()
    const matches = rows.filter(r => [r.id, r.from, r.packet.template.name].join(' ').toLowerCase().includes(term))
    list.replaceChildren(...matches.map(card))
    if (!matches.length) list.append(div('panel empty', term ? '没有匹配模板' : incoming ?
      '暂无共享模板。发送方需在服务端配置接收企业，再由管理员定向分发。' :
      '可导入 JSON，或先到应用市场安装应用、保存编排，再从草稿创建模板。'))
  }
  async function show(remote) {
    incoming = remote
    own.setAttribute('aria-pressed', String(!remote))
    inbox.setAttribute('aria-pressed', String(remote))
    find.value = ''
    if (!remote) { rows = templates; render(); return }
    rows = []
    list.replaceChildren(hint('正在读取共享模板…'))
    try {
      const result = await offers({})
      if (incoming) { rows = result.incoming; render() }
    } catch (error) { if (incoming) list.replaceChildren(hint(error.message)) }
  }
  find.oninput = render
  show(false)
  return div('ex-root', div('ex-toolbar', div('ex-tabs', own, inbox), find,
    div('ex-actions', entry('导入 JSON', () => receive()), createButton)), list)
}
