import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const styles = readFileSync(new URL('./standalone.css', import.meta.url), 'utf8').replace(/\r\n?/g, '\n')
const styleSource = (css) => `style-src 'sha256-${createHash('sha256').update(css).digest('base64')}'`

// The SDK renderer and release snapshot have one trusted style block each.
// Keep the transformation in the head and header, away from scripts and data.
function withNavigation(html, tool, marker, navigation) {
  const headEnd = html.indexOf('</head>')
  const headerEnd = html.indexOf('</header>', headEnd)
  const invalidMarkup = `Unexpected standalone preview markup: ${tool}`
  if (headEnd < 0 || headerEnd < 0) throw new Error(invalidMarkup)

  const head = html.slice(0, headEnd)
  const header = html.slice(headEnd, headerEnd)
  const root = /<html lang="[^"]+">/
  const style = head.match(/<style>([\s\S]*?)<\/style>/)
  if (!style || !root.test(head) || !header.includes(marker)) throw new Error(invalidMarkup)

  const previousStyleSource = styleSource(style[1])
  if (!head.includes(previousStyleSource)) throw new Error(`Unexpected standalone style policy: ${tool}`)
  const css = style[1] + '\n' + styles
  const styledHead = head
    .replace(root, (tag) => tag.slice(0, -1) + ` data-standalone="${tool}">`)
    .replace(previousStyleSource, styleSource(css))
    .replace(style[0], () => `<style>${css}</style>`)
  return styledHead + header.replace(marker, () => navigation) + html.slice(headerEnd)
}

function tourLinks(href, icon, video, gif) {
  return `<a href="${href}" target="_blank" rel="noopener">${icon('play')} ${video}</a>
      <a href="${href}-gif" target="_blank" rel="noopener">${icon('film')} ${gif}</a>`
}

export function onlineMarket(html, base, icon) {
  const language = '<button id="language"></button>'
  return withNavigation(
    html,
    'market',
    '<span id="local"></span>' + language,
    `${language}<nav class="standalone-nav" aria-label="DSH App SDK">
      <span id="local"><a class="standalone-back" href="${base}en/preview/">${icon('arrow')} Playground</a></span>
      <a class="standalone-zh" href="${base}preview/connect/">插件示例</a>
      <a class="standalone-en" href="${base}en/preview/connect/">Plugin starter</a>
      <span class="standalone-tours standalone-zh">${tourLinks(base + 'tours/#tour-plugins', icon, '演示视频', '演示动图')}</span>
      <span class="standalone-tours standalone-en">${tourLinks(base + 'en/tours/#tour-plugins', icon, 'Tour video', 'Animated GIF')}</span>
    </nav>`,
  )
}

export function onlineKnowledge(html, base, icon) {
  const actions = '<div class="actions" id="filebar"></div>'
  return withNavigation(
    html,
    'knowledge',
    actions,
    `${actions}
    <nav class="standalone-nav" aria-label="官网导航">
      <a class="standalone-back" href="${base}preview/">${icon('arrow')} 在线演练</a>
      <a href="${base}preview/quality/">知识评测</a>
      <a lang="en" href="${base}en/preview/">Playground</a>
      <a href="${base}preview/knowledge/offline.html" download>离线原件</a>
      <span class="standalone-tours">${tourLinks(base + 'tours/#tour-knowledge', icon, '演示视频', '演示动图')}</span>
      <span lang="en" class="standalone-tours">${tourLinks(base + 'en/tours/#tour-knowledge', icon, 'English video', 'English GIF')}</span>
    </nav>`,
  )
}
