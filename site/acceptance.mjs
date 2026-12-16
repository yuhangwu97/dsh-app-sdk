import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const local = (path) => fileURLToPath(new URL(path, import.meta.url))
export async function buildAcceptance(out) {
  await build({
    entryPoints: [local('./acceptance-ui.ts')],
    outfile: join(out, 'assets/acceptance.js'),
    alias: { zod: local('./node_modules/zod/index.js') },
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    bundle: true,
    minify: true,
  })
}

export function acceptance({ t, home, base, icon, sourceVersion }) {
  return `<main id="main" class="wrap compact acceptance">
  <link rel="stylesheet" href="${base}assets/acceptance.css">
  <div class="breadcrumbs"><a href="${home}preview/">${t('开发预览', 'Developer preview')}</a> ${icon('next')} ${t('源码', 'Source')} ${sourceVersion}</div>
  <div class="accept-intro"><div><h1>${t('企业验收中心', 'Enterprise checks')}</h1>
  <p>${t('查看本地检查结果，找出上线前还需要验证的项目。报告只在浏览器中读取，不会上传。', 'Review local checks and find gaps before rollout. Your report stays in this browser.')}</p>
  <nav class="jump"><a href="${home}docs/verification/">${t('生成验收报告', 'Run checks locally')} ${icon('arrow')}</a>
  <a href="${home}preview/pilots/">${t('行业试点', 'Industry pilots')} ${icon('arrow')}</a>
  <a href="${home}preview/quality/">${t('知识验收实验室', 'Knowledge test lab')} ${icon('arrow')}</a></nav></div>
  <div class="buttons"><label for="open-report" class="btn primary">${icon('doc')} ${t('打开 JSON 报告', 'Open JSON report')}<input type="file" id="open-report" accept=".json,application/json"></label>
  <button class="btn" id="example-report">${t('重置示例', 'Reset sample')}</button></div></div>
  <p id="report-error" role="alert" hidden></p>
  <section aria-live="polite"><div id="report-origin"></div>
  <div class="accept-filters" role="group" aria-label="${t('筛选检查项', 'Filter checks')}">
  ${[
    ['all', '全部', 'All'],
    ['passed', '通过', 'Passed'],
    ['pending', '待验', 'Pending'],
    ['failed', '失败', 'Failed'],
  ]
    .map(
      ([id, zh, en]) =>
        `<button data-result="${id}" aria-pressed="false">${t(zh, en)} <b></b></button>`,
    )
    .join('')}
  </div>
  <div id="report-rows"></div></section>
  <p class="accept-note">${t('本地检查使用合成数据。目标环境结果由宿主提供，导入时只校验格式和汇总。并发耗时为单进程内存检索，费用采用示例费率。', 'Local checks use synthetic data. Target checks are supplied by the host. The viewer validates report structure and totals only. Timings cover in-memory lookups and cost uses sample rates.')}</p>
  <div class="buttons"><button class="btn" id="report-download">${icon('download')} ${t('下载独立 HTML', 'Save standalone HTML')}</button>
  <button class="btn" id="report-json">${icon('download')} JSON</button></div>
  <script type="module" src="${base}assets/acceptance.js"></script></main>`
}
