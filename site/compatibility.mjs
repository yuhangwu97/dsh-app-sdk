export function compatibility({ t, base, home, version, receipts, catalogChecks, esc, icon }) {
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
  return `<main id="main" class="wrap compact compat">
    <link rel="stylesheet" href="${base}assets/compatibility.css">
    <div class="breadcrumbs"><a href="${home}preview/">${t('开发预览', 'Developer preview')}</a> ${icon('next')} ${t('插件', 'Plugins')}</div>
    <h1>${t('插件兼容性认证中心', 'Plugin compatibility center')}</h1>
    <p>${t('从安装到实际调用，逐步核对同一版本的表现。这里展示项目实测和本地自检，未覆盖安全审计或第三方认证。', 'Check installation, tool discovery and invocation for a specific version. These project checks and local reports do not establish security or third-party certification.')}</p>
    <div class="compat-grid">
    <section><h2>${t('在本机检测', 'Run a local check')}</h2>
      <ol><li><a class="compat-build" href="${home}preview/connect/">${t('选择插件和项目语言，下载 ZIP', 'Choose a plugin and language, then download the ZIP')} ${icon('arrow')}</a></li>
      <li>${t('解压并安装 SDK，运行预演。核对插件来源、依赖、参数与调用权限。', 'Extract the project, install the SDK and preview the source. Review dependencies, inputs and permissions.')}</li>
      <li>${t('在受限环境执行项目中的检测命令。安装会运行第三方代码，只有加 --call 才会发起工具调用。', 'Run the supplied check in a restricted environment. Installation runs plugin code. Only --call invokes the tool.')}</li></ol>
      <div class="snippet"><div><span>${t('固定版本的计算器示例', 'Pinned calculator example')}</span><button type="button" class="copy">${icon('copy')}${t('复制', 'Copy')}</button></div><pre><code>npm ci --ignore-scripts
npm run preview</code></pre></div>
      <div class="snippet"><div><span>${t('确认信任后执行', 'Only after review')}</span><button type="button" class="copy">${icon('copy')}${t('复制', 'Copy')}</button></div><pre><code>npm run verify -- --trust --call</code></pre></div>
    </section>
    <section class="report-pane"><h2>${t('读取本地报告', 'Inspect a local report')}</h2>
      <p>${t('选择项目生成的 compatibility.json。文件仅在浏览器内读取，不上传，也不会改变下方发布记录。', 'Choose compatibility.json from your project. Files stay in this browser and cannot change the release results.')}</p>
      <label class="read-report">${icon('doc')}<span>${t('选择报告文件', 'Choose a report')}</span><input id="receipt-file" type="file" accept=".json,application/json"></label>
      <p id="report-message" role="status"></p>
      <div id="report-data" hidden><strong></strong><p></p><dl></dl></div>
      <p>${t('判定规则', 'Comparison rules')}</p>
      <p>${t('expected.json 里的插件版本、工具和参数与本次完全相同时，才对比返回文本。缺少基准、只发现工具或只校验上下文，都会单独标注。', 'Output text is compared only when expected.json matches the exact plugin version, tool and arguments. Missing fixtures, discovery-only checks and context checks are reported separately.')}</p>
    </section></div>
    <section class="release-checks"><div class="section-title"><h2>${t('发布实测', 'Release results')}</h2><code>${esc(version)}</code></div>
      <p>${t('社区插件使用固定版本或提交号，内置插件使用随版本发布的探针。点击来源可生成复测项目。', 'Community calls pin a version or commit. Bundled checks use release probes. Choose a source to generate a project.')}</p>
      <div class="table-scroll"><table><thead><tr><th>${t('插件来源', 'Source')}</th><th>${t('发现工具数', 'Tools found')}</th><th>${t('已核对项', 'Checked')}</th></tr></thead>
      <tbody>${callRows.join('')}${bundled.join('')}</tbody></table></div>
      <nav class="jump"><a href="${base}assets/community-checks.json">${t('社区调用记录', 'Community calls')} ${icon('open')}</a><a href="${base}assets/compatibility.json">${t('内置检测记录', 'Bundled checks')} ${icon('open')}</a><a href="${home}articles/plugins/">${t('了解插件验证原理', 'How verification works')} ${icon('arrow')}</a></nav></section>
    <script type="module" src="${base}assets/compatibility.js"></script>
  </main>`
}
