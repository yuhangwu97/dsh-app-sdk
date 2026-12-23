import { toolHeader } from './tool-nav.mjs'

// Build-time copy only. Each example corresponds to an actual case in src/tooling/pilots.ts.
const cases = [
  [
    'finance',
    '财务',
    'Finance',
    '住宿报销',
    'Hotel reimbursement',
    '实付 350 元，上限 400 元。截止日提交，按实际支出计算 350 元。',
    'A ¥350 stay, a ¥400 cap and a claim filed on the deadline. Expect ¥350.',
  ],
  [
    'office',
    '行政',
    'Office',
    '会议室匹配',
    'Room availability',
    '7 人参会，空闲会议室只有 6 个座位。建议改选其他场地。',
    'An empty room seats six. Suggest a different room for seven attendees.',
  ],
  [
    'hr',
    '人资',
    'HR',
    '假期余额',
    'Leave balance',
    '有 4 天假期，申请 3 天。计算剩余 1 天并提示提交审批。',
    'A three-day request leaves one of four days available, pending review.',
  ],
  [
    'education',
    '教育',
    'Education',
    '课程进度',
    'Course progress',
    '4 节课已完成 3 节。提示还需学习 1 节，再进入复核。',
    'Three of four lessons are complete. Show one lesson left before review.',
  ],
  [
    'engineering',
    '研发',
    'Engineering',
    '发布前检查',
    'Release readiness',
    '自动化测试通过，2 名评审只到位 1 名。提示补充评审。',
    'Tests passed, but only one of two reviews is in. Request the missing review.',
  ],
  [
    'sales',
    '销售',
    'Sales',
    '跟进提醒',
    'Follow-up reminder',
    '虽然已超过 7 天回访间隔，客户未授权联系，仍应停止跟进。',
    'Eight days have passed since the last contact. Without consent, skip the follow-up.',
  ],
  [
    'support',
    '客服',
    'Support',
    '工单时限',
    'Ticket deadline',
    '目标响应时间为 30 分钟。等待满 30 分钟，建议升级处理。',
    'A ticket has waited the full 30-minute response window. Suggest escalation.',
  ],
  [
    'manufacturing',
    '制造',
    'Manufacturing',
    '批次质检',
    'Batch inspection',
    '抽检 50 件，发现 2 件缺陷。超过 2% 的阈值，转质检员复核。',
    'Two defects in 50 items exceed a 2% threshold. Flag the batch for review.',
  ],
  [
    'government',
    '政务',
    'Public services',
    '材料清单',
    'Document checklist',
    '表单已提交但附件缺失，先提示补充材料，齐全后转人工。',
    'A form arrived without attachments. Request them before manual review.',
  ],
]

const sources = [
  [
    'feishuDocumentTool',
    '飞书文档',
    'Feishu Docs',
    '按文档 ID 查询标题与版本。',
    'Read the title and revision of one document.',
  ],
  [
    'giteaIssueTool',
    'Gitea',
    'Gitea',
    '查看指定仓库的工单号、标题与状态。',
    'Read an issue number, title and state from one repository.',
  ],
  [
    'openApiGetTool',
    'OpenAPI',
    'OpenAPI',
    '绑定一条 GET 路径，只返回指定字段。',
    'Bind one GET operation and select its output fields.',
  ],
  [
    'postgresLookupTool',
    'PostgreSQL',
    'PostgreSQL',
    '在只读事务中按租户、读者和记录 ID 查询。',
    'Look up a single view row by tenant, reader and record ID.',
  ],
]

export function pilots(ctx) {
  const { t, base, home, icon, github } = ctx
  const snippet = (title, commands) =>
    `<div class="snippet"><div><span>${title}</span><button type="button" class="copy">${icon('copy')}${t('复制', 'Copy')}</button></div><pre><code>${commands.join('\n')}</code></pre></div>`
  return `<main class="wrap compact preview-tool pilots" id="main">
  ${toolHeader(ctx, 'pilots', {
    stylesheet: 'pilots.css',
    title: t('行业试点与连接器', 'Industry pilots and connectors'),
    description: t('用合成数据验证业务规则、租户隔离和读取中途撤权。只读示例无需模型密钥或企业账号。', 'Check business rules, tenant isolation and access revocation with synthetic data. Read-only examples need no model key or company account.'),
  })}
  <details class="tool-disclosure pilots-start">
    <summary>${t('准备本机环境', 'Set up locally')}</summary>
    ${snippet(t('准备源码 · Node.js 24.22.3+/26.13.1+（DSH 运行时；宿主模式 22+）', 'Source setup · Node.js 24.22.3+/26.13.1+'), [
      'git clone --depth 1 ' + github + '.git',
      'cd dsh-app-sdk',
      'npm ci --ignore-scripts',
      'npm run build',
    ])}
    <div class="tool-links"><a href="${home}docs/pilots/">${t('接入业务记录', 'Connect your records')} ${icon('arrow')}</a>
    <a href="${home}docs/connectors/">${t('连接器手册', 'Connector guide')} ${icon('arrow')}</a></div>
  </details>
  <section aria-label="${t('场景与数据源', 'Scenarios and data sources')}">
    <div class="pilots-tools" hidden>
      <div class="tool-filters" role="group" aria-label="${t('类型', 'Category')}">
      <button type="button" data-kind="all" aria-pressed="true">${t('全部', 'All')} · ${cases.length + sources.length}</button>
      <button type="button" data-kind="case" aria-pressed="false">${t('行业试点', 'Pilots')} · ${cases.length}</button>
      <button type="button" data-kind="source" aria-pressed="false">${t('连接器', 'Connectors')} · ${sources.length}</button></div>
      <label class="tool-search">${icon('search')}<input type="search" aria-label="${t('筛选目录', 'Filter the catalog')}" placeholder="${t('搜索行业、场景或接口', 'Find a pilot or connector')}"></label>
    </div>
    <p id="pilots-empty" class="tool-empty" role="status" hidden>${t('没有匹配项，请更换关键词或筛选类型。', 'No matches. Try another keyword or category.')}</p>
    <div class="pilots-cards">
    ${cases
      .map(
        ([id, zh, en, title, name, desc, detail]) =>
          `<article data-type="case" data-key="${id}" id="pilot-${id}">
      <div>${icon('workflow')} ${t(zh, en)}</div>
      <h2>${t(title, name)}</h2><p>${t(desc, detail)}</p>
      <details><summary>${t('查看本机命令', 'Show local commands')} ${icon('down')}</summary>
      ${snippet(t('验证合成样本', 'Verify sample data'), ['node dist/cli.js pilot ' + id + ' --json'])}
      ${snippet(t('生成独立项目', 'Create a project'), [
        'node dist/cli.js init pilot-' + id + ' ' + id + '-demo',
        'cd ' + id + '-demo',
        'npm install --ignore-scripts',
        'npm test',
        'npm start',
      ])}</details>
      </article>`,
      )
      .join('')}
    ${sources
      .map(
        ([fn, zh, en, desc, detail]) =>
          `<article data-type="source" id="${fn}"><div>${icon('plug')} ${t('只读连接器', 'Read-only connector')}</div>
      <h2>${t(zh, en)}</h2><p>${t(desc, detail)}</p>
      <a class="more" href="${home}docs/connectors/"><code>${fn}</code>${icon('arrow')}</a></article>`,
      )
      .join('')}
    </div>
  </section>
  <script type="module" src="${base}assets/pilots.js"></script></main>`
}
