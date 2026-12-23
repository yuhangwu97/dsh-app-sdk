import { markdownKnowledge } from '../src/knowledge/adapters/memory.ts'
import { downloadProject } from './project.js'

const t = (zh, en) => (document.documentElement.lang.startsWith('zh') ? zh : en)
const choices = [...document.querySelectorAll('.hub-options [data-kind]')]
const panels = [...document.querySelectorAll('.hub [data-app]')]
const readme = (title, next, id) => `# ${title}

${t('在解压后的项目目录中使用 Node.js 24.22.3+/26.13.1+（DSH 运行时；宿主模式支持 22+）和 npm。安装时需联网，运行示例无需密钥。', 'Use Node.js 24.22.3+/26.13.1+ (DSH runtime; host mode supports 22+) and npm in the extracted folder. Installation needs network access. Running the example needs no credentials.')}

\`\`\`sh
npm ci --ignore-scripts
npm start
\`\`\`

${t('修改 input.json 后再次执行 npm start。每次启动都会重建示例数据。只使用虚构数据。', 'Edit input.json and run npm start again. Each run uses fresh sample state. Use synthetic data only.')}

${
  id === 'approval'
    ? t(
        'cents 单位为分，范围 1 到 100000。decision 可设为 pending、approve 或 reject。只有同意后才会在内存中记账。',
        'Set cents between 1 and 100000 and decision to pending, approve or reject. Only approval records an entry in memory.',
      )
    : id === 'support'
      ? t(
          'order 支持 A41 和 B12。windowDays 为 1 到 365 的整数。示例校验订单归属，调用退货工具并输出草稿和调用回执。',
          'Use order A41 or B12 and an integer windowDays from 1 to 365. The app verifies ownership, calls the return tool and prints a draft with receipts.',
        )
      : t(
          'markdown 为手册原文。query 应包含文档中的关键词。若未匹配到可见片段，示例会停止回答。',
          'Enter handbook text in markdown and a matching search phrase in query. The example stops if it finds no visible matching passage.',
        )
}

${next}
${
  id === 'approval'
    ? ''
    : t(
        '\n默认使用本地脚本模型。仅在确认可向 DeepSeek 发送示例输入、文档片段或工具结果后，在服务端环境设置 DEEPSEEK_API_KEY，执行 npm start -- --live。在线调用可能产生费用，切勿将密钥写入项目。',
        '\nThe default model is scripted. Only if approved to share inputs, passages or tool output with DeepSeek, set DEEPSEEK_API_KEY in the server environment and run npm start -- --live. Charges may apply. Keep credentials out of project files.',
      )
}
`

async function preview(id, form) {
  const data = new FormData(form)
  if (id === 'knowledge') {
    const markdown = data.get('markdown').trim()
    const query = data.get('query').trim()
    const who = { tenant: 'demo', user: 'staff' }
    const knowledge = markdownKnowledge()
    let hit
    try {
      knowledge.upsert({
        tenant: who.tenant,
        readers: [who.user],
        id: 'handbook',
        revision: '1',
        markdown,
      })
      ;[hit] = await knowledge.search(query, who, 1)
    } catch {
      throw Error(t('请填写手册正文和可检索的关键词。', 'Enter body text and a searchable phrase.'))
    }
    if (!hit)
      throw Error(t('未命中文档。试试手册中出现过的词。', 'No match. Try a term in the handbook.'))
    return { input: { markdown, query }, text: hit.text }
  }
  if (id === 'support') {
    const order = data.get('order')
    const windowDays = Number(data.get('windowDays'))
    if (!form.checkValidity() || !['A41', 'B12'].includes(order))
      throw Error(t('期限应为 1 至 365 的整数。', 'Use a whole number of days from 1 to 365.'))
    const left = windowDays - (order === 'A41' ? 3 : 9)
    return {
      input: { order, windowDays },
      text:
        left > 0
          ? t(`还可在 ${left} 天内申请退货。`, `You have ${left} days to request a return.`)
          : t(
              '退货期已过，请联系客服核对特殊情况。',
              'The return window has closed. Contact support about exceptions.',
            ),
    }
  }
  const cents = Math.round(Number(data.get('amount')) * 100)
  const decision = data.get('decision')
  if (!form.checkValidity() || !['pending', 'approve', 'reject'].includes(decision))
    throw Error(
      t(
        '请输入 0.01 至 1000 元，最多两位小数。',
        'Enter CNY 0.01 to 1000 with up to two decimal places.',
      ),
    )
  const state = {
    pending: t('等待审核', 'Pending'),
    approve: t('审核通过', 'Approved'),
    reject: t('已拒绝', 'Rejected'),
  }[decision]
  const ledger =
    decision === 'approve' ? t('内存记账 1 笔', '1 in-memory entry') : t('未记账', 'No entry')
  return { input: { cents, decision }, text: `¥ ${(cents / 100).toFixed(2)} · ${state} · ${ledger}` }
}

for (const panel of panels) {
  const id = panel.dataset.app
  const form = panel.querySelector('form')
  const output = panel.querySelector('output')
  const save = panel.querySelector('[data-save]')
  const status = panel.querySelector('[data-status]')
  let input,
    pending = false,
    revision = 0
  async function update() {
    const token = ++revision
    save.disabled = true
    input = null
    status.textContent = ''
    try {
      const result = await preview(id, form)
      if (token !== revision) return
      input = result.input
      output.textContent = result.text
      save.disabled = pending
    } catch (e) {
      if (token !== revision) return
      output.textContent = e.message
    }
    output.closest('.hub-result').classList.toggle('invalid', !input)
  }
  form.oninput = update
  form.onreset = () => queueMicrotask(update)
  form.onsubmit = (e) => e.preventDefault()
  save.onclick = async () => {
    if (!input || pending) return
    const selected = input
    pending = save.disabled = true
    status.textContent = t('正在打包…', 'Preparing ZIP…')
    try {
      await downloadProject('dsh-' + id, {
        'app.mjs': panel.querySelector('[data-program]').textContent,
        'input.json': JSON.stringify(selected, null, 2) + '\n',
        'README.md': readme(
          panel.querySelector('h2').textContent,
          panel.querySelector('[data-next]').textContent,
          id,
        ),
        '.gitignore': 'node_modules/\n.env*\n',
      })
      if (input === selected)
        status.textContent = t(
          '已生成 ZIP，解压后按上方命令运行。',
          'ZIP ready. Extract it and run the commands above.',
        )
    } catch {
      status.textContent = t(
        '下载失败，请检查网络后重试。',
        'Download failed. Check your connection and retry.',
      )
    } finally {
      pending = false
      save.disabled = !input
    }
  }
  update()
}
function select() {
  const inTour = location.hash === '#tour' || location.hash === '#tour-gif'
  const fragment = inTour ? history.state?.tourOrigin : location.hash
  const selected = choices.find((a) => a.hash === fragment) || choices[0]
  for (const a of choices) {
    if (a === selected) a.setAttribute('aria-current', 'true')
    else a.removeAttribute('aria-current')
  }
  for (const panel of panels) panel.hidden = panel.dataset.app !== selected.dataset.kind
  document.querySelector('.locale').hash = selected.hash
}
window.addEventListener('hashchange', select)
select()
