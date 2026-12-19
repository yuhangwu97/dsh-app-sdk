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
        duration: 36,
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
const timedLabel = (t, label, duration) =>
  t(`${label}（${duration} 秒视频）`, `${label} (${duration}-second video)`)

function featureTour(c, id) {
  const { t, base } = c
  const accessDemo = id === 'sdk-access'
  if (id === 'sdk-overview' || accessDemo) {
    const [overview, order, denied] = homeTour(c).items
    const title = t('SDK 介绍', 'SDK overview')
    const gif = accessDemo ? denied : order
    return {
      id,
      title: accessDemo ? gif.title : title,
      items: [
        { ...overview, title, name: title },
        { ...gif, name: t(`${gif.title}动图`, `${gif.title} GIF`) },
      ],
    }
  }
  const topic = catalog[id]
  const asset = `${base}assets/tour/features/${id}-${t('zh', 'en')}`
  const description = t(...topic.summary)
  return {
    id,
    title: t(...(topic.demoTitle ?? topic.title)),
    items: [
      { key: `${id}-video`, title: videoLabel(t), description, url: `${asset}.mp4`, poster: `${asset}.webp`, icon: 'play', duration: 16 },
      { key: `${id}-gif`, title: gifLabel(t), description, url: `${asset}.gif`, icon: 'film', width: 720, height: 405 },
    ],
  }
}

export function tourLink({ icon, esc }, item, id, { label = item.title, name, duration = item.duration, className } = {}) {
  return `<a id="${id}"${className ? ` class="${className}"` : ''} href="${esc(item.url)}" data-tour-open="${item.key}"${name ? ` aria-label="${esc(name)}"` : ''}>${icon(item.icon)} <span>${esc(label)}</span>${duration ? ` <time datetime="PT${duration}S">0:${duration}</time>` : ''}</a>`
}

export function featureTourLinks(c, id, { anchor = 'tour', showTitle = false } = {}) {
  const { t, esc } = c
  const { title, items: [video, gif] } = featureTour(c, id)
  const label = video.name ? t(`观看 ${video.name}`, `Watch the ${video.name}`) : t('观看演示', 'Watch demo')
  const context = id === 'docs' || id === 'articles' ? t('辅助演示', 'Supporting demo') : t('相关演示', 'Related demo')
  return `<div class="tour-links" role="group" aria-label="${esc(title)}">
    ${showTitle ? `<span class="tour-label">${context} · ${esc(title)}</span>` : ''}
    ${tourLink(c, video, anchor, {
      label,
      name: timedLabel(t, video.name ? label : `${label} · ${title}`, video.duration),
    })}
    ${tourLink(c, gif, `${anchor}-gif`, { label: gif.name ?? gif.title, name: gif.name ?? `${gif.title} · ${title}` })}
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
      const name = item.name ?? (id === 'home' ? item.title : `${title} · ${medium}`)
      const original = item.poster ? t('打开原视频', 'Open video file') : t('打开原动图', 'Open GIF file')
      return `<template data-tour-panel="${item.key}" data-tour-group="${id}" data-title="${esc(id === 'home' ? title : name)}">
        ${item.poster
          ? `<video controls playsinline preload="none" data-src="${esc(item.url)}" data-poster="${esc(item.poster)}" width="1280" height="720" aria-label="${esc(name)}"></video>
        <button class="tour-play" type="button" aria-label="${t('播放视频', 'Play video')}" hidden>${icon('play')}</button>`
          : `<img data-src="${esc(item.url)}" width="${item.width}" height="${item.height}" alt="${esc(name)}">`}
        <div class="tour-meta">
          <span class="tour-status" role="status" hidden></span>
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
          const { title: demoTitle, items: [video, gif] } = featureTour(c, id)
          const title = t(...topic.title)
          return `<li>
            <a class="tour-cover" id="${tourAnchor(id)}" data-tour-open="${video.key}" href="${esc(video.url)}"
              aria-label="${esc(timedLabel(t, t(`观看演示 · ${demoTitle}`, `Watch demo · ${demoTitle}`), video.duration))}">
              <img src="${esc(video.poster)}" alt="" width="1280" height="720" loading="lazy">
              <time datetime="PT${video.duration}S">${icon('play')} 0:${video.duration}</time>
            </a>
            <h3>${esc(title)}</h3>
            <p>${esc(t(...topic.summary))}</p>
            <div class="tour-directory-actions">
              ${tourLink(c, gif, tourAnchor(id) + '-gif', { className: 'tour-feature-link', label: t('查看动图', 'View GIF'), name: t(`查看动图 · ${demoTitle}`, `View GIF · ${demoTitle}`) })}
              ${id === 'search'
                ? `<a class="tour-feature-link" href="${esc(href)}" data-site-search aria-haspopup="dialog" aria-controls="find">${t('打开搜索', 'Open search')} ${icon('search')}</a>`
                : `<a class="tour-feature-link" href="${esc(href)}" aria-label="${esc(t(`打开功能 · ${title}`, `Open feature · ${title}`))}">${t('打开功能', 'Open feature')} ${icon('arrow')}</a>`}
            </div>
          </li>`
        }).join('')}
      </ul>
    </section>`).join('')}
  </main>`
}
