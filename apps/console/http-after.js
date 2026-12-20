import { upstreamFields } from './http-canvas.js'

// Only an existing standalone write may receive values. The connector of that
// app owns the endpoint, credentials, principal, fixed values and receipt path.
const aliases = step => upstreamFields([step]).map(output => output.alias)
const caption = app => app.method + ' · ' + app.name + '（' + app.app + '）'

export function validateAfter(after, request, apps) {
  if (!after) return
  if (after.levels !== undefined && ![1, 2, 3].includes(after.levels)) throw Error('请选择 1 到 3 级审批。')
  if (after.autoResume !== undefined && typeof after.autoResume !== 'boolean') throw Error('请选择有效的恢复方式。')
  if (after.next !== undefined && (!Array.isArray(after.next) || !after.next.length || after.next.length > 2))
    throw Error('审批后支持 1 到 3 个写入阶段。')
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
  let source = aliases(request)
  for (const [index, stage] of [after, ...(after.next ?? [])].entries()) {
    const name = '第 ' + (index + 1) + ' 阶段'
    const write = verify(stage, source, name + '写入')
    if (index && !stage.bindings.length) throw Error(name + '须至少绑定一项上一阶段的回执字段。')
    source = write.outputs
    if (stage.compensate) {
      const undo = verify(stage.compensate, source, name + '补偿')
      if (undo.app === write.app || (write.connector && undo.connector === write.connector))
        throw Error(name + '的补偿须使用不同的写入连接器。')
    }
  }
}

