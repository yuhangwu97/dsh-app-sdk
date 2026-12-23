# Deploy a tenant gateway · 企业接入

[HTTP](http.md) · [Go](../clients/go/README.md) · [Python](../clients/python/README.md) · [中文说明](#中文说明)

## Private deployment

This two-tenant reference stack runs the SDK over HTTP, backed by PostgreSQL 16 and pgvector. It serves Markdown ingestion and text retrieval without an API key. No model, embedding provider, plugin execution or remote service is enabled. Start from the unzipped project root or a checkout.

**Requirements** • Linux or macOS, Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+), local Docker Engine 28+ with Linux containers and Compose v2.24+. Keep loopback ports 18787 and 18788 free or export `DSH_ALPHA_PORT` and `DSH_BETA_PORT` before initialization. The first build needs access to the Node and pgvector base images and the npm registry. The host does not need npm dependencies.

```sh
node deploy/private/manage.mjs init
node deploy/private/manage.mjs preflight
node deploy/private/manage.mjs up
node deploy/private/manage.mjs status
node deploy/private/manage.mjs verify
```

- Run `init` once. It refuses to overwrite the state directory. The default is `~/.dsh-private`. For another instance, export `DSH_PRIVATE_DIR` with a new path outside this checkout for every command, and choose different ports. Keep its parent private and share it with Docker Desktop. `stack.json` records the project and ports. `secrets/` and its parent are owner-only directories. Individual secret files must remain readable by the service UID inside each container. Do not copy them to a shared location or include them in source archives.
- `preflight` checks the state, distinct credentials, Docker and Compose configuration. `up` reuses `dsh-app-postgres:local` (pgvector on PG16) and `dsh-app-gateway:local` when inputs match. A one-shot bootstrap creates the reviewed [schema](../src/knowledge/adapters/postgres-schema.ts), binds read and ingest logins and stops on schema drift. The gateways never receive administrator credentials. The database has no published port.
- `alpha` and `beta` have separate processes, Docker networks and tokens. They **share a database**, with row-level security and distinct login roles. Each exposes `POST /v1/search` to both roles and `POST /v1/sync` to editors. `verify` sends real local requests and expects HTTP 403 for foreign credentials, read-only writes and disabled execution. It expects HTTP 400 for a tenant override, checks different text under the same ID, then removes the probes by revision. A successful run prints `PASS`. If interrupted, reconcile the reported synthetic ID before retrying.

### Query alpha · 查询 alpha

After checking `status`, read the search token directly from its file. An empty array is expected before ingesting documents. Only give a calling service its own token, never the state directory.

```sh
node --input-type=module <<'JS'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
const dir = process.env.DSH_PRIVATE_DIR || join(homedir(), '.dsh-private')
const { alpha } = JSON.parse(readFileSync(join(dir, 'stack.json')))
const token = readFileSync(join(dir, 'secrets', 'alpha_reader'), 'utf8').trim()
const result = await fetch('http://127.0.0.1:' + alpha + '/v1/search', {
  method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
  headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
  body: JSON.stringify({ query: 'receipt' }),
})
if (!result.ok) throw Error('HTTP ' + result.status)
console.log(await result.json())
JS
```

### Check the running stack over time

Use an isolated acceptance deployment. From the same shell used to start it, run the following command. The default duration is 300 seconds. Choose an integer from 1 to 86400.

```sh
DSH_SOAK_SECONDS=180 node deploy/private/manage.mjs verify --soak
```

The probe checks the same synthetic document and exact revision on both gateways in sequence. It pauses 100 ms between pairs and checks foreign reader tokens on the first pair and every 20 pairs thereafter. Every minute and at the end it checks worker ports and the health, container identity, start time and restart count of both gateways and the database. A changed container, a gap over 60 seconds between completed rounds, incorrect content, an unexpected status or timeout fails the check. This samples a deployment at low load. It can miss short outages between probes. Use separate runs for `--soak` and `--recreate`.

For a machine-readable report, set `DSH_PRIVATE_DIR` to the initialized state path and redirect standard output to a fresh file outside the checkout. Keep diagnostics on standard error private.

```sh
report=$(mktemp "${DSH_PRIVATE_DIR:?}/soak.XXXXXXXX") &&
  DSH_SOAK_SECONDS=86400 node deploy/private/manage.mjs verify --soak --json > "$report"
```

Each `window` line counts successful searches and denied foreign reads and reports the slowest pair in milliseconds. The final `summary` includes totals across windows, including any partial observations before a failure. Accept only exit zero, `passed: true`, `complete: true` and `cleanup: "removed"`. Without `--json`, a successful run also prints PASS and the endpoints.

During verification, SIGINT and SIGTERM request a stop after the current request. The probe attempts cleanup using known revisions. If `cleanup` is `unconfirmed`, reconcile the synthetic ID reported on standard error before running again. A missing write receipt or replaced container can prevent safe removal. `not_needed` indicates no outstanding probe write. A hard stop or startup error can leave no summary. Treat any missing summary as incomplete and check for unfinished writes. Run the [capacity and recovery checks](production-checks.md) separately.

### Stop and recover

