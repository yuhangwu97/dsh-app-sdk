export function flow({ t, base, home, icon }) {
  const btn = (id, label, primary = '') =>
    `<button type="button" id="wf-${id}" class="btn ${primary}">${label}</button>`
  return `<main id="main" class="wrap compact wf">
<link rel="stylesheet" href="${base}assets/flow.css">
<div class="breadcrumbs"><a href="${home}preview/">${t('开发预览', 'Developer preview')}</a> ${icon('next')} Workflow</div>
<h1>${t('可视化工作流编排', 'Workflow builder')}</h1>
<p>${t('从一条退货请求开始，调整节点与连线，在浏览器运行 SDK 并导出 Node.js 项目。仅使用示例数据，无需模型密钥。', 'Start with a return request. Edit nodes and connections, run the SDK locally and export a Node.js project. Use sample data only. No model key required.')}</p>
<p id="wf-loading" role="status">${t('正在加载编排器…', 'Loading the workflow editor…')}</p>
<fieldset id="wf-editor" disabled aria-label="${t('工作流编辑区', 'Workflow editor')}">
<div class="wf-bar">
<label>${t('输入', 'Input')} <input id="wf-input" maxlength="256"></label>
<label>${t('并发上限', 'Concurrency')} <select id="wf-limit"><option>1</option><option>2</option><option>3</option><option>4</option></select></label>
${btn('add', t('＋ 添加节点', '＋ Add step'))}
${btn('run', icon('play') + t('试运行', 'Run'), 'primary')}
${btn('zip', icon('download') + t('导出项目', 'Export ZIP'))}
</div>
<div id="wf-alert" role="alert"></div>
<div class="wf-layout">
<div class="wf-work">
<div id="wf-board" tabindex="0"><div id="wf-graph"></div></div>
<div class="wf-controls">
<span id="wf-size"></span>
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
<div class="wf-controls"><h2>${t('运行结果', 'Run results')}</h2><span role="status" id="wf-status"></span></div>
<div id="wf-results"></div>
<details><summary>${t('查看 SDK 代码', 'View SDK code')}</summary>
<div class="snippet"><div><span>app.mjs</span><button class="copy">${icon('copy')}${t('复制', 'Copy')}</button></div><pre><code id="wf-code"></code></pre></div></details>
<p>${t('解压项目，在 Node.js 24.9+ 环境依次运行 npm ci --ignore-scripts 和 npm start。载入导出的 workflow.json 可继续编辑。更改只保留到页面刷新。', 'Extract the ZIP. Use Node.js 24.9+ to run npm ci --ignore-scripts and then npm start. Reload workflow.json to resume editing. Refreshing clears your changes.')}</p>
<a class="more" href="${home}articles/workflows/">${t('了解并行与重试', 'Learn about parallelism and retries')} ${icon('arrow')}</a>
<script type="module" src="${base}assets/flow.js?v=2"></script>
</main>`
}