export function afterEditor({ element, box, label, note, button, select, apps, changed }) {
  const panel = box('hd-stack hd-after')
  let owner, last
  const find = app => apps.find(item => item.app === app)
  const controls = new Map()
  function focus(type, index = 0) {
    const control = controls.get(type + index)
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
    controls.clear()
    const after = review.after
    const stages = [after, ...(after?.next ?? [])]
    function section(index, primary, available) {
      const stage = stages[index]
      const write = find(stage?.app)
      const action = primary ? stage : stage?.compensate
      const type = primary ? 'after' : 'compensate'
      const target = find(action?.app)
      const name = '第 ' + (index + 1) + ' 阶段' + (primary ? '写入' : '补偿')
      const prompt = index ? '请选择写操作' : after ? '仅记录审批决定，移除所有阶段' : '只记录审批决定'
      const options = new Map([['', primary ? prompt : '不补偿，保留本阶段成功的写入']])
      for (const app of apps) {
        if (primary && index && !app.fields.length) continue
        if (!primary && (app.app === stage.app || (write?.connector && app.connector === write.connector))) continue
        options.set(app.app, caption(app))
      }
      const selected = action?.app ?? ''
      const stale = !options.has(selected)
      if (stale) options.set(selected, selected + '（当前不可用）')
      const picker = select(name, selected, Object.fromEntries(options), app => {
        const next = find(app)
        const operation = next && { app, bindings: next.fields
          .filter(f => f.required && available.includes(f.name))
          .map(f => ({ param: f.name, field: f.name })) }
        if (!primary) {
          if (next) stage.compensate = operation
          else delete stage.compensate
        } else if (!next) {
          if (!index) delete review.after
        } else {
          // Replacing a stage invalidates its compensation and the next
          // stage's source, even if a new receipt uses identical aliases.
          if (stage) {
            delete stage.compensate
            Object.assign(stage, operation)
          } else review.after = operation
          if (stages[index + 1]) stages[index + 1].bindings = []
        }
        changed()
        focus(type, index)
      })
      controls.set(type + index, picker)
      if (primary && index) picker.querySelector('option[value=""]').disabled = true
      if (!primary && !write) picker.disabled = true
      if (stale) picker.selectedOptions[0].disabled = true
      if (stale || action && !selected) picker.setAttribute('aria-invalid', 'true')
      const content = box('hd-stack hd-after-step', label(name, picker))
      if (!action) {
        content.append(note(!primary && !write ? '请先选择本阶段的写入应用。' : options.size === 1
          ? '请先配置并发布带回执查询的独立写操作。'
          : primary ? '选用写操作后，须由管理员终审。' : '明确失败时，可用本阶段的成功回执撤销写入。'))
        return content
      }
      if (!target || stale) {
        content.append(note('请重新选择已发布的应用，或移除此阶段。'))
        return content
      }
      const bindings = action.bindings
      const source = !primary ? '本阶段回执' : index ? '第 ' + index + ' 阶段回执' : '末步查询结果'
      const reset = button('清除映射', () => {
        action.bindings = []
        changed()
        focus(type, index)
      }, 'hd-action')
      if (target.fields.length || bindings.length) {
        content.append(box('hd-row', element('strong', '', source + ' → 参数'),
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
            controls.get(type + index)?.closest('.hd-after-step')
              ?.querySelectorAll('.hd-binding select')[target.fields.indexOf(field)]?.focus({ preventScroll: true })
          })
        if (lost) binding.selectedOptions[0].disabled = true
        if (lost || (!current && field.required)) binding.setAttribute('aria-invalid', 'true')
        content.append(box('hd-binding', binding, element('span', 'hd-direction', '→'),
          element('code', '', field.name + ' · ' + field.type + (field.required ? ' · 必填' : ' · 选填'))))
      }
      return content
    }

    if (!after) {
      panel.replaceChildren(section(0, true, outputs))
      return
    }
    const levels = select('审批级数', String(after.levels ?? 1), {
      1: '一级 · 管理员终审', 2: '二级 · 初审 → 管理员终审', 3: '三级 · 初审 → 复审 → 管理员终审',
    }, value => {
      after.levels = Number(value)
      changed()
      focus('levels')
    })
    const resume = select('中断恢复', after.autoResume ? 'auto' : 'manual', {
      manual: '由原终审管理员核对并继续', auto: '自动查回原单并继续，耗尽后转人工',
    }, value => {
      after.autoResume = value === 'auto'
      changed()
      focus('resume')
    })
    controls.set('levels0', levels)
    controls.set('resume0', resume)
    panel.replaceChildren(box('hd-stage-policy', label('审批级数', levels), label('中断恢复', resume)),
      note('各级由不同人员批准，管理员终审后逐阶段写入，每批最多 10 条。' +
        (after.autoResume ? '恢复时重新核对审批、版本与权限，不重发结果未明的写入。' : '中断后请从审批收件箱核对原单。')))
    for (const [i, stage] of stages.entries()) {
      const prior = i ? find(stages[i - 1].app)?.outputs ?? [] : outputs
      const remove = i ? button('移除第 ' + (i + 1) + ' 阶段', () => {
        after.next.splice(i - 1, 1)
        if (!after.next.length) delete after.next
        if (stages[i + 1]) stages[i + 1].bindings = []
        changed()
        focus('after', stages[i + 1] ? i : i - 1)
      }, 'hd-action hd-remove-step') : null
      panel.append(box('hd-row hd-stage-head',
        element('strong', '', '阶段 ' + (i + 1)),
        note(i ? '取上阶段同一条记录的成功回执，至少映射一个字段' : '取通过审批的查询结果'),
        remove), box('hd-after-pair',
        section(i, true, prior), section(i, false, find(stage.app)?.outputs ?? [])))
    }
    if (stages.length < 3) {
      const add = button('＋ 添加写入阶段', () => {
        after.next ??= []
        after.next.push({ app: '', bindings: [] })
        changed()
        focus('after', stages.length)
      }, 'hd-action')
      add.disabled = !find(stages.at(-1).app)
      panel.append(box('hd-row', note('最多 3 个阶段。新增阶段预选同名必填字段，请核对含义。'), add))
    }
    panel.append(note('明确失败后，按执行的相反顺序补偿已成功的操作。未配置补偿的写入将保留。调试与核验不会写入。'))
  }
  return { panel, draw, focus }
}