```sh
# Optional downtime test in a dedicated acceptance environment
node deploy/private/manage.mjs verify --recreate
# Stop this project and preserve its files
node deploy/private/manage.mjs down
```

Use `up` again to resume. The downtime test recreates all three containers and checks the original passages and revisions. `down` keeps `data/`, credentials and settings. Take an encrypted, access-controlled backup of the **entire** stopped state directory and preserve file ownership. Test restoration on an isolated host with the same PostgreSQL major version and reviewed image versions. Inspect schema changes and plan a migration before upgrades. Never rerun initialization to rotate passwords against existing data.

This single-host preview uses role tokens and plain HTTP on loopback. For customer traffic, add an authenticated TLS ingress, per-user authorization and revocation, managed secret rotation, egress restrictions, auditing, backup drills and availability planning. Network egress remains possible. Treat database administrators and the Docker host as trusted. Review and pin the image supply chain before distribution to disconnected sites.

## Add a writer to an existing service

Start with one built-in knowledge index per tenant. Supply your own session validation and account policy. The existing read endpoints keep working when ingestion is omitted. Use the same index for authorized reads and writes.

```js
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'

export function handbookGateway(authenticate, permissions) {
  return createTenantGateway({
    authenticate,
    tenants: [{
      tenant: 'demo',
      agent: {},
      knowledge: markdownKnowledge(),
      ingestion: {
        source: 'policy-desk',
        readers: ['editor', 'support'],
        authorize: async (who, changes) =>
          changes.every(c => c.id.startsWith('policy-')) &&
          await permissions.canEdit(who, changes.map(c => c.id)),
      },
    }],
  })
}
```

A writer can replace and remove documents owned by that source within its grant. Use a separate source per trust boundary and distinct, explicitly authorized sessions for editors. Authorize the complete batch including removals and previews. Keep authorization side-effect free, bounded and independent of the PostgreSQL writer pool. The final check can run inside a transaction. Avoid waiting for another connection from the same pool or taking locks held by the writer.

`POST /v1/sync` accepts 1–100 changes within the request size limit. Start with a preview.

```json
{"dryRun":true,"changes":[{"op":"upsert","id":"policy-41","markdown":"Submit a receipt within 30 days."}]}
```

Remove `dryRun` to apply. Save each `results[].revision` and send it as `expectedRevision` on replacement or removal. Sending the same content again can report `unchanged`. Preflight validates the batch. Commit is atomic per document. On conflict, cancellation or an interrupted response, reconcile earlier writes by ID and revision before retrying. A preview reserves nothing. Never pass a tenant, source or readers in the request body. Reader changes are administrative operations in the trusted host. See [sync semantics](sync.md).

Use `npm run serve -- --editing` on loopback to try the Go or Python workflow example. The demo accepts `demo-editor` for ingestion and restricts new documents to that editor. Both local workflows stop on failure. For recovery across process restarts, use [durable workflows](durable.md) and a persistent store.

## Exercise worker isolation

See [worker checks and JSON receipts](isolation-check.md) and [load and restore drills](production-checks.md).

Build from the checkout after `npm ci --ignore-scripts`. The image builds the SDK from source with locked dependencies and includes the bundled catalog manifests and worker. Never include a token in the image.

```sh
npm run build
docker build -f deploy/tenant/Dockerfile -t dsh-app-gateway:local .
npm run test:isolation
```

The test starts two disposable workers without external network interfaces. It uses a read-only root filesystem, a private temporary filesystem, separate PID, network and mount namespaces, non-root users, dropped capabilities and CPU, memory and process limits. Each worker writes the same document ID with different content. It exercises denial of foreign tokens, read-only sessions, simulated token rotation and a cited answer with an offline scripted model in an actual DSH subprocess.

The [worker](../deploy/tenant/server.mjs) expects one fixed TENANT and two different random tokens in /run/secrets/reader and /run/secrets/editor. Use 32–256 ASCII letters, digits, underscores or dashes. It rereads them on every validation. OFFICIAL_MODEL=1 also requires /run/secrets/deepseek at startup. The sample has role-level credentials and volatile storage. Use an authenticated ingress, per-user revocation, separate [database roles](postgres.md), tenant-specific volumes, an egress allowlist and audited plugins before accepting customer data. Never mount a container engine socket, user home directory or another tenant's secrets into a worker. The test does not cover an exposed ingress, external model traffic, hostile plugins, shared-kernel vulnerabilities, backups or operational compliance.

## 中文说明

### 私有化部署

在解压后的项目根目录或源码仓库运行。需要 Linux 或 macOS、Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+）、本机 Docker Engine 28 以上（Linux 容器）及 Compose v2.24 以上。首次构建需要访问 Node、pgvector 基础镜像和 npm 仓库，宿主机无需安装项目依赖。默认监听 `127.0.0.1` 的 18787、18788 端口。需要改端口时，在初始化前设置 `DSH_ALPHA_PORT`、`DSH_BETA_PORT`。

```sh
node deploy/private/manage.mjs init
node deploy/private/manage.mjs preflight
node deploy/private/manage.mjs up
node deploy/private/manage.mjs status
node deploy/private/manage.mjs verify
```

