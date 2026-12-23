import { toolHeader } from './tool-nav.mjs'

// Adapt only the fixtures in the same SDK templates used by the CLI. Fail the
// build on a changed source instead of quietly downloading a stale example.
export function templateProgram(source, id, t) {
  if (!['knowledge', 'support', 'approval'].includes(id)) throw Error('Unknown application')
  let code = source('examples/templates/' + id + '.mjs')
  function swap(before, after) {
    const next = code.replace(before, () => after)
    if (code === next) throw Error('Review template inputs for ' + id + ' · ' + before)
    code = next
  }
  const input = `const input = JSON.parse(await readFile(new URL('./input.json', import.meta.url), 'utf8'))`
  if (id !== 'knowledge') code = "import { readFile } from 'node:fs/promises'\n" + code
  if (id !== 'approval') {
    swap(
      "const live = process.env.USE_DEEPSEEK === '1'",
      `const live = process.argv.includes('--live')
if (live && !process.env.DEEPSEEK_API_KEY?.trim()) throw Error('Missing DEEPSEEK_API_KEY')`,
    )
  }
  if (id === 'knowledge') {
    swap(
      /const source = process\.env\.HANDBOOK[\s\S]*?const knowledge =/,
      input + '\nconst { markdown, query } = input\nconst knowledge =',
    )
    swap(/if \(live && !process\.env\.DEEPSEEK_API_KEY\)\n  throw Error[^\n]+\n/, '')
    swap('process.argv[3] || query', 'query')
  }
  if (id === 'support') {
    swap(
      'const orders = [',
      input +
        `
if (!Number.isSafeInteger(input.windowDays) || input.windowDays < 1 || input.windowDays > 365)
  throw Error('Expected a return window of 1 to 365 days')
const orders = [`,
    )
    swap("(process.argv[2] || 'A41')", 'input.order')
    swap('7 - order.elapsed', 'input.windowDays - order.elapsed')
    if (t(false, true)) {
      swap(
        "'还可在 ' + remaining + ' 天内申请退货。'",
        "'You have ' + remaining + ' days to request a return.'",
      )
      swap(
        '退货期已过，请联系客服核对特殊情况。',
        'The return window has closed. Contact support about exceptions.',
      )
      swap(
        "'请用工具查询订单 ' + order.id + ' 的退货剩余天数，起草客服回复。'",
        "'Use the tool to check the remaining return window for order ' + order.id + ' and draft a reply.'",
      )
    }
  }
  if (id === 'approval') {
    swap(
      "  const decision = process.argv[2] || 'pending'",
      '  ' + input + '\n  const { decision } = input',
    )
    swap('{ cents: 8800 }', '{ cents: input.cents }')
  }
  return code
}

