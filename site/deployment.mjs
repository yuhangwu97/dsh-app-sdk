import { createHash } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strToU8, zipSync } from 'fflate'
import { toolHeader } from './tool-nav.mjs'

const readme = `# DSH App SDK · Private deployment / 私有化部署

Linux or macOS · Node.js 22+ host (24.22.3+/26.13.1+ DSH) · Docker Engine 28+ · Compose v2.24+
First build requires access to the image and npm registries.
首次构建需要下载镜像和 npm 依赖。请在本目录下运行。

    node deploy/private/manage.mjs init
    node deploy/private/manage.mjs preflight
    node deploy/private/manage.mjs up
    node deploy/private/manage.mjs verify

Run init once. Stop the stack before making an encrypted backup of all of ~/.dsh-private.
仅首次执行 init。停机后将 ~/.dsh-private 中的数据、配置与密钥一并加密备份。

    node deploy/private/manage.mjs status
    node deploy/private/manage.mjs down

The optional verify --recreate interrupts both workers to test persistence.
可选的 verify --recreate 会中断两个租户的服务，用于验证持久化。

See [docs/enterprise.md](docs/enterprise.md) for configuration, verification and operational limits.
仅用于私有环境试点。详见 [部署与隔离](docs/enterprise.md)。
`

// Build from reviewed source paths only. Never archive the Docker context,
// a host configuration directory, credentials, caches or runtime data.
export function buildPrivateKit({ source, put }) {
  const files = [
    'LICENSE',
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'deploy/private/compose.yaml',
    'deploy/private/manage.mjs',
    'deploy/tenant/Dockerfile',
    'deploy/tenant/Dockerfile.dockerignore',
    'deploy/tenant/server.mjs',
    'deploy/tenant/private.mjs',
    ...['plugins', 'dsh-plugins', 'community-plugins'].map((name) => 'examples/' + name + '.json'),
    ...['enterprise', 'http', 'sync', 'durable', 'postgres'].map((name) => 'docs/' + name + '.md'),
    ...['go', 'python'].map((name) => 'clients/' + name + '/README.md'),
  ]
  const srcRoot = fileURLToPath(new URL('../src/', import.meta.url))
  for (const f of readdirSync(srcRoot, { recursive: true, withFileTypes: true })) {
    if (!f.isFile()) continue
    const rel = relative(srcRoot, join(f.parentPath, f.name)).split(sep).join('/')
    if (/^[a-z0-9-]+(?:\/[a-z0-9-]+)*\.(ts|js)$/.test(rel)) files.push('src/' + rel)
  }
  const archive = { 'dsh-private/README.md': strToU8(readme) }
  for (const file of files.sort()) archive['dsh-private/' + file] = strToU8(source(file))
  const bytes = zipSync(archive, { mtime: new Date(2000, 0, 1) })
  const hash = createHash('sha256').update(bytes).digest('hex')
  put('assets/dsh-private.zip', bytes)
  put('assets/dsh-private.sha256', hash + '  dsh-private.zip\n')
  return { hash, size: Math.ceil(bytes.length / 1024) }
}

