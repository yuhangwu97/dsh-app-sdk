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
  <p>${t('查看本地和目标环境的检查结果，找出上线前还需要验证的项目。报告只在浏览器中读取，不会上传。', 'Review local and target checks before rollout. Your report stays in this browser.')}</p>
  <nav class="jump"><a href="${home}docs/verification/">${t('生成验收报告', 'Run checks locally')} ${icon('arrow')}</a>
  <a href="${home}docs/production/">${t('六项生产验收', 'Production checks')} ${icon('arrow')}</a>
  <a href="${home}docs/console/">${t('企业管理控制台', 'Enterprise console')} ${icon('arrow')}</a>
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
  <p class="accept-note">${t('本地检查使用合成数据。目标环境结果由宿主提供，导入时只校验格式和汇总。本地并发耗时为单进程内存检索，费用采用示例费率。目标费用按配置费率估算。', 'Local checks use synthetic data. Target checks are supplied by the host. The viewer validates report structure and totals only. Local timings cover in-memory lookups. Cost uses sample or configured rates.')}</p>
  <p class="accept-note"><a href="${base}assets/loopback-load.json">${t('查看独立的本机压测记录', 'View a separate loopback run')}</a> · ${t('双租户、两篇合成文档、并发 4，5 分钟完成 2,998 次请求，零错误，P95 为 7 毫秒。该结果仅供复现，不计入目标环境验收。', 'Two tenants, two synthetic documents and four concurrent requests. 2,998 requests in five minutes, zero errors and a 7 ms P95. Excluded from target acceptance.')}</p>
  <div class="buttons"><button class="btn" id="report-download">${icon('download')} ${t('下载独立 HTML', 'Save standalone HTML')}</button>
  <button class="btn" id="report-json">${icon('download')} JSON</button></div>
  <script type="module" src="${base}assets/acceptance.js"></script></main>`
}
