// Dependency indexes remain stable while a node is being renamed.
export const limit = 12
export function sampleFlow(t) {
  return {
    input: t('退货', 'Return'),
    concurrency: 2,
    nodes: [
      { name: 'request', kind: 'merge', value: '', deps: [] },
      {
        name: 'policy',
        kind: 'lookup',
        value: t(
          '未拆封商品签收后 7 天内可申请退货。\n换货请提供订单号。',
          'Return an unopened item within 7 days of delivery.\nInclude the order number for an exchange.',
        ),
        deps: [0],
      },
      {
        name: 'route',
        kind: 'match',
        value: t('退货', 'Return'),
        yes: t('转交售后组', 'Send to returns'),
        no: t('转交客服组', 'Send to support'),
        deps: [0],
      },
      { name: 'brief', kind: 'merge', value: t('工单摘要', 'Ticket summary'), deps: [1, 2] },
    ],
  }
}

// Validate before running, exporting or accepting a local project file.
export function plan(graph) {
  const { input, concurrency, nodes } = graph
  const text = (str, size = 2000) => typeof str === 'string' && str.length <= size
  if (!text(input, 256) || !input.trim() || /[\r\n]/.test(input)) throw Error('input')
  if (
    !Number.isInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > 4 ||
    !Array.isArray(nodes) ||
    !nodes.length ||
    nodes.length > limit
  )
    throw Error('graph')
  const only = (obj, keys) => Object.keys(obj).every((key) => keys.includes(key))
  if (
    !only(graph, ['input', 'concurrency', 'nodes']) ||
    nodes.some((node) => !only(node, ['name', 'kind', 'value', 'yes', 'no', 'deps']))
  )
    throw Error('graph')
  const names = new Set()
  for (const { name, kind, value, yes, no, deps } of nodes) {
    if (!text(name, 32) || !/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(name) || names.has(name)) throw Error('name')
    names.add(name)
    if (
      !['merge', 'lookup', 'match'].includes(kind) ||
      !text(value) ||
      (kind !== 'merge' && !value.trim()) ||
      (kind !== 'match' && (yes !== undefined || no !== undefined)) ||
      (kind === 'match' && (!text(yes, 256) || !yes.trim() || !text(no, 256) || !no.trim()))
    )
      throw Error('settings')
    if (
      !Array.isArray(deps) ||
      new Set(deps).size !== deps.length ||
      deps.some((i) => !Number.isInteger(i) || i < 0 || i >= nodes.length)
    )
      throw Error('graph')
  }
  const order = []
  const levels = []
  while (order.length < nodes.length) {
    const ready = nodes
      .map((node, i) => i)
      .filter((i) => !order.includes(i) && nodes[i].deps.every((j) => order.includes(j)))
    if (!ready.length) throw Error('cycle')
    order.push(...ready)
    levels.push(ready)
  }
  return { order, levels }
}

// The very same operations are embedded in the exported project. The graph
// only provides validated data. Neither the browser nor the project evaluates it.
export function step(spec, textKnowledge) {
  return async ({ input, deps, principal }) => {
    const values = Object.values(deps)
    const query = values.length ? values.join('\n') : input
    if (spec.kind === 'merge') {
      const merged = [spec.value, query].filter(Boolean).join('\n')
      return merged.length > 4000 ? merged.slice(0, 3999) + '…' : merged
    }
    if (spec.kind === 'match') return query.includes(spec.value) ? spec.yes : spec.no
    const docs = spec.value
      .split('\n')
      .filter((line) => line.trim())
      .map((text, i) => ({
        id: spec.name + '-' + (i + 1),
        revision: '1',
        tenant: principal.tenant,
        text,
      }))
    const [hit] = await textKnowledge(docs).search(query, principal, 1)
    return hit ? hit.text + ' [' + hit.id + ']' : 'NO_MATCH'
  }
}

function steps(graph) {
  return plan(graph).order.map((i) => {
    const { name, kind, value, yes, no, deps } = graph.nodes[i]
    return {
      name,
      deps: deps.map((idx) => graph.nodes[idx].name),
      spec: { name, kind, value, ...(kind === 'match' ? { yes, no } : {}) },
    }
  })
}
const who = { tenant: 'example', user: 'demo' }
export async function runFlow(graph, { dag, textKnowledge }) {
  let flow = dag({ concurrency: graph.concurrency })
  for (const { name, deps, spec } of steps(graph))
    flow = flow.node(name, deps, step(spec, textKnowledge))
  return flow.run(graph.input, who)
}
const literal = (value) => JSON.stringify(value).replaceAll('<', '\\u003c')
export function exportCode(graph) {
  const lines = steps(graph).map(
    ({ name, deps, spec }) =>
      `  .node(${literal(name)}, ${literal(deps)}, step(${literal(spec)}, textKnowledge))`,
  )
  return `import { textKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { dag } from '@yuhangwu97/dsh-app-sdk/orchestration'

${step.toString()}

const flow = dag({ concurrency: ${graph.concurrency} })
${lines.join('\n')}

const [argument, ...extra] = process.argv.slice(2)
if (extra.length) throw Error('Expected one workflow input')
let input = argument ?? ${literal(graph.input)}
if (argument === '--stdin') {
  input = ''
  process.stdin.setEncoding('utf8')
  for await (const part of process.stdin) {
    input += part
    if (input.length > 256) throw Error('Input exceeds 256 characters')
  }
}
if (!input.trim() || input.length > 256 || /[\\r\\n]/.test(input))
  throw Error('Expected one nonblank line up to 256 characters')

const { results, trace } = await flow.run(input, ${literal(who)})
console.log(JSON.stringify({ results, trace }, null, 2))
`
}
