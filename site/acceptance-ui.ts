import {
  checksCatalog,
  parseEnterpriseReport,
  enterpriseReportHtml,
} from '../src/tooling/enterprise/report.js'
import sample from '../docs/validation/enterprise-demo.json' with { type: 'json' }

const zh = document.documentElement.lang.startsWith('zh')
const t = (a: string, b: string) => (zh ? a : b)
const byId = (name: string) => document.getElementById(name)!
const messages = {
  passed: t('通过', 'Passed'),
  failed: t('失败', 'Failed'),
  pending: t('待验', 'Pending'),
}
const filters = [...document.querySelectorAll<HTMLButtonElement>('[data-result]')]
const file = byId('open-report') as HTMLInputElement
const error = byId('report-error')
let report = parseEnterpriseReport(sample)
let generation = 0
function cell(tag: string, text: string) {
  const el = document.createElement(tag)
  el.textContent = text
  return el
}
function show(filter = 'all') {
  const { checks } = report
  for (const b of filters) {
    const type = b.dataset.result!
    b.querySelector('b')!.textContent = String(
      checks.filter((c) => type === 'all' || type === c.status).length,
    )
    b.setAttribute('aria-pressed', String(type === filter))
  }
  const rows = byId('report-rows')
  rows.replaceChildren()
  for (const check of checks) {
    if (filter !== 'all' && filter !== check.status) continue
    const { scope, id, status, metrics, durationMs } = check
    const row = document.createElement('div')
    row.dataset.state = status
    const title = cell('strong', checksCatalog[id][zh ? 0 : 1])
    if (metrics) {
      const text =
        metrics.concurrent !== undefined
          ? t('并发 ', 'Concurrency ') + metrics.concurrent + ' · P95 ' + metrics.p95Ms + ' ms'
          : metrics.cases !== undefined
            ? t('符合预期 ', 'Expected decisions ') + metrics.correct + ' / ' + metrics.cases
            : t('估算费用（微单位） ', 'Estimated microunits ') + metrics.estimatedMicrounits
      title.append(cell('small', text))
    }
    if (check.evidence) {
      title.append(
        cell(
          'small',
          Object.entries(check.evidence)
            .map(([k, v]) => k + ' ' + v)
            .join(' · '),
        ),
      )
    }
    row.append(
      title,
      cell('span', scope === 'local' ? t('本地', 'Local') : t('目标环境', 'Target')),
      cell('span', status === 'pending' ? '—' : durationMs + ' ms'),
      cell('b', messages[status]),
    )
    rows.append(row)
  }
  if (!rows.children.length) rows.append(cell('p', t('没有匹配的检查项。', 'No matching checks.')))
}
function reset(isSample: boolean) {
  error.hidden = true
  byId('report-origin').textContent =
    (isSample ? t('示例报告', 'Sample report') : t('导入报告', 'Imported report')) +
    '  ·  ' +
    new Date(report.checkedAt).toLocaleString(zh ? 'zh-CN' : 'en') +
    '  ·  ' +
    (!report.ok
      ? t('未达到要求', 'Requirements unmet')
      : report.complete
        ? t('全部检查通过', 'All checks passed')
        : t('目标环境待验', 'Target checks pending'))
  show()
}
filters.forEach((b) => (b.onclick = () => show(b.dataset.result)))
byId('example-report').onclick = () => {
  generation++
  report = parseEnterpriseReport(sample)
  reset(true)
}
file.onchange = async () => {
  const item = file.files?.[0]
  if (!item) return
  file.value = ''
  const current = ++generation
  try {
    if (item.size > 65536) throw Error()
    const next = parseEnterpriseReport(JSON.parse(await item.text()))
    if (current !== generation) return
    report = next
    reset(false)
  } catch {
    if (current !== generation) return
    error.textContent = t(
      '报告无效或超过 64 KiB，下方仍显示原报告。',
      'Invalid report or over 64 KiB. The previous report remains visible.',
    )
    error.hidden = false
  }
}
function download(html: boolean) {
  const link = document.createElement('a')
  link.download = 'report.' + (html ? 'html' : 'json')
  link.href = URL.createObjectURL(
    new Blob([html ? enterpriseReportHtml(report) : JSON.stringify(report, null, 2)], {
      type: html ? 'text/html;charset=utf-8' : 'application/json',
    }),
  )
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
byId('report-download').onclick = () => download(true)
byId('report-json').onclick = () => download(false)
reset(true)
