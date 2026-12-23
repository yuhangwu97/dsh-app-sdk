import { previewDownload } from './preview-download.mjs'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { directorySelector, renderPage } from '../src/tooling/plugins/market-page.ts'
import { clients, starterPackage } from './assets/starter.js'
import { build } from 'esbuild'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { toolHeader } from './tool-nav.mjs'

// Only read inert data from the checksum-verified directory. The original release
// stays downloadable. Re-render the online edition with the same SDK renderer.
export function buildDirectory({ bytes, source, put }) {
  const block = bytes
    .toString('utf8')
    .match(/<script id="data" type="application\/json">([\s\S]*?)<\/script>/)
  if (!block) throw Error('No directory data found in the pinned release')
  const data = JSON.parse(block[1])
  const digest = (value) => createHash('sha256').update(value).digest('base64')
  const online = renderPage(data, digest, true)
  put('preview/plugins/index.html', online)
  const selectors = new Set()
  const settings = {}
  const bundled = ['plugins', 'community-plugins', 'dsh-plugins'].flatMap((file) =>
    JSON.parse(source('examples/' + file + '.json')),
  )
  for (const item of data.items) {
    const selector = directorySelector(item)
    if (!selector) continue
    selectors.add(selector)
    const { catalog } = item
    if (catalog) {
      const match = bundled.find(
        (p) => p.id === catalog.id && p.package === catalog.package && p.version === catalog.version,
      )
      // Keep only explicit host-provided settings. Do not copy catalog metadata,
      // probes or configuration strings from a marketplace into project files.
      if (match?.config || match?.contextIncludes)
        settings[selector] = { config: match.config, contextIncludes: match.contextIncludes }
    }
  }
  put('assets/plugin-pins.json', JSON.stringify({ selectors: [...selectors].sort(), settings }))
}

export async function buildConnect(out, options) {
  await buildStarterLock(options)
  const names = ['main.go', 'main.py', 'verify.mjs']
  options.put(
    'assets/plugin-clients.json',
    JSON.stringify(
      Object.fromEntries(names.map((file) => [file, options.source('site/starters/' + file)])),
    ),
  )
  await build({
    entryPoints: Object.fromEntries(
      ['connect', 'templates', 'flow', 'batch'].map((name) => [
        name,
        fileURLToPath(new URL('./' + name + '-ui.js', import.meta.url)),
      ]),
    ),
    outdir: join(out, 'assets'),
    alias: { zod: fileURLToPath(new URL('./node_modules/zod/index.js', import.meta.url)) },
    external: ['./demo.js', './flow-core.js*'],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    minify: true,
  })
}

