import { batchPanel } from './batch.mjs'
import { toolHeader } from './tool-nav.mjs'
import { featureTourLinks, tourAnchor } from './tours.mjs'
export function compatibility(ctx) {
  const { t, base, home, version, receipts, catalogChecks, esc, icon } = ctx
  const named = (pin, tools, result) => `<tr>
      <td><a href="${home}preview/connect/#${encodeURIComponent(pin)}">${esc(pin.split('#')[0])} ${icon('arrow')}</a></td>
      <td>${tools}</td><td>${esc(result)}</td>
    </tr>`
  const callRows = receipts.calls.map((call) => {
    const installed = receipts.plugins.find((p) => p.community === call.selector)
    if (!installed?.tools.includes(call.tool) || typeof call.text !== 'string')
      throw Error('Missing tool receipt')
    return named(call.selector, installed.tools.length, call.tool)
  })
  const bundled = catalogChecks.plugins
    .filter((row) => row.ok)
    .map((row) =>
      named(
        row.package + '@' + row.version,
        row.toolCount,
        row.contextChecks ? t('上下文标记', 'Context marker') : row.verifiedTools.join(', '),
      ),
    )
  if (catalogChecks.sdk !== version.slice(1) || !catalogChecks.ok)
    throw Error('Check the SDK compatibility report')
  const table = (rows, label) => `<div class="table-scroll" tabindex="0" role="region" aria-label="${label}"><table><thead><tr><th scope="col">${t('插件来源', 'Source')}</th><th scope="col">${t('发现工具数', 'Tools found')}</th><th scope="col">${t('已核对项', 'Checked')}</th></tr></thead>
    <tbody>${rows.join('')}</tbody></table></div>`
  return `<main id="main" class="wrap compact preview-tool compat">
    ${toolHeader(ctx, 'compatibility', {
      stylesheet: 'compatibility.css?v=2',
      title: t('插件兼容性检测', 'Plugin compatibility'),
      description: t('核对固定版本的安装、工具发现和调用结果。查看项目实测，或导入本地报告。', 'Check installation, tool discovery and calls for pinned versions. Review release checks or open a local report.'),
      actions: `<a class="btn primary" href="#batch">${t('配置批量清单', 'Set up a batch')} ${icon('down')}</a>
      <a class="btn" href="#reports">${t('读取报告', 'Open report')}</a>
      <a class="tool-link" href="#single">${t('单个插件', 'Single plugin')}</a>
      <a class="tool-link" href="#release">${t('发布记录', 'Release results')}</a>`,
    })}
    <div class="tour-batch">${featureTourLinks(ctx, 'batch', { anchor: tourAnchor('batch'), showTitle: true })}</div>
    ${batchPanel(ctx)}
    <div class="compat-grid">
    <section id="single"><h2>${t('检测单个插件', 'Check a single plugin')}</h2>
      <ol><li><a class="compat-build" href="${home}preview/connect/">${t('选择插件和项目语言，下载 ZIP', 'Choose a plugin and language, then download the ZIP')} ${icon('arrow')}</a></li>
      <li>${t('解压并安装 SDK，运行预演。核对插件来源、依赖、参数与调用权限。', 'Extract the project, install the SDK and preview the source. Review dependencies, inputs and permissions.')}</li>
      <li>${t('在受限环境执行项目中的检测命令。安装会运行第三方代码，只有加 --call 才会发起工具调用。', 'Run the supplied check in a restricted environment. Installation runs plugin code. Only --call invokes the tool.')}</li></ol>
      <div class="snippet"><div><span>${t('固定版本的计算器示例', 'Pinned calculator example')}</span><button type="button" class="copy">${icon('copy')}${t('复制', 'Copy')}</button></div><pre><code>npm ci --ignore-scripts
npm run preview</code></pre></div>
      <div class="snippet"><div><span>${t('确认信任后执行', 'Only after review')}</span><button type="button" class="copy">${icon('copy')}${t('复制', 'Copy')}</button></div><pre><code>npm run verify -- --trust --call</code></pre></div>
    </section>
    <section class="report-pane tool-panel" id="reports"><h2>${t('读取本地报告', 'Inspect a local report')}</h2>
      <p>${t('选择单个插件或批量项目生成的 compatibility.json。文件仅在浏览器内读取，不上传，也不会改变下方发布记录。', 'Open a single or batch compatibility.json. Files stay in this browser and cannot change the release results.')}</p>
      <div class="tool-actions"><label class="btn tool-file read-report">${icon('doc')}<span>${t('选择报告文件', 'Choose a report')}</span><input id="receipt-file" type="file" accept=".json,application/json"></label>
      <button type="button" class="tool-link" id="batch-example">${t('历史批量报告', 'Historical batch report')} ${icon('arrow')}</button></div>
      <p class="tool-status" id="report-message" role="status"></p>
      <div id="report-data" hidden><strong></strong><p></p><dl></dl></div>
      <h3>${t('判定规则', 'Comparison rules')}</h3>
      <p>${t('批量项目按清单中的 expectedText 逐项核对，单项检测按 expected.json 中的版本、工具和参数匹配。缺少基准、只发现工具或只校验上下文，都会单独标注。', 'Batch checks use expectedText per entry. Single checks match version, tool and arguments in expected.json. Missing fixtures, discovery-only checks and context checks are reported separately.')}</p>
      <p>${t('这些结果仅覆盖项目实测与本地自检。安全审计和第三方认证需另行进行。', 'Results cover project checks and local reports. Security audits and third-party certification are separate.')}</p>
    </section></div>
    <section id="batch-results" tabindex="-1" hidden>
      <h2>${t('批量检测结果', 'Batch results')}</h2>
      <p id="batch-meta"></p>
      <div id="batch-stats"></div>
      <div class="batch-row tool-filters" id="batch-filters" role="group" aria-label="${t('筛选批量结果', 'Filter batch results')}">
      ${[
        ['all', '全部', 'All'],
        ['failed', '失败', 'Failed'],
        ['pending', '未核对结果', 'Unverified calls'],
      ]
        .map(([k, zh, en]) => `<button type="button" data-filter="${k}">${t(zh, en)}</button>`)
        .join('')}
      <span id="batch-shown" role="status"></span></div>
      <div class="table-scroll" tabindex="0" role="region" aria-label="${t('批量检测明细', 'Batch check details')}"><table><thead><tr>${[
        ['插件来源', 'Source'],
        ['安装', 'Install'],
        ['发现工具', 'Discovery'],
        ['调用结果', 'Call'],
        ['失败原因', 'Error code'],
      ]
        .map((pair) => `<th scope="col">${t(...pair)}</th>`)
        .join('')}</tr></thead><tbody></tbody></table></div>
    </section>
    <section class="release-checks" id="release"><div class="section-title"><h2>${t('固定版本插件兼容性', 'Pinned plugin compatibility')}</h2><code>${esc(version)}</code></div>
      <p>${t('本次发布使用 SDK 内置探针验证下列插件。点击来源可生成复测项目。', 'The SDK probes verified these pinned plugins for this release. Choose a source to generate a test project.')}</p>
      ${table(bundled, t('固定版本插件', 'Pinned plugins'))}
      <h3>${t('社区插件历史回执', 'Community plugin history')}</h3>
      <p>${ctx.communityDate} · ${callRows.length} ${t('次社区插件调用，保留原始版本和提交号。', 'historical calls with original plugin versions and commit IDs.')}</p>
      ${table(callRows, t('社区插件历史回执', 'Community plugin history'))}
      <div class="tool-links"><a href="${base}assets/community-checks.json">${t('社区调用记录', 'Community calls')} ${icon('open')}</a><a href="${base}assets/compatibility.json">${t('内置检测记录', 'Bundled checks')} ${icon('open')}</a><a href="${home}articles/plugins/">${t('插件验证原理', 'How verification works')} ${icon('arrow')}</a></div></section>
    <script type="module" src="${base}assets/compatibility.js?v=2"></script>
  </main>`
}
