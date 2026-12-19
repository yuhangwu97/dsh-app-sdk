import { catalog, topicFor } from './tour-catalog.mjs'

const groups = [
  ['build', ['开发与编排', 'Build and automate'], ['playground', 'workflow', 'templates', 'plugins', 'connect', 'batch']],
  ['rollout', ['评测与交付', 'Evaluate and deploy'], ['compatibility', 'quality', 'knowledge', 'pilots', 'deploy', 'acceptance']],
  ['guides', ['文档与参考', 'Docs and reference'], ['docs', 'reference', 'openapi', 'articles', 'search']],
]
export const tourIds = groups.flatMap(([, , ids]) => ids)
export const directoryTitle = ['功能演示', 'Feature demos']
export const directoryDescription = ['每段视频 16 秒。也可以直接看动图，再打开对应工具试一试。', 'Watch a 16-second video or a looping GIF, then try the feature.']
export const tourAnchor = (id) => `tour-${id}`

export function homeTour({ t, base }) {
  const assets = `${base}assets/tour/`
  const locale = t('zh', 'en')
  return {
    id: 'home',
    title: t('DSH App SDK 演示', 'DSH App SDK demo'),
    items: [
      {
        key: 'overview',
        url: `${assets}overview-${locale}.mp4`,
        poster: `${assets}poster-${locale}.webp`,
        title: t('介绍视频', 'Overview'),
        description: t('安装 SDK，再用一笔合成订单试跑退货工作流。', 'Install the SDK and run a return workflow with a synthetic order.'),
        icon: 'play',
      },
      {
        key: 'order',
        url: `${assets}order-${locale}.gif`,
        title: t('退货判断', 'Return check'),
        description: t('并行查询退货政策和签收日期。签收已过 3 天，7 天退货期还剩 4 天。', 'Check the policy and delivery date in parallel. The order arrived 3 days ago, leaving 4 days in the 7-day return window.'),
        icon: 'workflow',
        width: 800,
        height: 450,
      },
      {
        key: 'denied',
        url: `${assets}denied-${locale}.gif`,
        title: t('权限拦截', 'Access denied'),
        description: t('另一位用户查询同一笔订单时被拒绝，流程跳过回复草稿。', 'Access is denied when another user looks up the same order, so the workflow skips the reply draft.'),
        icon: 'shield',
        width: 800,
        height: 450,
      },
    ],
  }
}

const videoLabel = (t) => t('视频', 'Video')
const gifLabel = (t) => t('动图', 'GIF')

function featureTour({ t, base }, id) {
  const topic = catalog[id]
  const asset = `${base}assets/tour/features/${id}-${t('zh', 'en')}`
  const description = t(...topic.summary)
  return {
    id,
    title: t(...topic.title),
    items: [
      { key: `${id}-video`, title: videoLabel(t), description, url: `${asset}.mp4`, poster: `${asset}.webp`, icon: 'play' },
      { key: `${id}-gif`, title: gifLabel(t), description, url: `${asset}.gif`, icon: 'film', width: 720, height: 405 },
    ],
  }
}

export function tourLink({ icon, esc }, item, id, { label = item.title, name, duration, className } = {}) {
  return `<a id="${id}"${className ? ` class="${className}"` : ''} href="${esc(item.url)}" data-tour-open="${item.key}"${name ? ` aria-label="${esc(name)}"` : ''}>${icon(item.icon)} <span>${esc(label)}</span>${duration ? ` <time datetime="PT${duration}S">0:${duration}</time>` : ''}</a>`
}

export function featureTourLinks(c, id, { anchor = 'tour', showTitle = false } = {}) {
  const { t, esc } = c
  const { title, items: [video, gif] } = featureTour(c, id)
  return `<div class="tour-links" role="group" aria-label="${esc(title)}">
    ${showTitle ? `<span class="tour-label">${t('相关演示', 'Related demo')} · ${esc(title)}</span>` : ''}
    ${tourLink(c, video, anchor, {
      label: t('观看演示', 'Watch demo'),
      name: t(`观看${title}演示（16 秒视频）`, `Watch ${title} demo (16-second video)`),
      duration: 16,
    })}
    ${tourLink(c, gif, `${anchor}-gif`, { name: `${gif.title} · ${title}` })}
  </div>`
}

export function pageTourLinks(c, path, options) {
  return featureTourLinks(c, topicFor(path), options)
}