export function connector(ctx) {
  const { t, home, base, icon, version, esc, receipts, communityDate } = ctx
  const names = {
    calc: t('表达式计算', 'Calculator'),
    pace_calc: t('配速换算', 'Running pace'),
    count_text: t('中英文计数', 'Word count'),
    convert_unit: t('单位换算', 'Unit conversion'),
  }
  return `<main class="wrap compact preview-tool builder" id="main">
  ${toolHeader(ctx, 'connect', {
    stylesheet: 'connect.css',
    title: t('插件示例项目', 'Plugin starter'),
    description: t('选择插件和语言，在浏览器生成项目 ZIP，解压后在本机安装和调用。', 'Choose a plugin and language. Download a project ZIP to install and run locally.'),
  })}
  <noscript>${t('请启用 JavaScript 以在浏览器内生成文件。', 'Enable JavaScript to generate files locally.')}</noscript>
  <div id="loading" class="tool-empty" role="status">${t('正在读取版本清单…', 'Reading the version catalog…')}</div>
  <div class="kit" hidden>
    <aside class="picker">
      <label for="find-pin">${t('选择插件', 'Choose a plugin')}</label>
      <div class="pin-filter tool-search">${icon('search')}<input id="find-pin" type="search" maxlength="1024" autocomplete="off" placeholder="${t('包名或 GitHub 仓库', 'Package or GitHub repo')}"></div>
      <div class="pin-hits" hidden></div>
      <div class="sample-options"><div class="pin-label">${t('历史示例', 'History')} · ${communityDate}</div>
      ${receipts.calls.map((item) => `<a data-sample="${esc(item.selector)}" href="#${encodeURIComponent(item.selector)}"><span>${esc(names[item.tool] || item.tool)}</span><code>${esc(item.tool)}</code>${icon('next')}</a>`).join('')}
      </div>
      <a class="more" href="${base}preview/plugins/">${t('按用途浏览插件市场', 'Browse by category')} ${icon('arrow')}</a>
    </aside>
    <section class="project tool-panel">
      <div class="bad-pin tool-error" hidden role="alert">${t('此来源不在本版可生成项目的清单中。请核对链接，或从列表中选择一个插件。', 'This selection is unavailable in the current release. Check the link or choose another plugin.')}</div>
      <div class="selection" hidden>
        <div class="selected-top"><span id="provider"></span><span id="proof"></span><span class="kit-version">SDK ${esc(version)}</span></div>
        <h2 id="pin-name"></h2>
        <a id="inspect" rel="noreferrer" target="_blank">${t('查看插件来源', 'Inspect plugin source')} ${icon('open')}</a>
        <fieldset class="client-picker"><legend>${t('项目语言', 'Client language')}</legend>
          <div>${Object.entries(clients)
            .map(
              ([key, c]) =>
                `<label><input type="radio" name="client" value="${key}"><span>${c.label}</span></label>`,
            )
            .join('')}</div>
          <p id="kit-runtime"></p><p>${t('各语言使用标准库，通过本地 Node.js 进程运行 DSH 插件，无需部署网关。', 'Each client uses its standard library and a local Node.js process for DSH. No gateway required.')}</p>
        </fieldset>
        <div id="commit-row" hidden><label for="commit">${t('GitHub 提交号', 'GitHub commit SHA')}</label>
          <input class="field" id="commit" spellcheck="false" maxlength="128" placeholder="${t('可选，粘贴完整的 40 位提交号', 'Optional 40-character SHA')}">
          <p>${t('留空时，先在本机预演并审查提交，再将完整提交号传给安装脚本。', 'If blank, preview locally and review the commit before passing its full SHA to setup.')}</p>
          <a id="use-sample" class="more" hidden>${t('使用实测提交和参数', 'Load the tested commit and inputs')} ${icon('arrow')}</a></div>
        <div id="context-note" hidden>${t('此插件只注入上下文。安装时 SDK 会验证指定的上下文标记，没有可直接调用的工具。', 'This extension provides context only. The SDK verifies its marker at setup. There is no direct tool call.')}</div>
        <div id="argument-form">
          <div class="label-row"><label for="method">${t('工具名', 'Tool name')}</label><button type="button" id="reset-kit">${t('重置参数', 'Reset inputs')}</button></div>
          <input class="field" id="method" maxlength="64" spellcheck="false" placeholder="${t('可留空，安装后通过 npm start 查看', 'Optional. Run npm start to discover tools')}">
          <label for="arguments">${t('调用参数', 'Arguments')} <small>args.json</small></label>
          <textarea class="field" id="arguments" rows="4" spellcheck="false" maxlength="64000"></textarea>
          <p>${t('参数会写进下载文件。请使用合成数据，避免填写凭据、个人信息或客户资料。', 'Arguments are saved in the ZIP. Use synthetic values only. Omit credentials, personal and customer data.')}</p>
        </div>
        <details id="historical" class="tool-disclosure" hidden><summary>${t('查看历史调用回执', 'View recorded invocation')} · ${communityDate}</summary><pre tabindex="0"></pre></details>
        <p id="kit-error" class="tool-error" role="alert"></p>
        <div class="kit-controls tool-actions"><button type="button" class="btn primary" id="save-kit">${icon('download')} ${t('下载项目', 'Download')} <span id="kit-language"></span> ZIP</button>
        <button type="button" class="btn" id="view-kit" aria-expanded="false" aria-controls="files">${icon('source')} ${t('查看项目文件', 'View files')}</button></div>
        <div class="tool-status" role="status" id="kit-note"></div>
        <div id="files" hidden><nav aria-label="${t('项目文件', 'Project files')}"></nav><div class="snippet"><div><span></span><button type="button" class="copy">${icon('copy')}${t('复制', 'Copy')}</button></div><pre tabindex="0"><code></code></pre></div></div>
        <section id="local-steps"><h3>${t('在本机运行', 'Run locally')}</h3>
          <div id="fast-path">
          <p>${t('先审查插件来源、依赖与参数。在解压目录运行以下命令会安装依赖并执行第三方代码。带 --call 时还会实际调用工具。', 'Review source, dependencies and arguments. This command installs dependencies and runs third-party code in the extracted folder. With --call it also invokes the tool.')}</p>
          <div class="snippet"><div><span>${t('信任后运行一次', 'Run once after review')}</span><button type="button" class="copy">${icon('copy')}${t('复制', 'Copy')}</button></div><pre tabindex="0"><code id="fast-cmd"></code></pre></div></div>
          <details id="manual-steps"><summary>${t('分步预演与安装', 'Preview and install step by step')}</summary>
          <p>${t('解压 ZIP，进入包含 package.json 的目录。使用 Node.js 24.22.3+/26.13.1+（DSH 运行时；宿主模式支持 22+），先核对来源，检查预演结果。', 'Extract the ZIP and open the folder containing package.json. Use Node.js 24.22.3+/26.13.1+ (DSH runtime; host mode supports 22+) to preview the source.')}</p>
          <div class="snippet"><div><span>${t('准备与预演', 'Install SDK & preview')}</span><button class="copy" type="button">${icon('copy')}${t('复制', 'Copy')}</button></div><pre><code>npm ci --ignore-scripts
npm run preview</code></pre></div>
          <p id="trust-hint"></p>
          <div class="snippet"><div><span>${t('审核通过后执行', 'After review')}</span><button type="button" class="copy">${icon('copy')}${t('复制', 'Copy')}</button></div><pre tabindex="0"><code id="setup-cmd"></code></pre></div>
          </details>
          <a class="more" id="check-link" href="${home}preview/compatibility/">${t('查看 compatibility.json 报告', 'Inspect compatibility.json')} ${icon('arrow')}</a>
          <p id="call-hint"></p>
          <div class="snippet" id="call-block"><div><span>${t('单独调用', 'Direct invocation')}</span><button type="button" class="copy">${icon('copy')}${t('复制', 'Copy')}</button></div><pre tabindex="0"><code id="call-cmd"></code></pre></div>
          <a class="more" href="${home}articles/plugins/">${t('了解安装与回执校验原理', 'How installation and receipts work')} ${icon('arrow')}</a>
        </section>
      </div>
    </section>
  </div>
  <script type="module" src="${base}assets/connect.js?v=2"></script>
  </main>`
}

