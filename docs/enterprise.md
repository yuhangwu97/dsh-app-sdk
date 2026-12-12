# Deploy a tenant gateway · 企业接入

[HTTP](http.md) · [Go](../clients/go/README.md) · [Python](../clients/python/README.md) · [Java](../clients/java/README.md) · [中文说明](#中文说明)

## Add a writer to an existing service

Start with one built-in knowledge index per tenant. Supply your own session validation and account policy. The existing read endpoints keep working when ingestion is omitted. Use the same index for authorized reads and writes.

```js
import { createTenantGateway, markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'

export function handbookGateway(authenticate, permissions) {
  return createTenantGateway({
    authenticate,
    tenants: [{
      tenant: 'acme',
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

Build from the checkout after `npm ci --ignore-scripts`. The build context includes the compiled SDK, locked dependencies, bundled catalog manifests and the worker. Never include a token in the image.

```sh
npm run build
docker build -f deploy/tenant/Dockerfile -t dsh-app-gateway:local .
npm run test:isolation
```

The test starts two disposable workers without external network interfaces. It uses a read-only root filesystem, a private temporary filesystem, separate PID, network and mount namespaces, non-root users, dropped capabilities and CPU, memory and process limits. Each worker writes the same document ID with different content. It exercises denial of foreign tokens, read-only sessions, simulated token rotation and a cited answer with an offline scripted model in an actual DSH subprocess.

The [worker](../deploy/tenant/server.mjs) expects one fixed TENANT and two different random tokens in /run/secrets/reader and /run/secrets/editor. Use 32–256 ASCII letters, digits, underscores or dashes. It rereads them on every validation. OFFICIAL_MODEL=1 also requires /run/secrets/deepseek at startup. The sample has role-level credentials and volatile storage. Use an authenticated ingress, per-user revocation, separate [database roles](postgres.md), tenant-specific volumes, an egress allowlist and audited plugins before accepting customer data. Never mount a container engine socket, user home directory or another tenant's secrets into a worker. The test does not cover an exposed ingress, external model traffic, hostile plugins, shared-kernel vulnerabilities, backups or operational compliance.

## 中文说明

只读服务无需开启写入。将 `ingestion` 加入租户配置后，宿主决定来源、可读用户和编辑权限。不同信任范围使用不同来源。权限回调应核对整批文档 ID 和操作，包括删除和预演。回调会重复执行，必须无副作用、有超时，独立于数据库写入连接池，避免在事务中等待同一连接或锁。

使用 `npm run serve -- --editing` 启动本地演示。普通账号不能写入，`demo-editor` 写入的资料仅编辑者可见。Go 和 Python 的工作流运行在调用方进程，支持条件与失败中止。需要进程重启后接续审批时，使用[持久化流程](durable.md)和持久存储。

每次可提交 1 到 100 条变更，默认请求上限 64 KiB。先预演，再正式提交并保存每条结果的 revision。替换或删除必须传 expectedRevision。整批预检后逐文档提交，超时、中断和冲突时，先核对已生效的版本再重试。预演不会锁定版本。调用方无法通过请求修改读者、租户和来源。

上面的隔离测试使用同一镜像启动两个无外网的独立容器，检查文件系统、命名空间、权限、令牌轮换和同名文档的引用。示例进程使用内存知识库和角色级令牌。生产部署仍需接入用户级身份、租户专属持久化、可信 TLS 入口、网络出口白名单、插件审核、日志脱敏和故障恢复。不能据此认定具备不可信插件沙箱或已通过生产合规验收。
