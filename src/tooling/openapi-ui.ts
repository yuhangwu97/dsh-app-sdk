import { AppError } from '../contracts/errors.js'
import { cardKey } from '../gateway/app-events.js'

/** Only the explicit projection crosses into client code. Never ship the spec or server module. */
export function generateUI(fields: Record<string, string[]>) {
  for (const [id, keys] of Object.entries(fields)) {
    if (!cardKey(id) || !keys.length || !keys.every(cardKey) || keys.length > 16)
      throw new AppError('INVALID_INPUT', '--ui requires a card-compatible operation ID and 1–16 card fields')
  }

  const code = `// Generated from selected GET fields. The host owns rendering, authorization and writes.
export const fields = Object.freeze({
${Object.entries(fields).map(([id, keys]) => '  ' + JSON.stringify(id) + ': Object.freeze(' + JSON.stringify(keys) + '),').join('\n')}
})

function project(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const row = {}
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) return
    const v = value[key]
    if (v !== null && typeof v !== 'boolean' && !Number.isFinite(v) &&
        !(typeof v === 'string' && v.length <= 1024)) return
    row[key] = v
  }
  return Object.freeze(row)
}

function createUI(h, { labels = {}, actions = {} } = {}) {
  const components = Object.create(null)
  const tables = Object.create(null)
  const forms = Object.create(null)
  const label = key => Object.hasOwn(labels, key) ? String(labels[key]) : key
  const show = value => value === null ? '—' : String(value)

  for (const [id, keys] of Object.entries(fields)) {
    const action = Object.hasOwn(actions, id) ? actions[id] : undefined
    function controls(row) {
      if (!action) return null
      if (typeof action === 'function') return action(row)
      if (typeof action.onConfirm !== 'function') return null
      // A local confirmation starts a request. It does not authorize or approve it.
      async function submit(event) {
        const button = event.currentTarget
        if (button.disabled) return
        button.disabled = true
        const status = button.nextElementSibling
        try {
          const result = await action.onConfirm(row)
          if (result === false) throw new Error('Request declined')
          status.textContent = action.sent ?? '已提交'
        } catch {
          status.textContent = action.unknown ?? '请先核对提交状态'
        }
      }
      return h('details', { key: JSON.stringify(row), 'data-confirm': id },
        h('summary', {}, action.label),
        h('button', { type: 'button', onClick: submit }, action.confirm),
        h('small', { role: 'status' }))
    }
    function details(row) {
      return h('dl', {}, ...keys.flatMap(key => [
        h('dt', { key: 'label-' + key }, label(key)),
        h('dd', { key: 'value-' + key }, show(row[key])),
      ]))
    }
    components[id] = ({ tool, data }) => {
      const row = tool === id && project(data, keys)
      return row ? h('article', { 'data-card': id }, details(row), controls(row)) : null
    }
    forms[id] = ({ data }) => {
      const row = project(data, keys)
      return row && action ? h('fieldset', { 'data-confirmation': id }, details(row), controls(row)) : null
    }
    tables[id] = ({ rows }) => {
      if (!Array.isArray(rows)) return null
      const values = rows.map(row => project(row, keys))
      if (!values.every(Boolean)) return null
      return h('table', { 'data-table': id },
        h('thead', {}, h('tr', {},
          ...keys.map(key => h('th', { key, scope: 'col' }, label(key))),
          action ? h('th', { scope: 'col' }, label('actions')) : null)),
        h('tbody', {}, ...values.map((row, i) =>
          h('tr', { key: JSON.stringify([i, row]) },
            ...keys.map(key => h('td', { key }, show(row[key]))),
            action ? h('td', {}, controls(row)) : null))))
    }
  }
  return { components, tables, forms }
}

export function createReactUI(React, options) {
  return createUI(React.createElement, options)
}

export function createVueUI(Vue, options) {
  return createUI((tag, attrs, ...children) => Vue.h(tag, attrs, children), options)
}
`
  const types = `export declare const fields: {
${Object.entries(fields).map(([id, keys]) => '  readonly ' + JSON.stringify(id) + ': readonly ' + JSON.stringify(keys)).join('\n')}
}
export type OperationId = keyof typeof fields
type Column<K extends OperationId> = (typeof fields)[K][number]
type Scalar = string | number | boolean | null
export type Row<K extends OperationId> = Readonly<Record<Column<K>, Scalar>>
export interface UIOptions<Node> {
  labels?: Partial<Record<Column<OperationId> | 'actions', string>>
  actions?: {
    [K in OperationId]?: ((row: Row<K>) => Node | null) | {
      label: string
      confirm: string
      sent?: string
      unknown?: string
      onConfirm(row: Row<K>): unknown
    }
  }
}
export interface UI<Node> {
  components: Record<OperationId, (card: { tool: string; data: Readonly<Record<string, Scalar>> }) => Node | null>
  tables: { [K in OperationId]: (props: { rows: readonly Row<K>[] }) => Node | null }
  forms: { [K in OperationId]: (props: { data: Row<K> }) => Node | null }
}
type Props = Record<string, unknown>
type Child<Node> = string | NoInfer<Node> | null
export declare function createReactUI<Node>(
  React: { createElement(tag: string, props: Props, ...children: Child<Node>[]): Node },
  options?: UIOptions<Node>,
): UI<Node>
export declare function createVueUI<Node>(
  Vue: { h(tag: string, props: Props, children: Child<Node>[]): Node },
  options?: UIOptions<Node>,
): UI<Node>
`
  return { code, types }
}
