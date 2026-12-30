import { toolHeader } from './tool-nav.mjs'

export const knowledgePreviewTitle = ['统一知识库 · 开发预览', 'Unified knowledge · Developer preview']

export function knowledgePreview(ctx) {
  const { t, base, home, sourceVersion, esc, icon } = ctx
  const downloads = base + 'downloads/'
  const archive = 'yuhangwu97-dsh-app-sdk-' + sourceVersion.slice(1) + '.tgz'
  const shell = (s) => '<pre><code>' + esc(s) + '</code></pre>'
  const setup = [
    'mkdir rag-preview && cd rag-preview',
    'npm init -y',
    'curl -fsSLO https://yuhangwu97.github.io' + downloads + archive,
    'curl -fsSLO https://yuhangwu97.github.io' + downloads + 'rag-preview.mjs',
    'npm install --ignore-scripts ./' + archive,
    'node rag-preview.mjs',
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
        <a class="btn" href="${downloads}rag-preview.studio.json" download>${t('下载 Studio 配置', 'Download Studio configuration')}</a>`,
    })}
    <article class="prose">
      <h2>${t('本地跑通三个协议', 'Run all three protocols locally')}</h2>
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
      <h2>Studio</h2>
      <p>${t('将下载的 knowledgeSources 合入服务端 .studio/sessions.json，替换示例地址、密钥和授权对象，部署后在受保护知识问答节点选择 all-policies。用户需要同时获得组内三个来源的授权。', 'Merge the downloaded knowledgeSources into the server-side .studio/sessions.json. Replace the example endpoints, keys and grants. After deployment, choose all-policies in the protected knowledge node. Readers need access to all three sources.')}</p>
      <p><a href="${home}docs/rag/">${t('SDK 接入指南', 'SDK integration guide')}</a> · <a href="${home}docs/studio-deploy/">${t('Studio 部署指南', 'Studio deployment guide')}</a></p>
    </article>
  </main>`
}
