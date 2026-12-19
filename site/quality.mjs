import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join, resolve } from 'node:path'
import { toolHeader } from './tool-nav.mjs'

const local = (name) => fileURLToPath(new URL(name, import.meta.url))

export async function buildQuality(out) {
  await build({
    entryPoints: [local('./quality-ui.ts')],
    outfile: join(out, 'assets/quality.js'),
    platform: 'browser',
    target: 'es2022',
    format: 'esm',
    bundle: true,
    minify: true,
    alias: { zod: local('./node_modules/zod/index.js') },
  })
}

export function quality(ctx) {
  const { t, base, home, icon } = ctx
  return `<main id="main" class="wrap compact preview-tool quality">
  ${toolHeader(ctx, 'quality', {
    stylesheet: 'quality.css',
    title: t('知识检索评测', 'Knowledge retrieval evaluation'),
    description: t('按读者和日期核对检索结果，检查制度版本、空结果和禁止命中。', 'Evaluate search results by reader and date. Check policy revisions, empty results and forbidden hits.'),
  })}
  <div class="quality-workbench">
    <aside class="tool-panel">
      <h2>${t('测试条件', 'Test setup')}</h2>
      <p id="quality-source"></p>
      <label for="quality-reader">${t('读者身份', 'Reader')}</label><select id="quality-reader"></select>
      <label for="quality-date">${t('业务日期', 'Business date')}</label><select id="quality-date"></select>
      <label class="quality-switch" id="quality-toggle"><input type="checkbox" id="quality-fault">${t('模拟误授权', 'Simulate an access error')}</label>
      <p id="quality-hint">${t('让员工误读财务复核清单，观察禁止命中如何变化。', 'Grant the employee access to the finance checklist to see a forbidden hit.')}</p>
      <hr>
      <h2>${t('使用自己的测试集', 'Test your own dataset')}</h2>
      <div class="tool-actions"><label class="btn tool-file" for="quality-file">${icon('doc')} ${t('导入本地 JSON', 'Import local JSON')}<input type="file" id="quality-file" accept=".json,application/json"></label></div>
      <div class="quality-actions tool-links"><button type="button" id="quality-sample">${t('下载示例', 'Sample JSON')}</button><button type="button" id="quality-reset">${t('恢复示例', 'Reset demo')}</button></div>
      <p>${t('仅在浏览器内存中处理，不上传。请使用脱敏数据。', 'Processed in browser memory only. No uploads. Use anonymized data.')}</p>
      <p class="tool-error" id="quality-error" role="alert"></p>
    </aside>
    <section class="quality-results">
      <div class="quality-heading">
        <h2 id="quality-status" role="status">${t('正在核对…', 'Checking…')}</h2>
        <button class="btn primary" id="quality-report" disabled>${icon('download')} ${t('下载本组报告', 'Download report')}</button>
      </div>
      <div id="quality-metrics"></div>
      <h3>${t('逐题核对', 'Case results')}</h3>
      <div id="quality-cases"></div>
      <p>${t('展示命中预期的片段。漏检、额外结果、版本冲突和禁止命中都会使该题失败。报告仅保存本组统计和原始题号，从 0 开始。', 'Only expected hits are shown. Missing or extra results, conflicting versions and forbidden hits fail a case. Reports include metrics and zero-based case numbers only.')}</p>
    </section>
  </div>
  <details class="tool-disclosure"><summary>${t('JSON 格式与评测范围', 'JSON format and evaluation scope')}</summary>
    <p>${t('先下载示例。JSON 最大 256 KiB，documents 为 1 至 40 个单片段文档，cases 为 1 至 100 道题。', 'Download the sample first. Up to 256 KiB, with 1–40 single-passage documents in documents and 1–100 labeled searches in cases.')}</p>
    <p>${t('文档使用唯一 id、制度标识 policy、版本 revision、正文 text、读者列表 readers 和起始日 from。可填截止日 until（当天起失效）及撤回标志 withdrawn。日期使用 YYYY-MM-DD，按 UTC 计算。', 'Each document has a unique id, policy key, revision, text, readers and a start date from. Optional until is exclusive. Set withdrawn to true to retract a version. Dates use YYYY-MM-DD in UTC.')}</p>
    <p>${t('每题填写 reader、date、query、预期文档列表 expected（最多 5 项）和禁止列表 forbidden。预期为空表示不应返回任何结果。禁止命中只统计明确标记的文档。', 'Cases require reader, date, query, expected (up to five IDs) and forbidden (IDs). An empty expected list means no results. Only explicitly forbidden IDs count as forbidden hits.')}</p>
    <p>${t('浏览器使用 SDK 文本匹配、读者列表、版本过滤和前 5 条检索评测。它只核对当前样本，真实授权系统、外部检索和模型回答需另行验收。', 'This uses SDK text matching, reader lists, version filters and top-five retrieval metrics on your fixture. Verify real access controls, external search and model answers separately.')}</p>
    <a class="more" href="${home}docs/retrieval/">${t('查看指标定义', 'Metric definitions')} ${icon('arrow')}</a>
  </details>
  <script type="module" src="${base}assets/quality.js"></script>
  </main>`
}

// Exercise the same browser bundle used on the page, including the actual SDK filters.
export async function checkQuality(out = resolve(process.env.SITE_OUT || 'dist')) {
  const { sample, evaluate, parseDataset } = await import(
    pathToFileURL(join(out, 'assets/quality.js')).href
  )
  for (const english of [false, true]) {
    const data = sample(english)
    const [employee, finance] = [...new Set(data.cases.map((c) => c.reader))]
    const [today, earlier] = [...new Set(data.cases.map((c) => c.date))]
    for (const reader of [employee, finance]) {
      for (const date of [today, earlier]) {
        const { report, previews } = await evaluate(data, reader, date)
        assert.equal(report.passed, true)
        assert.equal(report.recallAtK, 1)
        assert.equal(report.emptyAccuracy, 1)
        assert.equal(report.forbiddenHits, 0)
        assert.equal(previews[0][0].revision, date === today ? '2' : '1')
        assert.equal(previews[1].length, reader === finance ? 1 : 0)
      }
    }
    const denied = await evaluate(data, employee, today, true)
    assert.equal(denied.report.passed, false)
    assert.equal(denied.report.forbiddenHits, 1)
    assert.deepEqual(denied.previews[1], [])
    const conflict = structuredClone(data)
    conflict.documents[0].until = '2026-02-01'
    const blocked = await evaluate(parseDataset(conflict), employee, today)
    assert.equal(blocked.report.conflicts, 1)
    assert.equal(blocked.report.passed, false)
    const invalid = structuredClone(data)
    invalid.cases[0].forbidden.push(invalid.cases[0].expected[0])
    assert.throws(() => parseDataset(invalid))
  }
  const imported = parseDataset({
    documents: [
      {
        id: 'private-doc',
        policy: 'private-policy',
        revision: 'private-version',
        readers: ['private-user'],
        from: '2026-01-01',
        text: 'private-text',
      },
    ],
    cases: [
      {
        reader: 'private-user',
        query: 'private-text',
        date: '2026-02-01',
        expected: ['private-doc'],
        forbidden: [],
      },
    ],
  })
  const { report } = await evaluate(imported, 'private-user', '2026-02-01')
  assert.equal(report.passed, true)
  assert(!JSON.stringify(report).includes('private'))
  imported.documents[0].withdrawn = true
  assert.equal((await evaluate(imported, 'private-user', '2026-02-01')).report.recallAtK, 0)
  console.log('Checked knowledge lab readers, effective dates, forbidden hits and report privacy')
}
