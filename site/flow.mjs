import { targets } from './assets/flow-export.js'
import { toolHeader } from './tool-nav.mjs'

export function flow(ctx) {
  const { t, base, home, icon } = ctx
  const btn = (id, label, primary = '') =>
    `<button type="button" id="wf-${id}" class="btn ${primary}">${label}</button>`
  return `<main id="main" class="wrap compact preview-tool wf">
${toolHeader(ctx, 'workflow', {
  stylesheet: 'flow.css?v=3',
  title: t('工作流编排', 'Workflow builder'),
  description: t('编辑退货示例的节点和连线，试运行，再导出 TypeScript / Node.js、Go 或 Python 项目。请使用示例数据，无需模型密钥。', 'Edit and run the sample return workflow. Export a Node.js, Go or Python project. Use sample data. No model key required.'),
})}
<p id="wf-loading" class="tool-empty" role="status">${t('正在加载编排器…', 'Loading the workflow editor…')}</p>
<fieldset id="wf-editor" disabled aria-label="${t('工作流编辑区', 'Workflow editor')}">
<div class="wf-bar">
<div class="wf-run-controls">
<label>${t('输入', 'Input')} <input id="wf-input" maxlength="256"></label>
<label>${t('并发上限', 'Concurrency')} <select id="wf-limit"><option>1</option><option>2</option><option>3</option><option>4</option></select></label>
${btn('run', icon('play') + t('试运行', 'Run'), 'primary')}
</div>
<div class="wf-export-controls">
<label>${t('导出语言', 'Export language')}<select id="wf-client">${Object.entries(targets)
    .map(([key, item]) => `<option value="${key}">${item.label}</option>`)
    .join('')}</select></label>
${btn('zip', icon('download') + t('导出项目', 'Export ZIP'))}
</div>
</div>
<div class="wf-export-info"><span id="wf-runtime"></span><span>${t('各语言共用本机 Node.js 运行时，无需部署网关。', 'All clients use a local Node.js runtime. No gateway required.')}</span><button id="wf-view" type="button">${t('预览项目文件', 'Preview files')} ${icon('down')}</button></div>
<div id="wf-download" class="tool-status" role="status"></div>
<div id="wf-alert" class="tool-error" role="alert"></div>
<div class="wf-layout">
<div class="wf-work">
<div id="wf-board" tabindex="0" role="region" aria-label="${t('节点与连线', 'Workflow graph')}"><div id="wf-graph"></div></div>
<div class="wf-controls">
<span id="wf-size"></span>
${btn('add', t('＋ 添加节点', '＋ Add step'))}
<button id="wf-reset">${t('恢复示例', 'Reset')}</button>
<button id="wf-load">${t('载入 workflow.json', 'Load workflow.json')}</button>
<input type="file" id="wf-file" hidden accept=".json">
</div>
</div>
<aside>
<div class="wf-controls"><strong>${t('节点设置', 'Node settings')}</strong><button id="wf-remove">${t('删除节点', 'Delete step')}</button></div>
<label>${t('节点名称', 'Step name')}<input id="wf-name" maxlength="32" autocomplete="off"></label>
<label>${t('处理方式', 'Operation')}<select id="wf-kind">
<option value="merge">${t('合并文本', 'Merge text')}</option><option value="lookup">${t('知识检索', 'Knowledge lookup')}</option><option value="match">${t('关键词判断', 'Keyword rule')}</option>
</select></label>
<label><span id="wf-label"></span><textarea id="wf-value" rows="3" maxlength="2000"></textarea></label>
<div id="wf-rule" hidden>
<label>${t('命中时输出', 'On match')}<input id="wf-yes" maxlength="256"></label>
<label>${t('未命中时输出', 'Otherwise')}<input id="wf-no" maxlength="256"></label>
</div>
<fieldset><legend>${t('上游节点', 'Upstream steps')}</legend><div id="wf-links"></div></fieldset>
<p>${t('拖动节点到下游节点，或勾选上游节点连线。无上游时使用工作流输入。每次合并最多保留 4,000 个字符。', 'Drag one node onto the next or select dependencies. Root nodes use the workflow input. Merge output is limited to 4,000 characters.')}</p>
</aside></div></fieldset>
<section aria-labelledby="wf-results-title">
<div class="wf-controls"><h2 id="wf-results-title">${t('运行结果', 'Run results')}</h2><span role="status" id="wf-status"></span></div>
<div id="wf-results"></div>
<p class="tool-empty wf-empty">${t('试运行后，这里会按节点显示耗时和输出。', 'Run the workflow to see each step’s duration and output.')}</p>
</section>
<details id="wf-preview" class="tool-disclosure"><summary>${t('查看项目代码', 'Project source')}</summary>
<nav id="wf-file-tabs" aria-label="${t('项目文件', 'Project files')}"></nav>
<div class="snippet"><div><span id="wf-filename"></span><button class="copy">${icon('copy')}${t('复制', 'Copy')}</button></div><pre tabindex="0"><code id="wf-code"></code></pre></div></details>
<h2>${t('在本机运行', 'Run locally')}</h2>
<p>${t('解压后进入项目目录。首次启动会联网安装锁定的依赖，运行当前工作流并输出 JSON。', 'Open the extracted directory. First run downloads the locked dependencies, runs the workflow and returns JSON.')}</p>
<div class="snippet"><div><span>${t('首次启动', 'First run')}</span><button class="copy">${icon('copy')}${t('复制', 'Copy')}</button></div><pre><code>npm run quickstart</code></pre></div>
<p>${t('更换输入后直接调用。项目内的 workflow.json 可重新载入编排器。刷新页面前请导出修改。', 'Run again with a different input. Reopen workflow.json to edit the graph. Export your work before refreshing.')}</p>
<div class="snippet"><div><span id="wf-entry"></span><button class="copy">${icon('copy')}${t('复制', 'Copy')}</button></div><pre tabindex="0"><code id="wf-command"></code></pre></div>
<a class="more" href="${home}articles/workflows/">${t('了解并行与重试', 'Learn about parallelism and retries')} ${icon('arrow')}</a>
<script type="module" src="${base}assets/flow.js?v=3"></script>
</main>`
}
