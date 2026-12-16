import { sample, parseDataset, evaluate, type Dataset } from './quality-core.js'
export { sample, evaluate, parseDataset }

if (typeof document !== 'undefined') mount()

function mount() {
  const english = document.documentElement.lang === 'en'
  const t = (zh: string, en: string) => (english ? en : zh)
  const el = <T extends HTMLElement = HTMLElement>(key: string) =>
    document.getElementById('quality-' + key) as T
  const reader = el<HTMLSelectElement>('reader')
  const date = el<HTMLSelectElement>('date')
  const fault = el<HTMLInputElement>('fault')
  const input = el<HTMLInputElement>('file')
  const report = el<HTMLButtonElement>('report')
  const sampleData = sample(english)
  let data: Dataset = sampleData
  let run = 0,
    upload = 0

  function node(tag: string, text = '') {
    const element = document.createElement(tag)
    element.textContent = text
    return element
  }
  function save(value: unknown, name: string) {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }),
    )
    const a = document.createElement('a')
    a.download = name
    a.href = url
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  function metric(label: string, value: string) {
    const block = node('div')
    block.append(node('span', label), node('strong', value))
    return block
  }
  function percent(n: number | null) {
    return n === null ? '—' : (n * 100).toFixed(n === 0 || n === 1 ? 0 : 1) + '%'
  }

  async function render() {
    const current = ++run
    report.disabled = true
    report.onclick = null
    const status = el('status')
    const canSimulate = data === sampleData && reader.value === data.cases[0].reader
    fault.disabled = !canSimulate
    if (!canSimulate) fault.checked = false
    el('toggle').hidden = el('hint').hidden = !canSimulate
    el('metrics').replaceChildren()
    el('cases').replaceChildren()
    status.textContent = t('正在核对…', 'Checking…')
    try {
      const { report: result, previews } = await evaluate(
        data,
        reader.value,
        date.value,
        fault.checked,
      )
      if (current !== run) return
      const total = result.rows.length
      const passed = result.rows.filter((row) => row.passed).length
      status.dataset.ok = String(result.passed)
      status.textContent = t(`${passed} / ${total} 题通过`, `${passed} of ${total} passed`)
      el('metrics').append(
        metric(t('召回率 @5', 'Recall @5'), percent(result.recallAtK)),
        metric(t('空结果准确率', 'Correct empty'), percent(result.emptyAccuracy)),
        metric(t('禁止命中', 'Forbidden hits'), String(result.forbiddenHits)),
      )
      result.rows.forEach((row, i) => {
        const item = node('article')
        item.dataset.ok = String(row.passed)
        const headline = node('div')
        const label = row.conflict
          ? t('版本冲突', 'Version conflict')
          : row.forbiddenHits
            ? t('禁止命中', 'Forbidden hit')
            : row.hits < row.expected
              ? t('漏检', 'Missing result')
              : row.returned > row.expected
                ? t('多余结果', 'Extra result')
                : row.expected
                  ? t('命中', 'Match')
                  : t('正确为空', 'Correctly empty')
        headline.append(
          node('strong', '#' + row.index + ' · ' + data.cases[row.index].query),
          node('span', label),
        )
        const counts = t(
          `预期 ${row.expected} · 返回 ${row.returned} · 禁止命中 ${row.forbiddenHits}`,
          `Expected ${row.expected} · Returned ${row.returned} · Forbidden ${row.forbiddenHits}`,
        )
        item.append(headline, node('small', counts))
        for (const p of previews[i]) {
          item.append(node('p', p.text), node('code', p.id + ' · v' + p.revision))
        }
        el('cases').append(item)
      })
      report.onclick = () => save(result, 'knowledge-report.json')
      report.disabled = false
    } catch {
      status.dataset.ok = 'false'
      status.textContent = t(
        '评测中断，请检查数据或恢复示例。',
        'Check the dataset or reset the demo.',
      )
    }
  }
  function selectReader() {
    const before = date.value
    const dates = new Set(data.cases.filter((c) => c.reader === reader.value).map((c) => c.date))
    date.replaceChildren(...Array.from(dates, (d) => new Option(d, d)))
    if (dates.has(before)) date.value = before
    void render()
  }
  function load(dataset: Dataset) {
    data = dataset
    el('error').textContent = ''
    el('source').textContent =
      (data === sampleData ? t('合成示例', 'Demo') : t('本地文件', 'Local file')) +
      t(
        ` · ${data.documents.length} 份文档 · ${data.cases.length} 道题`,
        ` · ${data.documents.length} docs · ${data.cases.length} cases`,
      )
    reader.replaceChildren(
      ...Array.from(new Set(data.cases.map((c) => c.reader)), (r) => new Option(r, r)),
    )
    date.replaceChildren()
    fault.checked = false
    selectReader()
  }
  reader.onchange = selectReader
  date.onchange = fault.onchange = render
  el('sample').onclick = () => save(sampleData, 'knowledge-sample.json')
  el('reset').onclick = () => {
    upload++
    load(sampleData)
  }
  input.onchange = async () => {
    const file = input.files?.[0]
    if (!file) return
    const token = ++upload
    input.value = ''
    try {
      if (file.size > 256 * 1024) throw new Error()
      const dataset = parseDataset(
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())),
      )
      if (upload === token) load(dataset)
    } catch {
      if (upload === token)
        el('error').textContent = t(
          '未导入，当前结果保留。请核对 JSON 格式和 256 KiB 限制。',
          'Import failed. Previous results retained. Check the JSON format and 256 KiB limit.',
        )
    }
  }
  load(sampleData)
}
