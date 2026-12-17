import { clients } from './assets/starter.js'

// Keep the landing page usable without JS. Only display calls from the pinned release report.
export function pluginFinder({ t, home, base, icon, esc, receipts, communityDate }) {
  const names = {
    calc: t('表达式计算', 'Calculator'),
    pace_calc: t('跑步配速', 'Running pace'),
    count_text: t('中英文计数', 'Word count'),
    convert_unit: t('单位换算', 'Unit conversion'),
  }
  const examples = receipts.calls.map(({ selector, tool }) => {
    const source = selector.startsWith('github:') ? selector.split('#')[0] : selector
    return `<a href="${home}preview/connect/#${encodeURIComponent(selector)}">
      <strong>${esc(names[tool] || tool)}${icon('arrow')}</strong><code>${esc(source)}</code></a>`
  }).join('')
  return `<link rel="stylesheet" href="${base}assets/plugin-finder.css">
    <div class="plugin-finder">
      <div class="plugin-filter" hidden>
        <label>${icon('search')}<input type="search" maxlength="128" autocomplete="off"
          aria-label="${t('搜索 DSH 插件', 'Search DSH plugins')}"
          placeholder="${t('搜索包名或 GitHub 仓库，例如 calc', 'Find a package or GitHub repository, e.g. calc')}"></label>
        <select aria-label="${t('示例项目语言', 'Starter language')}">
          ${Object.entries(clients).map(([id, client]) => `<option value="${id}">${client.label}</option>`).join('')}
        </select>
      </div>
      <p role="status">${t('选一个示例生成项目', 'Pick a starter project')} · ${t('历史调用记录', 'Sample runs')} ${communityDate}</p>
      <div class="plugin-options">${examples}</div>
      <div class="plugin-results" hidden></div>
      <p>${t('仅生成项目文件。安装前请审核插件源码、版本和依赖。', 'Generates files only. Review the plugin source, version and dependencies before installing.')}</p>
    </div><script type="module" src="${base}assets/plugin-finder.js"></script>`
}