- **配置与密钥**　`init` 只运行一次，拒绝覆盖已有目录。默认在 `~/.dsh-private` 生成项目配置 `stack.json`、密钥目录 `secrets/` 和数据目录 `data/`。另建实例时先指定仓库外尚不存在的 `DSH_PRIVATE_DIR` 并选择其他端口。后续每条命令沿用同一目录。确保父目录可信且 Docker 可访问。状态目录和密钥目录都仅限文件所有者访问。单个密钥文件需允许容器内服务账号读取，请勿复制到共享目录。
- **启动**　`preflight` 检查配置、密钥是否独立、Docker 与 Compose 配置。`up` 复用 `dsh-app-postgres:local`（PostgreSQL 16 和 pgvector），构建输入一致时复用 `dsh-app-gateway:local`。一次性初始化容器负责创建表、角色和租户绑定。遇到已部署的表结构版本变化时先审查迁移。两个网关分别使用独立进程、网络、读写账号和访问令牌。它们共用同一个数据库，通过行级安全策略隔离数据，数据库不映射宿主机端口。
- **接入**　确认 `status` 显示三个服务健康后，运行[查询示例](#query-alpha--查询-alpha)。空库返回 `[]`。`alpha_reader` 只允许 `POST /v1/search`，`alpha_editor` 还允许 `POST /v1/sync`。另一个租户使用 `beta_reader`、`beta_editor`。仅向服务分发对应令牌。模板提供 Markdown 写入和文本检索，无需模型密钥，默认关闭模型、向量生成和插件执行。
- **验收**　`verify` 实际写入同 ID、不同正文的随机文档，校验各自的检索内容和版本，再按版本清理。跨租户读写、只读账号写入及被禁用的执行接口都应返回 403，正文指定其他租户应返回 400。成功显示 `PASS`。清理异常时按提示的文档 ID 核对残留记录。

```sh
# 可选，会中断当前实例，仅在独立验收环境测试容器重建和数据保留
node deploy/private/manage.mjs verify --recreate
# 停止当前实例并保留全部数据和密钥，再次使用 up 可恢复
node deploy/private/manage.mjs down
```

停机后将整个状态目录连同文件属主和权限加密备份，限制访问。使用相同数据库主版本和经审核的镜像在隔离主机演练恢复。换密时需同步更新数据库登录凭据，不能对已有数据重新初始化。

这是单机开发预览。宿主机与数据库管理员仍在信任范围内，本地接口使用 HTTP，容器仍可能访问外网。正式接入客户数据前需落实 TLS 入口、用户级鉴权与吊销、密钥托管轮换、出口控制、审计、容灾及可用性方案。离线交付前还需审核和锁定镜像版本。

### 对接现有服务

只读服务无需开启写入。将 `ingestion` 加入租户配置后，宿主决定来源、可读用户和编辑权限。不同信任范围使用不同来源。权限回调应核对整批文档 ID 和操作，包括删除和预演。回调会重复执行，必须无副作用、有超时，独立于数据库写入连接池，避免在事务中等待同一连接或锁。

使用 `npm run serve -- --editing` 启动本地演示。普通账号不能写入，`demo-editor` 写入的资料仅编辑者可见。Go 和 Python 的工作流运行在调用方进程，支持条件与失败中止。需要进程重启后接续审批时，使用[持久化流程](durable.md)和持久存储。

每次可提交 1 到 100 条变更，默认请求上限 64 KiB。先预演，再正式提交并保存每条结果的 revision。替换或删除必须传 expectedRevision。整批预检后逐文档提交，超时、中断和冲突时，先核对已生效的版本再重试。预演不会锁定版本。调用方无法通过请求修改读者、租户和来源。

上面的隔离测试使用同一镜像启动两个无外网的独立容器，检查文件系统、命名空间、权限、令牌轮换和同名文档的引用。示例进程使用内存知识库和角色级令牌。生产部署仍需接入用户级身份、租户专属持久化、可信 TLS 入口、网络出口白名单、插件审核、日志脱敏和故障恢复。不能据此认定具备不可信插件沙箱或已通过生产合规验收。

复测可参考[双租户容器与插件隔离](isolation-check.md)和[负载、检索与数据库恢复实测](production-checks.md)。

在独立验收环境运行 `DSH_SOAK_SECONDS=180 node deploy/private/manage.mjs verify --soak --json`，支持 1 至 86400 秒，默认 300 秒。每分钟和结束时核对两个网关与数据库的健康、容器身份、启动时间及重启次数，复核网关端口。单轮间隔超过 60 秒、非预期重启或替换都会失败。低负载抽样可能漏掉短暂中断。重建测试 `verify --recreate` 会停机，请单独执行。

标准输出按行记录 `window` 和末尾 `summary`。验收需同时满足退出码为 0、`passed` 和 `complete` 均为真、`cleanup` 为 `removed`。收到 SIGINT 或 SIGTERM 时会等待当前请求结束并按版本尝试删除测试文档。若 `cleanup` 为 `unconfirmed`，请按标准错误中的合成文档 ID 核对。缺少汇总应视为未完成，检查有无遗留写入，勿直接重放。