export function pageTourDialog(c, path) {
  const { t, esc, icon } = c
  const ids = path === 'tours/' ? tourIds : [topicFor(path)]
  const tours = path ? ids.map((id) => featureTour(c, id)) : [homeTour(c)]
  if (path === 'preview/compatibility/') tours.push(featureTour(c, 'batch'))
  return `<dialog id="tour-player" aria-labelledby="tour-title">
    <div class="tour-head">
      <h2 id="tour-title">${esc(tours.length === 1 ? tours[0].title : t(...directoryTitle))}</h2>
      <button type="button" data-tour-close aria-label="${t('关闭演示', 'Close demo')}" autofocus>${icon('close')}</button>
    </div>
    ${tours.map(({ id, items }) => `<div class="tour-picker" data-tour-group="${id}" role="group" aria-label="${t('选择演示', 'Choose a demo')}" hidden>
      ${items.map((item) => `<button type="button" data-tour-select="${item.key}" aria-controls="tour-panel" aria-pressed="false">${esc(item.title)}</button>`).join('')}
    </div>`).join('')}
    <div class="tour-panel" id="tour-panel"></div>
    ${tours.map(({ id, title, items }) => items.map((item) => {
      const medium = item.poster ? videoLabel(t) : gifLabel(t)
      const name = id === 'home' ? item.title : `${title} · ${medium}`
      const original = item.poster ? t('打开原视频', 'Open video file') : t('打开原动图', 'Open GIF file')
      return `<template data-tour-panel="${item.key}" data-tour-group="${id}" data-title="${esc(id === 'home' ? title : name)}">
        ${item.poster
          ? `<video controls playsinline preload="none" data-src="${esc(item.url)}" data-poster="${esc(item.poster)}" width="1280" height="720" aria-label="${esc(name)}"></video>`
          : `<img data-src="${esc(item.url)}" width="${item.width}" height="${item.height}" alt="${esc(name)}">`}
        <div class="tour-meta">
          <p>${esc(item.description)}</p>
          <a href="${esc(item.url)}" target="_blank" rel="noopener">${original} ${icon('open')}</a>
        </div>
      </template>`
    }).join('')).join('')}
  </dialog>`
}

export function toursDirectory(c) {
  const { t, esc, home, base, icon } = c
  return `<main id="main" class="wrap compact tours-directory">
    <div class="intro">
      <h1>${t(...directoryTitle)}</h1>
      <p>${t(...directoryDescription)}</p>
    </div>
    ${groups.map(([group, title, ids]) => `<section aria-labelledby="tour-group-${group}">
      <h2 id="tour-group-${group}">${t(...title)}</h2>
      <ul class="tour-directory-list" role="list">
        ${ids.map((id) => {
          const topic = catalog[id]
          const href = (id === 'plugins' || id === 'knowledge' ? base : home) + topic.path
            + (id === 'plugins' ? '?lang=' + t('zh', 'en') : '')
          const [video, gif] = featureTour(c, id).items
          const title = t(...topic.title)
          return `<li>
            <a class="tour-cover" id="${tourAnchor(id)}" data-tour-open="${video.key}" href="${esc(video.url)}"
              aria-label="${esc(t(`观看${title}演示（16 秒视频）`, `Watch ${title} demo (16 seconds)`))}">
              <img src="${esc(video.poster)}" alt="" width="1280" height="720" loading="lazy">
              <time datetime="PT16S">${icon('play')} 0:16</time>
            </a>
            <h3>${esc(title)}</h3>
            <p>${esc(t(...topic.summary))}</p>
            <div class="tour-directory-actions">
              ${tourLink(c, gif, tourAnchor(id) + '-gif', { className: 'tour-feature-link', label: t('查看动图', 'View GIF'), name: t(`查看${title}动图`, `View ${title} GIF`) })}
              ${id === 'search'
                ? `<a class="tour-feature-link" href="${esc(href)}" data-site-search aria-haspopup="dialog" aria-controls="find">${t('打开搜索', 'Open search')} ${icon('search')}</a>`
                : `<a class="tour-feature-link" href="${esc(href)}" aria-label="${esc(t(`打开${title}`, `Open ${title}`))}">${t('打开功能', 'Open feature')} ${icon('arrow')}</a>`}
            </div>
          </li>`
        }).join('')}
      </ul>
    </section>`).join('')}
  </main>`
}
