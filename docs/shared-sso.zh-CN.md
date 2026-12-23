# Studio 多副本登录

同一租户的多个 Studio 实例可以共享 OIDC 登录请求和登录态。负载均衡器可以把登录、回调和后续请求分别转给不同副本。单机部署可继续使用 [createEnterpriseSso](sso.zh-CN.md)，旧接口和同步撤销方法保持可用。

## 接入

按 [OIDC 接入指南](sso.zh-CN.md) 注册两个客户端，配置域名、身份源和成员映射。新建生产模板会在受保护的 `.studio/sessions.json` 顶层生成 `sharedSso`。旧部署可手动添加该对象，其唯一字段 `key` 使用单独生成的 32 字节随机密钥，编码为 64 个小写十六进制字符。不要与 `recovery`、`queue.key`、OIDC 客户端密钥共用。所有副本使用相同的配置、同步的系统时钟和同一租户的工作流数据库。

自有 Node.js 宿主可沿用原来的 `options`、`wrapConsole`、`wrapApp` 和两个认证函数。已有工作流 `store` 时直接传入即可。

```js
import { createSharedEnterpriseSso } from '@yuhangwu97/dsh-app-studio'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'

const store = postgresCheckpointStore({ tenant: options.tenant, pool: workflowPool })
const sso = createSharedEnterpriseSso(options, { store, key: process.env.STUDIO_SSO_KEY })
```

[工作流存储](onboarding.zh-CN.md#postgresconsoleschema) 已提供按租户隔离的检查点和原子比较写入，无需新表。自定义存储须提供一致读、原子 `compareAndSwap` 和连接超时。异步只读副本与进程内存无法保证跨实例撤权。DSH 的 `@deepseek-ai/dsh-session-persistence` 负责智能体事件日志，继续由 DSH 管理。浏览器身份凭据不写入这些日志。

## 注销与撤权

生产模板支持从已授权的运维终端撤销登录。确认当前目录、目标租户和成员 ID 后执行，返回 `revoked` 数量。

```sh
printf '%s\n' '{"user":"emp_42"}' | docker compose --env-file .studio/config.env -f compose.yaml exec -T studio node serve-studio.mjs revoke-user
```

- `POST /sso/logout` 携带同源 Cookie 和 CSRF 头，撤销当前入口的当前会话。其他副本下次鉴权时同步生效。
- 管理端在完成权限检查后调用 `const count = await sso.revokeUser('emp_42')`。一次原子写入同时撤销该成员两个入口的登录态并返回撤销数。即使返回 0，也会阻止此前发起、仍在交换授权码的登录完成。存储失败时调用会抛错，调用方不能记为撤销成功。
- 撤销不会禁用身份平台账号或中止已获授权的业务请求。离职时先停用成员映射，再撤销会话。各副本每次鉴权都复查成员，目录核验结束后再次检查会话。静态映射需在所有副本同步更新后生效，实时撤权建议接入组织目录。
- 登录请求最长存活 5 分钟，校验浏览器 Cookie 和 `state` 后，在换取令牌前原子消费。失败后重新登录。待完成登录按来源地址限制为 32 条（同来源最旧记录被移出），登录句柄为 44 个字符并带来源分桶前缀；旧的 43 字符待完成登录 Cookie 不再解析，升级后需重新发起登录；反向代理必须保留客户端来源 IP 估算，否则所有客户端共用代理来源。会话过期取 ID Token 到期时间和 `sessionSeconds` 两者中更早的一项。回调跨入口使用、会话过期、凭据不匹配或存储不可用时拒绝访问。

## 存储与运维

检查点保留加密的登录请求、成员绑定、CSRF 值和短期撤销标记。服务端只存储 Cookie 的索引摘要，不持久化 IdP 令牌、授权码或明文 Cookie。密文绑定检查点名称。租户、身份源端点、客户端 ID、入口域名、会话时长或共享密钥改变会产生新的存储范围。变更时统一切换副本并要求重新登录，禁止恢复旧密钥和旧快照来复用会话。

每个配置范围最多使用 288 个检查点。两个入口各有 16 个登录分区，每个最多 64 条请求；登录分区满时移出最旧记录（先按来源移出最旧登录，再移出分区内最旧登录），不再因容量满直接拒绝，仅在连续 8 次写入冲突时拒绝写入。会话按成员分到 256 个分区，每个最多 64 个有效会话和 128 条五分钟撤销标记。过期记录读取时即忽略，下次写入时清除。闲置分区保留上次写入的密文。需监控登录频率和数据库延迟。共享登录态仅覆盖身份验证，应用权限、队列与任务调度仍由各自服务管理。
