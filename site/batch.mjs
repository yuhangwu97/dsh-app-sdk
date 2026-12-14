import { build } from 'esbuild'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Share the checkout's batch logic with downloads. The pinned release supplies
// the runtime and plugin primitives. No plugin is installed during a site build.
export async function buildBatch({ source, put, receipts }) {
  const samples = JSON.parse(source('examples/plugin-batch.json'))
  for (const sample of samples) {
    const match = receipts.calls.find(
      (item) => item.selector === sample.selector && item.tool === sample.tool,
    )
    if (
      !match ||
      JSON.stringify(match.args) !== JSON.stringify(sample.args) ||
      sample.expectedText !== match.text
    )
      throw Error('Batch fixtures differ from the checked release')
  }
  put('assets/batch-samples.json', JSON.stringify(samples, null, 2) + '\n')
  const root = fileURLToPath(new URL('..', import.meta.url))
  const result = await build({
    entryPoints: [join(root, 'site/batch-runner.mjs')],
    write: false,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    plugins: [
      {
        name: 'use-pinned-runtime',
        setup(build) {
          build.onResolve(
            { filter: /^(\.\/(core|community-install|plugin-call|plugins)\.js|zod)$/ },
            () => ({ path: '@yuhangwu97/dsh-app-sdk', external: true }),
          )
        },
      },
    ],
  })
  put('assets/batch-runner.txt', result.outputFiles[0].text)
}

export function batchPanel({ base, home, t, icon }) {
  return `<nav class="jump">
   <a href="#batch">${t('批量检测', 'Batch checks')} ${icon('down')}</a>
   <a href="#reports">${t('读取报告', 'Open report')} ${icon('down')}</a>
   <a href="#single">${t('单个插件', 'Single plugin')} ${icon('down')}</a>
   <a href="#release">${t('发布记录', 'Release results')} ${icon('down')}</a>
 </nav>
 <section class="batch-work" id="batch">
 <div class="batch-panel">
   <div class="batch-header"><h2>${t('批量检测清单', 'Batch manifest')}</h2><span id="batch-count"></span></div>
   <p>${t('从四个有调用记录的插件开始，或添加需单独验证的插件。', 'Start with four recorded examples or add plugins for local checks.')}</p>
   <label class="batch-search">${icon('search')}<input type="search" id="batch-query" maxlength="1024" autocomplete="off" placeholder="${t('查找 npm 包或 GitHub 仓库', 'Search npm or GitHub')}" aria-label="${t('查找插件', 'Search plugins')}"></label>
   <div id="batch-options" hidden></div>
   <div id="batch-revision" hidden><strong></strong><label for="batch-sha">${t('请输入已审查的 40 位提交号', 'Enter the reviewed 40-character SHA')}</label><input id="batch-sha" autocomplete="off" spellcheck="false"><button id="batch-pin" type="button">${t('确认添加', 'Add to manifest')}</button></div>
   <div id="batch-list"></div>
   <div class="batch-row"><button id="batch-reset" type="button">${t('恢复示例', 'Restore examples')}</button><button id="batch-clear" type="button">${t('清空', 'Clear')}</button><a download="plugin-batch.json" href="${base}assets/batch-samples.json">${t('下载原始样例', 'Sample JSON')}</a></div>
   <details id="batch-custom"><summary>${t('编辑清单与预期结果', 'Edit manifest and expected outputs')}</summary>
    <p>${t('每项必须固定版本。仅有 selector 时只检测安装和工具发现。需要核对返回文本时请一起提供 tool、args 和 expectedText。请勿填写凭据或客户数据。', 'Pin every version. A selector alone tests installation and discovery. Provide tool, args and expectedText together to compare output. Omit credentials and customer data.')}</p>
    <textarea id="batch-json" rows="11" spellcheck="false" aria-label="plugin-batch.json"></textarea>
    <button id="batch-apply" type="button">${t('应用清单', 'Apply manifest')}</button>
    <button id="batch-undo" type="button">${t('放弃编辑', 'Discard edits')}</button>
   </details>
   <p id="batch-message" role="status">${t('正在载入检测清单…', 'Loading examples…')}</p>
 </div>
 <div class="batch-run">
   <h2>${t('生成本地检测项目', 'Build a local check project')}</h2>
   <p>${t('使用 Node.js 24.9+。各插件单独安装在临时目录，一个失败后继续检查其他项。', 'Use Node.js 24.9+. Each plugin gets its own temporary directory. A failed check does not stop the batch.')}</p>
   <div class="batch-actions"><label>${t('并发数', 'Concurrency')} <select id="batch-jobs"><option>1</option><option selected>2</option><option>3</option><option>4</option></select></label>
   <button type="button" class="btn primary" id="batch-download" disabled>${icon('download')} ${t('下载检测项目', 'Download ZIP')}</button></div>
   <div class="snippet"><div><span>${t('解压并预演', 'Extract and preview')}</span><button class="copy" type="button">${icon('copy')}${t('复制', 'Copy')}</button></div><pre><code>npm ci --ignore-scripts
npm start</code></pre></div>
   <p>${t('先核对来源、依赖和调用参数，再在受限环境执行。安装会运行第三方代码。去掉 --call 可跳过工具调用。', 'Review source, dependencies and arguments first. Installation executes third-party code. Use a restricted environment. Omit --call to skip tool calls.')}</p>
   <div class="snippet"><div><span>${t('审查通过后执行', 'After review')}</span><button class="copy" type="button">${icon('copy')}${t('复制', 'Copy')}</button></div><pre><code>npm start -- --trust --call</code></pre></div>
   <p>${t('将生成的 compatibility.json 放到下方查看。', 'Open the resulting compatibility.json below.')}</p>
   <a class="more" href="${home}docs/community/">${t('接入 SDK 和 CI', 'Use the SDK and CI')} ${icon('arrow')}</a>
   <p id="batch-status" role="status"></p>
 </div>
 </section>
 <script type="module" src="${base}assets/batch.js"></script>`
}
