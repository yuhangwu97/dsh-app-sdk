import { downloadProject } from './project.js'
import { validManifest } from './assets/batch-core.js'

const t = (zh, en) => (document.documentElement.lang.startsWith('zh') ? zh : en)
const $ = (id) => document.getElementById('batch-' + id)
const json = (data) => JSON.stringify(data, null, 2) + '\n'
const read = async (name) => {
  const r = await fetch(new URL(name, import.meta.url))
  if (!r.ok) throw Error()
  return r.text()
}
function item(tag, value, parent) {
  const node = document.createElement(tag)
  node.textContent = value
  parent.append(node)
  return node
}

const guide = t(
  `# DSH 插件批量检测

本地运行需要 Node.js 24.22.3+/26.13.1+、npm 和网络连接。项目的 app.mjs 使用仓库的批量检测逻辑，底层运行时和依赖固定在 package-lock.json。

1. 审查 plugin-batch.json 中的来源、参数和预期结果。settings.json 的 concurrency 可设为 1 到 4。
2. 执行 npm ci --ignore-scripts 安装 SDK，再用 npm start 预演。预演不执行第三方插件，也不会写入检测报告。
3. 核对依赖和权限后，在受限环境运行 npm start -- --trust 检测安装和工具发现。每个插件使用独立临时目录，但仍拥有进程获准的本机权限。
4. 只有确认样例调用不会产生意外写入时，才运行 npm start -- --trust --call。去掉 expectedText 将仅记录调用是否执行。仅提供 selector 的插件只检查工具发现。
5. 将生成的 compatibility.json 导入 https://yuhangwu97.github.io/dsh-app-sdk/preview/compatibility/#reports 查看。失败时返回非零状态，已完成的各项结果仍会保留。无效清单不会执行，也不会更新旧报告。

请勿在配置、参数和预期结果中填写密钥或客户资料。仅在一次检测中处理互相信任的来源。`,
  `# DSH plugin batch checks

Use Node.js 24.22.3+/26.13.1+, npm and network access. The entry point includes the batch logic from the repository and uses the runtime and dependencies pinned in package-lock.json.

1. Review plugin-batch.json. Set concurrency in settings.json to an integer from 1 to 4.
2. Run npm ci --ignore-scripts to install the SDK. Run npm start to preview without executing third-party plugins or updating any report.
3. Review dependencies and permissions. Run npm start -- --trust in a restricted environment for installation and discovery. Temporary project directories share the host process permissions.
4. Run npm start -- --trust --call only if the calls are safe to repeat. Without expectedText the check records execution only. Rows with just a selector stop at discovery.
5. Open compatibility.json in https://yuhangwu97.github.io/dsh-app-sdk/en/preview/compatibility/#reports. Failed checks produce a nonzero exit with a report. Invalid manifests stop before execution and leave any previous report unchanged.

Do not put secrets or personal data in settings, arguments or expectations. Group only mutually trusted sources.`,
)

