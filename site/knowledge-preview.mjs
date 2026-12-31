import { toolHeader } from './tool-nav.mjs'

export const knowledgePreviewTitle = ['统一知识库 · 开发预览', 'Unified knowledge · Developer preview']

export function knowledgePreview(ctx) {
  const { t, base, home, sourceVersion, esc, icon } = ctx
  const downloads = base + 'downloads/'
  const archive = 'yuhangwu97-dsh-app-sdk-' + sourceVersion.slice(1) + '.tgz'
  const studioArchive = 'yuhangwu97-dsh-app-studio-' + sourceVersion.slice(1) + '.tgz'
  const publicDownloads = 'https://yuhangwu97.github.io' + downloads
  const shell = (s) => '<pre><code>' + esc(s) + '</code></pre>'
  const setup = [
    'mkdir rag-preview && cd rag-preview',
    'npm init -y',
    'curl -fsSLO https://yuhangwu97.github.io' + downloads + archive,
    'curl -fsSLO https://yuhangwu97.github.io' + downloads + 'rag-preview.mjs',
    'npm install --ignore-scripts ./' + archive,
    'node rag-preview.mjs',
  ].join('\n')

  const verifyStudio = [
    'mkdir studio-rag-check && cd studio-rag-check',
    'npm init -y',
    ...[archive, studioArchive, 'studio-knowledge-workflow.test.mjs'].map(file => 'curl -fsSLO ' + publicDownloads + file),
    'npm install --ignore-scripts ./' + archive + ' ./' + studioArchive,
    'node --test studio-knowledge-workflow.test.mjs',
  ].join('\n')

  return `<main id="main" class="wrap compact">
    ${toolHeader(ctx, 'knowledge-preview', {
      stylesheet: 'deploy.css',
      title: t(...knowledgePreviewTitle),
      description: t(
        '在一个 Agent 中查询 Dify、RAGFlow 和企业自建 RAG。下载同一份示例，先验证三个协议，再接入自己的服务。',
        'Query Dify, RAGFlow and company-managed RAG from one agent. Run the three local protocol fixtures, then connect your own service.',
      ),
      meta: sourceVersion,
      actions: `<a class="btn primary" href="${downloads}rag-preview.mjs" download>${icon('download')}${t('下载 Node.js 示例', 'Download Node.js example')}</a>
        <a class="btn" href="${downloads}dsh-workspace.zip" download>${t('下载 Studio 工作区', 'Download Studio workspace')}</a>
        <a class="btn" href="${downloads}rag-preview.studio.json" download>${t('下载 Studio 配置', 'Download Studio configuration')}</a>`,
    })}
    <article class="prose">
      <h2 id="studio-workflow">${t('从 Studio 配置到员工问答', 'From Studio configuration to employee Q&A')}</h2>
      <ol>
        <li>
          <strong>${t('准备工作区', 'Prepare a workspace')}</strong>
          <p>${t('使用 Node.js 22+ 和 Docker Compose。下载并解压 Studio 工作区，在目录内运行以下命令。用终端显示的本机链接打开配置向导，首次接入前先不要执行 setup。', 'Use Node.js 22+ and Docker Compose. Download and unpack the Studio workspace, run these commands inside it, then open the loopback URL printed in the terminal. Start with the wizard before running setup.')}</p>
          ${shell('npm ci --omit=optional --ignore-scripts\nnpm run configure')}
        </li>
        <li>
          <strong>${t('登记知识源并试检索', 'Configure and test a source')}</strong>
          <p>${t('在「企业与应用」指定应用 ID（例如 policy）和授权员工，再进入「知识库」。为不同来源使用不同的引用。', 'In Enterprise and app, assign the app ID (for example policy) and the employee who may read it. Open Knowledge and give each source a distinct reference.')}</p>
          <ul>
            <li><b>Dify</b> ${t('填 HTTPS 服务根地址（不带 /v1）、知识库 ID 和只读密钥。授权范围为整库。', 'Use the HTTPS service root without /v1, the dataset ID and a read key. Grants cover the dataset.')}</li>
            <li><b>RAGFlow</b> ${t('填 HTTPS 服务根地址（不带 /api/v1）、数据集 ID 和只读密钥。可选择整库或填写获权的原始文档 ID。', 'Use the HTTPS service root without /api/v1, the dataset ID and a read key. Grant the whole dataset or specific original document IDs.')}</li>
            <li><b>${t('企业自建 RAG', 'Company-managed RAG')}</b> ${t('填完整 HTTPS 检索端点、数据集 ID 和只读密钥。响应须符合下方的 HTTP 约定。', 'Use the full HTTPS retrieval endpoint, dataset ID and read key. The endpoint must meet the HTTP contract below.')}</li>
          </ul>
          <p>${t('输入一条允许发送给上游的查询。先点「检测连接」，协议正确时允许零命中。再点「试检索」查看片段数量，可填入目标原始文档 ID 验证命中。审核员工授权、模型路由和费率后保存。可在「管理已有资源」复测已保存的来源。', 'Enter a query approved for upstream use. Test connection accepts a valid empty result. Test retrieval shows the hit count and can check an expected original document ID. Review employee grants, model route and rates before saving. Retest saved sources in Manage resources.')}</p>
        </li>
        <li>
          <strong>${t('绑定 Workflow 并发布', 'Bind a Workflow and publish')}</strong>
          <p>${t('运行部署命令。从部署终端打开管理端地址，用管理员会话进入「应用市场」，安装「制度问答」并沿用向导中的应用 ID。进入「Agent 编排」，切换为「受保护知识问答」，在节点的「知识来源」选择已登记的来源。核对应用的模型路由，点「保存草稿」再点「发布」。草稿试运行不请求真实资料。', 'Deploy, open the admin URL printed by the deployment, then sign in as an administrator and install the Policy Q&A app from the marketplace with the configured app ID. In Agent Designer, switch to Protected knowledge Q&A and select the configured source in the node. Check the model route, save the draft and click Publish. Draft previews do not retrieve live data.')}</p>
          ${shell('npm run deploy')}
          <p>${t('本机私有模式使用 .studio/sessions.json 中的 console 和 app 凭据分别登录管理端与员工端。企业生产模式使用分别映射的管理员和员工 SSO 会话。', 'In local private mode, use the console and app credentials in .studio/sessions.json for the admin and employee origins respectively. In production, use the mapped administrator and employee SSO sessions.')}</p>
        </li>
        <li>
          <strong>${t('用员工会话问答并查看引用', 'Ask and inspect citations as an employee')}</strong>
          <p>${t('在「发布中心」点「打开已发布版」，使用有应用和知识源权限的员工身份提问。检查「回答引用」中的片段 ID 和资料版本。再换成无应用权限或无来源权限的员工，预期明确拒绝并清空旧引用。正式问答可使用所配置的模型路由，其中付费路由可能产生费用。', 'In Release Center, open the published version and ask as an employee with both app and source grants. Check the passage IDs and revisions under Answer citations. Retry as an employee missing either grant. Access is denied and old citations are cleared. Published Q&A uses the configured model route, which can incur charges.')}</p>
        </li>
      </ol>
      <p>${t('需要一次检索三种来源时，可选用下载的 Studio 配置中的 all-policies。组内来源必须授权给同一个应用和员工。手工合入配置时，企业生产模式用 .studio/sessions.json 顶层 knowledgeSources，本机私有模式用同一文件内的 resources.knowledgeSources。替换占位地址和密钥，再重新部署并发布。', 'To query all three providers together, use all-policies in the downloadable Studio configuration. Every member must grant the same app and employee. For manual setup, put knowledgeSources at the root of .studio/sessions.json in production or under resources.knowledgeSources for a local private deployment. Replace placeholder endpoints and keys, then redeploy and publish.')}</p>
      <p><a href="${downloads}dsh-workspace.zip.sha256">${t('工作区校验值', 'Workspace checksum')}</a> · <a href="${home}docs/studio-deploy/">${t('Studio 部署指南', 'Studio deployment guide')}</a></p>

      <h2 id="studio-knowledge-changes">${t('更新、轮换与即时撤权', 'Update settings, rotate keys and revoke access live')}</h2>
      <p>${t('在向导的「管理已有资源」选择来源。可先试检索新地址或密钥，保存后重新部署。同等权限的密钥轮换无需重发。地址或数据集变化后，按发布中心标记重发受影响应用。', 'Select the source under Manage resources. Test a new address or key before saving and redeploying. An equivalent key rotation does not require republication. For endpoint or dataset changes, follow the Release Center status.')}</p>
      <p>${t('使用支持即时撤权的工作区部署一次后，可直接在向导撤销员工的知识源授权。旧链接和现有会话的后续提问立即被拒绝，其他获权员工继续使用原发布版。', 'After deploying a workspace with live revocation support once, revoke an employee’s source access in the wizard. Their existing sessions and old URLs reject subsequent questions immediately. Other authorized readers keep using the same release.')}</p>
      <h2 id="studio-offline-check">${t('自动验收整条链路', 'Verify the complete workflow locally')}</h2>
      <p>${t('下载并运行回归示例，可在本机验证三种协议与组合来源的 Workflow 绑定、发布、员工问答、引用和越权拒绝。示例提供本地检索和模型协议服务，无需 Docker 或付费密钥。', 'Run this downloadable regression to verify binding, publishing, employee Q&A, citations and access denial for all three protocols and a federated source. Its retrieval and model servers run locally without Docker or paid keys.')}</p>
      <p><a href="${downloads}studio-knowledge-workflow.test.mjs" download>${t('下载端到端验收示例', 'Download the end-to-end example')}</a></p>
      ${shell(verifyStudio)}

      <h2>${t('仅跑通三个检索协议', 'Run just the three retrieval protocols')}</h2>
      <p>${t('使用 Node.js 22+。示例默认启动本地模拟服务，无需模型或供应商密钥，并验证跨租户请求被拒绝。', 'Use Node.js 22+. By default, the example starts local fixtures, requires no provider keys and checks that cross-tenant access is denied.')}</p>
      ${shell(setup)}
      ${shell('{"mode":"fixture","providers":3,"crossTenant":"DENIED"}')}
      <p><a href="${downloads}${archive}">${t('预览 SDK 安装包', 'SDK snapshot archive')}</a> · <a href="${downloads}SHA256SUMS">SHA-256</a> · <a href="${downloads}SOURCE_COMMIT">${t('源码提交', 'Source commit')}</a></p>
      <h2>${t('接入自己的服务', 'Connect your own service')}</h2>
      <p>${t('在服务端配置 RAG_API_KEY、RAG_DATASET、RAG_QUERY、RAG_DOCUMENT_ID 和 RAG_BASE_URL。请使用已知可读的文档 ID。命令仅检索一次，输出命中数。', 'Set RAG_API_KEY, RAG_DATASET, RAG_QUERY, RAG_DOCUMENT_ID and RAG_BASE_URL in the server environment. Use a known readable document ID. Each command makes one retrieval and reports the hit count.')}</p>
      <h3>Dify</h3>
      <p>${t('使用知识库密钥和知识库 ID。填写服务根地址，SDK 会追加检索路径。', 'Use the knowledge-base key and dataset ID. Set the service root and let the SDK append the retrieval path.')}</p>
      ${shell('RAG_BASE_URL=https://dify.example.com node rag-preview.mjs --live dify')}
      <h3>RAGFlow</h3>
      <p>${t('使用 RAGFlow API 密钥和数据集 ID。填写服务根地址。Studio 示例还配置了文档级授权。', 'Use a RAGFlow API key and dataset ID. Set the service root. The Studio example also shows document-level grants.')}</p>
      ${shell('RAG_BASE_URL=https://ragflow.example.com node rag-preview.mjs --live ragflow')}
      <h3>${t('企业自建 HTTP RAG', 'Company-managed HTTP RAG')}</h3>
      <p>${t('填写完整的 HTTPS 检索地址。服务接收 Bearer 密钥和含 query、dataset_id、limit、tenant、user 的 JSON POST。即使零命中，也要回传相同 dataset_id。', 'Set the full HTTPS retrieval endpoint. It receives a Bearer key and a JSON POST with query, dataset_id, limit, tenant and user. Echo dataset_id even on an empty result.')}</p>
      ${shell('RAG_BASE_URL=https://knowledge.example.com/internal/retrieve node rag-preview.mjs --live custom')}
      ${shell(JSON.stringify({dataset_id:'returns',hits:[{id:'chunk-1',document_id:'returns-policy',content:'Returns are accepted within 30 days.'}]},null,2))}
      <p><a href="${home}docs/rag/">${t('SDK 接入指南', 'SDK integration guide')}</a></p>
    </article>
  </main>`
}