export function templateHub(ctx) {
  const { t, base, home, version, icon, esc, source } = ctx
  const templates = [
    {
      id: 'knowledge',
      icon: 'book',
      title: t('知识助手', 'Knowledge assistant'),
      what: t('检索员工手册，回答时附上原文和版本。', 'Search a handbook and cite the source revision.'),
      method: 'gateway.ask',
      doc: 'sync',
      fields: `<label>${t('员工手册 · Markdown', 'Employee handbook · Markdown')}
        <textarea name="markdown" rows="5" maxlength="2000" required>${t('# 差旅报销\n返程后 30 天内提交发票。\n\n# 休假申请\n请先与主管确认，再提交申请。', '# Travel expenses\nSubmit receipts within 30 days of returning.\n\n# Leave policy\nConfirm dates with your manager before applying.')}</textarea></label>
        <label>${t('检索问题', 'Query')}<input name="query" maxlength="160" required value="${t('差旅报销', 'Travel expenses')}"></label>`,
      next: t(
        '用业务系统的登录会话替换示例身份，按文档读者范围同步正文。',
        'Replace the sample identity with a trusted session and sync each document with its reader list.',
      ),
    },
    {
      id: 'support',
      icon: 'order',
      title: t('智能客服', 'Customer support'),
      what: t(
        '核对订单归属，查询退货时限并起草回复。',
        'Verify ownership and draft a response about returns.',
      ),
      method: 'agent.run',
      doc: 'integrations',
      fields: `<label>${t('示例订单', 'Sample order')}<select name="order"><option value="A41">A41 · ${t('签收 3 天', 'Delivered 3 days ago')}</option><option value="B12">B12 · ${t('签收 9 天', 'Delivered 9 days ago')}</option></select></label>
        <label>${t('退货期限（天）', 'Return window in days')}<input name="windowDays" type="number" value="7" min="1" max="365" required></label>`,
      next: t(
        '把样例订单替换为只读订单接口。保留租户和客户校验，发送回复前交由客服确认。',
        'Connect a read-only order API. Keep tenant and customer checks and require an agent to review each reply.',
      ),
    },
    {
      id: 'approval',
      icon: 'check',
      title: t('审批助手', 'Approval assistant'),
      what: t(
        '提交差旅报销，模拟财务审核与幂等记账。',
        'Review a travel expense and record it only once.',
      ),
      method: 'durableWorkflow',
      doc: 'durable',
      fields: `<label>${t('报销金额（人民币元）', 'Travel expense in CNY')}<input name="amount" type="number" value="88.00" min="0.01" max="1000" step="0.01" required></label>
        <label>${t('模拟财务审核', 'Simulated finance review')}<select name="decision"><option value="pending">${t('等待审核', 'Pending')}</option><option value="approve">${t('同意', 'Approve')}</option><option value="reject">${t('拒绝', 'Reject')}</option></select></label>`,
      next: t(
        '申请人与审核人分别登录，检查点和记账幂等键要持久化。每次运行独立使用内存，不会转账。',
        'Authenticate the applicant and reviewer separately. Persist checkpoints and ledger keys. Each example uses fresh memory and moves no funds.',
      ),
    },
  ]
  return `<main class="wrap compact preview-tool hub" id="main">
    ${toolHeader(ctx, 'templates', {
      stylesheet: 'templates.css',
      title: t('企业应用模板', 'Enterprise app templates'),
      description: t('选择场景、调整示例数据并下载项目。默认在本机离线运行，无需模型密钥。', 'Choose a scenario, edit the sample inputs and download a project. The default run is offline and needs no model key.'),
      meta: `Node.js · ${esc(version)}`,
    })}
    <noscript>${t('请启用 JavaScript 使用此页面。', 'Enable JavaScript to use this page.')}</noscript>
    <div class="hub-options">${templates
      .map(
        (row) => `<a id="${row.id}" href="#${row.id}" data-kind="${row.id}">
      <span>${icon(row.icon)} ${row.title}</span><p>${row.what}</p><code>${row.method}</code></a>`,
      )
      .join('')}</div>
    ${templates
      .map(
        (row, i) => `<section data-app="${row.id}" ${i ? 'hidden' : ''}>
      <div class="hub-grid">
        <form class="tool-panel" autocomplete="off">
          <div class="hub-head"><h2>${row.title}</h2><button type="reset">${t('恢复示例', 'Reset example')}</button></div>
          ${row.fields}
          <p class="hub-note">${t('数据只写入下载的 input.json。请使用虚构数据，勿填入凭据或个人信息。', 'Inputs stay in the downloaded input.json. Use fictional data only. Omit personal information and credentials.')}</p>
          <div class="hub-result" role="status">
            <strong>${row.id === 'knowledge' ? t('浏览器内 SDK 检索结果', 'In-browser SDK retrieval') : t('预计结果 · 根据示例规则计算', 'Expected result · sample rules')}</strong>
            <output></output>
          </div>
        </form>
        <div class="hub-run">
          <h3>${t('在本机运行', 'Run locally')}</h3>
          <p>${t('安装 Node.js 24.22.3+/26.13.1+（DSH 运行时；宿主模式支持 22+），解压后进入项目目录，在终端执行以下命令。首次安装需要联网。', 'Use Node.js 24.22.3+/26.13.1+ (DSH runtime; host mode supports 22+). Extract the ZIP and run these commands from the project directory. Installation needs network access.')}</p>
          <div class="snippet"><div><span>dsh-${row.id}</span><button class="copy" type="button">${icon('copy')}${t('复制', 'Copy')}</button></div><pre><code>npm ci --ignore-scripts
npm start</code></pre></div>
          <button type="button" class="btn primary" data-save disabled>${icon('download')} ${t('下载项目', 'Download project')} · ZIP</button>
          <p data-status class="tool-status" role="status"></p>
          <h3>${t('接入业务系统', 'Connect your systems')}</h3>
          <p data-next>${row.next}</p>
          <a class="more" href="${home}docs/${row.doc}/">${t('阅读接入文档', 'Read the integration guide')} ${icon('arrow')}</a>
        </div>
      </div>
      <details class="tool-disclosure"><summary>${t('查看项目源码', 'Inspect source')} · app.mjs</summary>
        <div class="snippet"><div><span>app.mjs</span><button class="copy" type="button">${icon('copy')}${t('复制', 'Copy')}</button></div><pre tabindex="0"><code data-program>${esc(templateProgram(source, row.id, t))}</code></pre></div>
      </details>
    </section>`,
      )
      .join('')}
    <script type="module" src="${base}assets/templates.js?v=2"></script>
  </main>`
}