async function mount() {
  const [samples, pins] = await Promise.all(
    ['batch-samples.json', 'plugin-pins.json'].map(async (file) => JSON.parse(await read(file))),
  )
  const { selectors, settings } = pins
  const initial = () => samples.map((r) => ({ ...r }))
  let rows = initial(),
    dirty = false,
    pending = false,
    unpinned = ''
  const download = $('download')
  const notice = $('message')
  function controls() {
    download.disabled = dirty || pending || !rows.length
    for (const control of ['query', 'clear', 'reset', 'pin']) $(control).disabled = dirty
    for (const btn of document.querySelectorAll('#batch-list button,#batch-options button'))
      btn.disabled = dirty
  }
  function draw() {
    dirty = false
    const list = $('list')
    list.replaceChildren()
    $('status').textContent = ''
    $('query').value = ''
    $('options').hidden = true
    $('revision').hidden = true
    $('count').textContent = t(`${rows.length} 项`, `${rows.length} selected`)
    $('json').value = json(rows)
    notice.textContent = ''
    for (const row of rows) {
      const line = item('div', '', list)
      const info = item('div', '', line)
      const [pin, sha] = row.selector.split('#')
      const name = item('strong', pin, info)
      name.title = row.selector
      item(
        'small',
        (sha ? sha.slice(0, 9) + ' · ' : '') +
          (row.tool ||
            (row.contextIncludes ? t('验证上下文', 'Context') : t('发现工具', 'Discovery'))),
        info,
      )
      const del = item('button', '×', line)
      del.type = 'button'
      del.setAttribute('aria-label', t('移除 ', 'Remove ') + row.selector)
      del.onclick = () => {
        rows = rows.filter((r) => r !== row)
        draw()
      }
    }
    if (!rows.length)
      item(
        'p',
        t('搜索并添加插件，或在下方粘贴清单。', 'Search above or paste a manifest below.'),
        list,
      )
    controls()
  }
  function add(selector) {
    const sample = samples.find((r) => r.selector === selector)
    const next = [...rows, sample || { selector, ...settings[selector] }]
    if (!validManifest(next)) {
      notice.textContent = t(
        '检查重复项和版本。每批最多 100 项。',
        'Check for duplicates and invalid versions. Maximum 100 entries.',
      )
      return
    }
    rows = next
    draw()
  }
  $('query').oninput = () => {
    const query = $('query').value.trim().toLowerCase()
    const options = $('options')
    $('revision').hidden = true
    options.hidden = !query
    options.replaceChildren()
    if (!query) return
    const hits = selectors.filter((s) => s.toLowerCase().includes(query)).slice(0, 7)
    if (!hits.length)
      item(
        'p',
        t('找不到时可编辑 JSON 添加固定版本。', 'Use the JSON editor to add an unlisted pin.'),
        options,
      )
    for (const pin of hits) {
      const button = item('button', pin, options)
      button.onclick = () => {
        if (!pin.startsWith('github:')) return add(pin)
        unpinned = pin
        $('revision').hidden = false
        $('revision').querySelector('strong').textContent = pin
        $('sha').value =
          samples.find((r) => r.selector.startsWith(pin + '#'))?.selector.split('#')[1] || ''
        options.hidden = true
        $('sha').focus()
      }
    }
  }
  $('pin').onclick = () => {
    const sha = $('sha').value.trim().toLowerCase()
    if (!/^[a-f0-9]{40}$/.test(sha)) {
      notice.textContent = t(
        '请输入完整的 40 位十六进制提交号。',
        'Enter a full 40-character hexadecimal commit.',
      )
      return
    }
    add(unpinned + '#' + sha)
  }
  $('reset').onclick = () => {
    rows = initial()
    draw()
  }
  $('clear').onclick = () => {
    rows = []
    draw()
  }
  $('json').oninput = () => {
    dirty = true
    notice.textContent = t(
      '编辑尚未应用。请应用清单或放弃编辑。',
      'Apply or discard your edits before downloading.',
    )
    controls()
  }
  $('undo').onclick = draw
  $('apply').onclick = () => {
    try {
      const next = JSON.parse($('json').value, (_, v) => {
        if (typeof v === 'number' && !Number.isFinite(v)) throw Error()
        return v
      })
      if (!validManifest(next)) throw Error()
      rows = next
      draw()
      $('custom').open = false
    } catch {
      notice.textContent = t(
        '检查 JSON、版本、重复项和工具参数。需要 1 至 100 项，GitHub 来源必须指定完整提交号。',
        'Check JSON, versions, duplicates and tool inputs. Use 1–100 rows and full GitHub commits.',
      )
    }
  }
  download.onclick = async () => {
    if (pending || dirty || !validManifest(rows)) return
    const manifest = json(rows)
    const settings = json({ concurrency: Number($('jobs').value) })
    pending = true
    controls()
    try {
      await downloadProject('dsh-plugin-batch', {
        'app.mjs': await read('batch-runner.txt'),
        'plugin-batch.json': manifest,
        'settings.json': settings,
        'README.md': guide + '\n',
        '.gitignore': 'node_modules/\ncompatibility.json\n.env*\n',
      })
      $('status').textContent = t(
        '项目已生成。请在新解压的目录中运行。',
        'Project ready. Run in the extracted directory.',
      )
    } catch {
      $('status').textContent = t(
        '下载失败，请检查网络后重试。',
        'Download failed. Check connectivity and retry.',
      )
    } finally {
      pending = false
      controls()
    }
  }
  draw()
}
mount().catch(() => {
  $('message').textContent = t(
    '无法载入清单，请刷新重试。',
    'Cannot load the manifest. Reload to try again.',
  )
})