// The starter is a consumer of the published tarball. Reuse its production
// dependency tree without resolving hundreds of ranges in every new project.
async function buildStarterLock({ config, source, put }) {
  const { version, sourceLockSha256, sdkIntegrity } = config
  const hash = (data) => createHash('sha256').update(data).digest('hex')
  let lockBytes = Buffer.from(source('package-lock.json'))
  if (hash(lockBytes) !== sourceLockSha256) {
    // main can advance independently of the preview version.
    const releaseDir = process.env.DSH_RELEASE_DIR
    let localLock
    if (releaseDir) {
      try {
        localLock = readFileSync(join(releaseDir, 'package-lock.json'))
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
    }
    const url =
      'https://raw.githubusercontent.com/yuhangwu97/dsh-app-sdk/v' + version + '/package-lock.json'
    lockBytes = localLock ?? (await previewDownload(url, 30000))
  }
  if (hash(lockBytes) !== sourceLockSha256) throw Error('Release lockfile checksum mismatch')
  const { packages } = JSON.parse(lockBytes.toString('utf8'))
  const { name, devDependencies, ...sdk } = packages['']
  const app = starterPackage(version)
  const resolved = app.dependencies[name]
  if (!resolved || sdk.version !== version || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(sdkIntegrity)) {
    throw Error('Release metadata does not match the selected SDK')
  }
  const lock = {
    name: app.name,
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': { name: app.name, dependencies: app.dependencies, engines: app.engines },
      ['node_modules/' + name]: { ...sdk, resolved, integrity: sdkIntegrity },
      ...Object.fromEntries(Object.entries(packages).filter(([path, item]) => path && !item.dev)),
    },
  }
  put('assets/starter-' + version + '.lock.json', JSON.stringify(lock, null, 2) + '\n')
}
