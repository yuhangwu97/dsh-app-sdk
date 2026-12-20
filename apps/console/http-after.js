import { upstreamFields } from './http-canvas.js'

// Only an existing standalone write may receive values. The connector of that
// app owns the endpoint, credentials, principal, fixed values and receipt path.
const aliases = step => upstreamFields([step]).map(output => output.alias)
const caption = app => app.method + ' · ' + app.name + '（' + app.app + '）'

export function validateAfter(after, request, apps) {
  if (!after) return
  function verify(action, available, name) {
    const app = apps.find(item => item.app === action.app)
    if (!app) throw Error('请为' + name + '选择已发布的写操作应用。')
    const bound = new Set()
    if (!Array.isArray(action.bindings) || action.bindings.length > 16)
      throw Error(name + '最多映射 16 个业务参数。')
    for (const { param, field } of action.bindings) {
      if (!app.fields.some(f => f.name === param) || bound.has(param))
        throw Error(name + '的参数已变更或重复，请重新绑定。')
      if (!field || !available.includes(field)) throw Error('请重新选择' + name + '参数 ' + param + ' 的来源。')
      bound.add(param)
    }
    const missing = app.fields.find(f => f.required && !bound.has(f.name))
    if (missing) throw Error('请为' + name + '的必填参数 ' + missing.name + ' 选择来源。')
    return app
  }
  const write = verify(after, aliases(request), '审批后写入')
  if (after.compensate) {
    const undo = verify(after.compensate, write.outputs, '失败补偿')
    if (undo.app === write.app || (write.connector && undo.connector === write.connector))
      throw Error('补偿操作须使用不同的写入连接器。')
  }
}

export function afterEditor({ element, box, label, note, button, select, apps, changed }) {
  const panel = box('hd-stack hd-after')
  let owner, last
  const find = app => apps.find(item => item.app === app)
  const controls = {}
  function focus(type) {
    const control = controls[type]
    if (!control) return
    control.focus({ preventScroll: true })
    control.scrollIntoView({ block: 'nearest' })
  }

  function draw(review, request) {
    const outputs = aliases(request)
    const key = JSON.stringify([review.after, outputs])
    if (owner === review && last === key) return
    owner = review
    last = key
    const after = review.after
    const write = find(after?.app)
    const compensation = after?.compensate
    function section(type, action, available) {
      const primary = type === 'after'
      const target = find(action?.app)
      const name = primary ? '审批后执行' : '失败补偿'
      const options = new Map([['', primary ? '只记录审批决定' : '不补偿，保留已完成的写入']])
      for (const app of apps) {
        if (!primary && (app.app === after.app || (write?.connector && app.connector === write.connector))) continue
        options.set(app.app, caption(app))
      }
      const selected = action ? action.app || '?' : ''
      const stale = !options.has(selected)
      if (stale) options.set(selected, action.app ? action.app + '（当前不可用）' : '末步已改变，请重新选择')
      const picker = select(name, selected, Object.fromEntries(options), app => {
        const next = find(app)
        // Changing the write invalidates its receipt mappings, even when
        // the replacement happens to expose identical aliases.
        const host = primary ? review : after
        if (!next) delete host[type]
        else host[type] = { app, bindings: next.fields
          .filter(f => f.required && available.includes(f.name))
          .map(f => ({ param: f.name, field: f.name })) }
        changed()
        focus(type)
      })
      controls[type] = picker
      if (stale) {
        picker.selectedOptions[0].disabled = true
        picker.setAttribute('aria-invalid', 'true')
      }
      const content = box('hd-stack hd-after-step', label(name, picker))
      if (!action) {
        content.append(note(options.size === 1
          ? '暂无可选应用。请先配置独立写操作和回执查询，批准并发布应用后再打开本页。'
          : primary ? '选用已发布的写操作应用后，须由管理员批准。' : '可选择另一个写操作应用，逆序补偿已确认成功的记录。'))
        return content
      }
      if (!target || stale) {
        content.append(note('请更换应用或明确移除此操作。'))
        return content
      }
      const bindings = action.bindings
      const source = primary ? '末步查询结果' : '写入成功回执'
      const reset = button('清除映射', () => {
        action.bindings = []
        changed()
        focus(type)
      }, 'hd-action')
      if (target.fields.length || bindings.length) {
        content.append(box('hd-row', element('strong', '', source + ' → ' + name + '参数'),
          note('已绑定 ' + bindings.length + ' 项'), bindings.length ? reset : null))
      }
      if (!target.fields.length) content.append(note('此操作无需额外输入。'))
      for (const field of target.fields) {
        const current = bindings.find(b => b.param === field.name)
        const items = new Map([['', field.required ? '请选择' + source : '不传此项']])
        for (const output of available) items.set(output, output)
        const lost = current && !items.has(current.field)
        if (lost) items.set(current.field, current.field + '（来源已失效）')
        const binding = select(name + '参数 ' + field.name + ' 的来源', current?.field ?? '',
          Object.fromEntries(items), value => {
            action.bindings = bindings.filter(b => b.param !== field.name)
            if (value) action.bindings.push({ param: field.name, field: value })
            changed()
            panel.querySelectorAll('.hd-after-step')[primary ? 0 : 1]
              ?.querySelectorAll('.hd-binding select')[target.fields.indexOf(field)]?.focus({ preventScroll: true })
          })
        if (lost) binding.selectedOptions[0].disabled = true
        if (lost || (!current && field.required)) binding.setAttribute('aria-invalid', 'true')
        content.append(box('hd-binding', binding, element('span', 'hd-direction', '→'),
          element('code', '', field.name + ' · ' + field.type + (field.required ? ' · 必填' : ' · 选填'))))
      }
      if (target.fields.length) content.append(note('首次选择应用时预选同名必填字段，请核对类型和含义。'))
      return content
    }

    const main = section('after', after, outputs)
    if (!after) panel.replaceChildren(main)
    else {
      const undo = section('compensate', compensation, write?.outputs ?? [])
      panel.replaceChildren(box('hd-after-pair', main, undo),
        note('管理员批准后按查询结果逐条写入，每批最多 10 条。明确失败时停止后续写入。' +
          (compensation ? '已成功的记录按相反顺序执行补偿。' : '') +
          '回执不明时先核对原单，不重发写入。调试、核验不执行写入或补偿。'))
    }
  }
  return { panel, draw, focus }
}
