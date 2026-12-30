import { pageTourLinks } from './tours.mjs'

const tools = {
  connect: ['插件示例', 'Plugin starter', 'compatibility'],
  compatibility: ['插件兼容性', 'Plugin compatibility', 'connect'],
  workflow: ['工作流编排', 'Workflow builder', 'templates'],
  templates: ['企业应用模板', 'App templates', 'workflow'],
  pilots: ['行业试点', 'Industry pilots', 'acceptance'],
  deploy: ['私有化部署', 'Private deployment', 'acceptance'],
  acceptance: ['企业验收', 'Enterprise checks', 'quality'],
  'knowledge-preview': ['统一知识库', 'Unified knowledge', 'quality'],
  quality: ['知识评测', 'Knowledge evaluation', 'acceptance'],
}

export function toolHeader(
  c,
  current,
  { stylesheet, title, description, actions, meta },
) {
  const { t, home, base, icon } = c
  const [zh, en, related] = tools[current]
  const menu = Object.entries(tools)
    .map(([path, [zh, en]]) =>
      `<a href="${home}preview/${path}/"${path === current ? ' aria-current="page"' : ''}>${t(zh, en)}</a>`,
    )
    .join('')
  const [relatedZh, relatedEn] = tools[related]
  return `<link rel="stylesheet" href="${base}assets/tools.css">
  <link rel="stylesheet" href="${base}assets/${stylesheet}">
  <nav class="tool-nav" aria-label="${t('预览工具', 'Preview tools')}">
    <a class="tool-home" href="${home}preview/">${icon('next')} ${t('在线演练', 'Playground')}</a>
    <details class="tool-switch">
      <summary aria-label="${t(`切换预览工具，当前为${zh}`, `Switch preview tool. Current tool is ${en}.`)}">${t(zh, en)} ${icon('down')}</summary>
      <div class="tool-menu">${menu}</div>
    </details>
    <div class="tool-related"><span>${t('相关工具', 'Related')}</span> <a href="${home}preview/${related}/">${t(relatedZh, relatedEn)} ${icon('arrow')}</a></div>
  </nav>
  <div class="tool-intro">
    <h1>${title}</h1>
    <p>${description}</p>
    ${pageTourLinks(c, `preview/${current}/`)}
    ${meta ? `<p class="tool-meta">${meta}</p>` : ''}
    ${actions ? `<div class="tool-actions">${actions}</div>` : ''}
  </div>`
}
