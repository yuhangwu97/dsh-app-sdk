import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { toolHeader } from './tool-nav.mjs'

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

export function acceptance(ctx) {
  const { t, home, base, icon, sourceVersion } = ctx
  return `<main id="main" class="wrap compact preview-tool acceptance">
  ${toolHeader(ctx, 'acceptance', {
    stylesheet: 'acceptance.css',
    title: t('企业验收报告', 'Enterprise checks'),
    description: t('查看本地与目标环境的验收结果。JSON 报告只在浏览器内读取。', 'Review local and target environment checks. JSON reports stay in your browser.'),
    meta: `${t('源码', 'Source')} ${sourceVersion}`,
    actions: `<label for="open-report" class="btn primary tool-file">${icon('doc')} ${t('打开 JSON 报告', 'Open JSON report')}<input type="file" id="open-report" accept=".json,application/json"></label>
      <button type="button" class="btn" id="example-report">${t('恢复示例', 'Reset sample')}</button>`,
  })}
  <p class="tool-error" id="report-error" role="alert" hidden></p>
  <section aria-label="${t('验收结果', 'Check results')}" aria-live="polite"><div id="report-origin"></div>
  <div class="accept-filters tool-filters" role="group" aria-label="${t('筛选检查项', 'Filter checks')}">
  ${[
    ['all', '全部', 'All'],
    ['passed', '通过', 'Passed'],
    ['pending', '待验', 'Pending'],
    ['failed', '失败', 'Failed'],
  ]
    .map(
      ([id, zh, en]) =>
        `<button type="button" data-result="${id}" aria-pressed="false">${t(zh, en)} <b></b></button>`,
    )
    .join('')}
  </div>
  <div id="report-rows"></div></section>
  <div class="tool-actions accept-export"><button type="button" class="btn" id="report-download">${icon('download')} ${t('下载独立 HTML', 'Save standalone HTML')}</button>
  <button type="button" class="btn" id="report-json">${icon('download')} JSON</button></div>
  <details class="tool-disclosure">
    <summary>${t('验收范围与压测记录', 'Check scope and load run')}</summary>
    <p class="accept-note">${t('本地检查使用合成数据。目标环境结果由宿主提供，导入时只校验格式和汇总。本地并发耗时为单进程内存检索，费用采用示例费率。目标费用按配置费率估算。', 'Local checks use synthetic data. Target checks are supplied by the host. The viewer validates report structure and totals only. Local timings cover in-memory lookups. Cost uses sample or configured rates.')}</p>
    <p class="accept-note"><a class="tool-link" href="${base}assets/loopback-load.json">${t('查看独立的本机压测记录', 'View a separate loopback run')}</a> · ${t('双租户、两篇合成文档、并发 4，5 分钟完成 2,998 次请求，零错误，P95 为 7 毫秒。该结果仅供复现，不计入目标环境验收。', 'Two tenants, two synthetic documents and four concurrent requests. 2,998 requests in five minutes, zero errors and a 7 ms P95. Excluded from target acceptance.')}</p>
  </details>
  <div class="tool-links"><a href="${home}docs/verification/">${t('生成验收报告', 'Run checks locally')} ${icon('arrow')}</a>
  <a href="${home}docs/production/">${t('六项生产验收', 'Production checks')} ${icon('arrow')}</a>
  <a href="${home}docs/console/">${t('企业管理控制台', 'Enterprise console')} ${icon('arrow')}</a></div>
  <script type="module" src="${base}assets/acceptance.js"></script></main>`
}