export function deployment(ctx) {
  const { t, base, home, kit, icon, esc, sourceVersion } = ctx
  const snippet = (name, commands) =>
    `<div class="snippet"><div><span>${name}</span><button type="button" class="copy">${icon('copy')}${t('复制', 'Copy')}</button></div><pre><code>${esc(commands)}</code></pre></div>`
  const cmd = (actions) =>
    actions
      .split(' ')
      .map((a) => 'node deploy/private/manage.mjs ' + a)
      .join('\n')
  return `<main id="main" class="wrap compact preview-tool deploy">
 ${toolHeader(ctx, 'deploy', {
   stylesheet: 'deploy.css',
   title: t('私有化部署', 'Private deployment'),
   description: t('用 Docker Compose 在本机启动双租户网关和 PostgreSQL，验证同编号文档的租户隔离。无需模型密钥。', 'Run two local gateways and PostgreSQL with Docker Compose. Verify tenant isolation using documents with the same ID. No model key required.'),
   actions: `<a id="private-download" class="btn primary" href="${base}assets/dsh-private.zip" download>${icon('download')} ${t('下载部署包', 'Download kit')} · ${kit.size} KiB</a>
   <a class="btn" href="${home}docs/enterprise/">${t('部署手册', 'Runbook')} ${icon('arrow')}</a>`,
 })}
 <div class="deploy-top">
 <section><h2>${t('准备环境', 'Prepare the host')}</h2>
 <p>${t('使用 Linux 或 macOS，安装 Node.js 22+（DSH 运行时 24.22.3+/26.13.1+）、Docker Engine 28+ 和 Compose v2.24+。解压进入 dsh-private 目录。首次构建需要访问镜像仓库和 npm。', 'On Linux or macOS install Node.js 22+ host (24.22.3+/26.13.1+ DSH), Docker Engine 28+ and Compose v2.24+. Extract and enter dsh-private. The first build needs image registry and npm access.')}</p>
 ${snippet(t('首次初始化', 'First use'), cmd('init preflight'))}
 <p>${t('仅第一次执行 init。配置和密钥默认保存在 ~/.dsh-private，勿放入代码仓库。数据库不映射宿主机端口。', 'Run init only once. Keep configuration and keys in ~/.dsh-private outside source control. The database publishes no host port.')}</p>
 </section>
 <div class="deploy-side">
 <figure class="tool-panel" aria-label="${t('本机部署架构', 'Local architecture')}">
 <figcaption>${icon('workflow')} ${t('本机拓扑', 'Local topology')} <code>127.0.0.1</code></figcaption>
 <div class="gateways">${['alpha', 'beta'].map((name, i) => `<div><strong>${name}</strong><code>:${18787 + i}</code><small>${t('独立网关与凭据', 'Own worker and keys')}</small></div>`).join('')}</div>
 <div class="database"><strong>PostgreSQL 16 · pgvector</strong><small>${t('分租户数据库角色 · 行级权限 · 本地存储', 'Tenant roles · Row-level security · Host storage')}</small></div>
 </figure>
 <details class="tool-disclosure"><summary>main · ${sourceVersion} · ${t('试点版', 'Pilot')} · SHA-256</summary><code>${kit.hash}</code>
 <a class="tool-link" href="${base}assets/dsh-private.sha256" download>${t('下载校验文件', 'Download checksum')} ${icon('download')}</a></details>
 </div></div>
 <div class="deploy-steps">
 <section><h2>${t('启动并验证隔离', 'Start and verify isolation')}</h2>
 <p>${t('启动后，验收脚本写入两条临时文档，核对同编号检索、跨租户凭据拒绝和只读权限，结束后清理测试文档。', 'The verification script writes two temporary documents, checks same-ID retrieval, cross-tenant credentials and read-only permissions, then removes the test documents.')}</p>
 ${snippet(t('本机验收', 'Local checks'), cmd('up verify'))}</section>
 <section><h2>${t('持久化检查与停机', 'Persistence and shutdown')}</h2>
 <p>${t('可选的 verify --recreate 会中断服务，重建容器后检查数据是否保留。日常停机用 down，保留本地数据。', 'Optional verify --recreate interrupts service and checks persistence after recreation. Use down to stop while retaining host data.')}</p>
 ${snippet(t('停止服务', 'Stop services'), cmd('down'))}</section>
 </div>
 <aside class="tool-panel"><strong>${t('上线前需完成', 'Before production')}</strong><p>${t('部署包覆盖本机双租户检索与文档同步。对外开放前需接入企业身份认证、TLS、密钥轮换、日志审计与备份恢复，并单独验证模型访问、容量和故障切换。', 'This pilot covers retrieval and document sync on a single host. Before exposure, integrate identity, TLS, key rotation, auditing and restore procedures. Validate model access, load and failover separately.')}</p>
 <div class="tool-links"><a href="${home}docs/enterprise-guide/">${t('企业接入与验收', 'Enterprise pilot guide')} ${icon('arrow')}</a><a href="${home}docs/production-checks/">${t('负载与恢复实测', 'Load and recovery tests')} ${icon('arrow')}</a></div></aside>
 </main>`
}
