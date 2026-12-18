// A local component shared by React and Vue. Model text is never interpreted as markup.
export function orderCard(h) {
  return function OrderCard({ data }) {
    const { id, elapsed, period } = data
    if (typeof id !== 'string' || !Number.isSafeInteger(elapsed) || elapsed < 0 ||
        !Number.isSafeInteger(period) || period < 1 || period > 30) return null
    const left = Math.max(period - elapsed, 0)
    return h('article', { 'data-order': '', 'aria-label': '退货期限' },
      h('header', {}, h('strong', {}, '订单 ' + id), h('small', {}, '已签收')),
      h('div', {}, h('b', {}, String(left)), ' 天可申请退货'),
      h('div', { 'data-days': '', 'aria-hidden': 'true' },
        ...Array.from({ length: period }, (_, i) =>
          h('i', { key: i, 'data-past': i < elapsed ? '' : undefined }))),
      h('details', {},
        h('summary', {}, '查看计算依据'),
        h('div', {}, '签收后 ' + period + ' 天内可申请，已过 ' + elapsed + ' 天。具体资格由订单服务核定。')))
  }
}
