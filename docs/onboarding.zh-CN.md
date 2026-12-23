# 企业开户、单点登录与组织目录

已有企业登录系统时，把登录后的服务端会话接到控制台和员工应用。本文用租户 `east` 演示如何首次开户、按员工身份查权限、重启后恢复已发布应用。想先体验界面，可以按[应用市场与编排指南](studio.zh-CN.md)启动演示，打开 `/#directory`。演示数据只保留在内存中。

如需从企业脚手架启动 Docker 环境，先看[部署向导](studio-deploy.zh-CN.md)。下文介绍在现有业务后端接入数据库和企业会话的方式。

## 1. 准备数据库和服务端项目

在已[安装 SDK](distribution.md) 的项目中执行以下命令。自 0.12.0 起 `dsh-app init enterprise` 还需要安装 [`@yuhangwu97/dsh-app-studio`](studio-package.zh-CN.md)。已有新版企业脚手架可以直接使用其中的 [onboarding.mjs](../examples/templates/onboarding.mjs) 和 [studio-host.mjs](../examples/templates/studio-host.mjs)。

```sh
npx --no-install dsh-app init enterprise my-service
cd my-service
npm install --ignore-scripts
```

## postgresConsoleSchema

仅部署控制台、工作流和应用发布时，可以在新库中使用精简结构，无需安装向量扩展。

```sh
npm install --save-exact pg@8.23.1
node --input-type=module -e "import { postgresConsoleSchema } from '@yuhangwu97/dsh-app-sdk/postgres'; process.stdout.write(postgresConsoleSchema)" > console.sql
```

审阅后用数据库管理员连接目标新库，执行 `psql -X -v ON_ERROR_STOP=1 --single-transaction -f console.sql`。如果同时需要向量知识库，请直接按 [PostgreSQL 接入指南](postgres.md) 选用完整的 `postgresSchema`。两套建表脚本共用命名空间，首次安装二选一。已有完整结构无需重建，精简结构后续增加知识库需单独迁移。

每个租户独立创建 `workflow` 登录角色和连接池。若数据库已有该结构，只为新租户添加角色、绑定和授权。以 `east` 为例，由数据库管理员配置登录认证并执行以下 SQL。

```sql
CREATE ROLE east_workflow LOGIN;
INSERT INTO dsh_app.bindings (login, tenant, purpose)
VALUES ('east_workflow', 'east', 'workflow');
GRANT USAGE ON SCHEMA dsh_app TO east_workflow;
GRANT SELECT ON dsh_app.bindings TO east_workflow;
GRANT SELECT, INSERT, UPDATE ON dsh_app.checkpoints TO east_workflow;
```

下文的 `eastPool` 由宿主使用该角色创建。连接凭据从服务端密钥管理系统读取。应用进程不用表所有者、超级用户或可绕过行级权限的账号。宿主负责连接超时、关闭连接池、备份和恢复。

## 2. 首次开户

在受信的管理任务中核验企业和首位管理员身份，分配稳定且不可复用的成员 ID。租户、成员和应用 ID 均允许 1 至 64 位字母、数字、下划线或短横线。

```js
import { onboard } from './onboarding.mjs'

const east = await onboard({
  tenant: 'east',
  pool: eastPool,
  administrator: { id: 'emp_42', name: '林然', department: '信息技术部' },
  policy: { maxSeats: 60, maxApps: 12, maxBudget: null, paused: false },
})
```

## provisionEnterpriseTenant

需要同时导入多名成员和应用时，直接调用 SDK 的 `await provisionEnterpriseTenant({ tenant, pool, seed, studio, providers })`。返回值是该租户的 `EnterpriseConsole`。

| 参数 | 约束 |
| --- | --- |
| `seed.members` | 每行包含 `id`、`name`、`department`、`role`、`active`，至少一名启用的 `admin`。同一租户最多 1,000 行，停用成员保留记录 |
| `seed.apps` | 初始应用数组，可传 `[]`。每行包含 `id`、`name`、`enabled`、`budget`。初始记录仍需编排和发布才有员工访问入口 |
| `seed.policy` | 可选。席位上限 1 至 1,000，应用上限 0 至 500，总预算为整数微元或 `null`，`paused` 控制业务暂停 |
| `studio`、`providers` | 可选的运行器配置和模型提供方，由宿主按租户注册并在每次启动时重新提供 |

首次开户以原子写入保存版本 1。重复或并发开户的后续写入返回 `REVISION_CONFLICT`，已有成员、授权和发布版本保留。若上次请求超时，先以已验证的管理员会话从控制台核对已有企业。不要删除检查点重试。开户不会创建 IdP 账号或修改宿主的租户注册表。

## 3. 绑定企业登录会话

企业身份提供方（IdP）的登录回调交给宿主现有的 OIDC 客户端。宿主完成令牌验签、签发方、受众和有效期验证，再按已验证的身份查询获准企业。企业切换时重新校验成员关系并签发新会话。不要从浏览器提交的租户、邮箱或未验签的 JWT 推断权限。

在服务端保存短期会话。以下函数只接收宿主已校验的身份和以毫秒表示的过期时间。返回 `null` 时拒绝登录。成功后宿主生成随机会话令牌并保存返回的记录，供 `readSession(token, signal)` 查询。过期时间在签发时确定，读取时保持原值。

```js
async function bindConsoleLogin(verified, directory, signal) {
  const { issuer, subject, clientId, expiresAt } = verified
  if (issuer !== 'https://id.example.org' || clientId !== 'east-console' ||
      !subject || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return null
  const key = { tenant: 'east', issuer, subject, clientId }
  const user = await directory.activeMemberId(key, signal)
  if (!user || signal.aborted) return null
  return {
    ...key, user, purpose: 'console',
    expiresAt: Math.min(expiresAt, Date.now() + 15 * 60_000),
  }
}
```

| 宿主回调 | 返回值和校验 |
| --- | --- |
| `readSession(token, signal)` | 返回上述已验证的记录，`expiresAt` 使用 Unix 毫秒。退出、吊销或未知会话返回 `null` |
| `findMember({ tenant, issuer, clientId, subject }, signal)` | 在指定企业目录中按签发方、客户端和主体查唯一在职员工，返回控制台成员 ID。未绑定、停用或多条匹配时返回 `null` |
| `allow({ tenant, user }, app, signal)` | 每次核对当前成员对指定应用 ID 的使用权，只有 `true` 放行。权限不明时拒绝 |

管理端使用 `purpose: 'console'` 和 `east-console`，员工端单独签发 `purpose: 'app'` 和 `east-apps`。控制台管理员访问员工应用同样需要员工会话和应用授权。所有回调应响应取消信号并设置下游超时。

## 4. 服务启动与恢复

每次启动从受信注册表加载企业。示例中的 `sessions`、`directory` 和 `grants` 是宿主已有的会话库、组织目录与授权服务。增加租户后，更新注册表并重新构建处理器。

```js
import { openEnterpriseHost } from './onboarding.mjs'

const { handler, publishedHandler, invoke } = openEnterpriseHost({
  origin: 'https://console.example.org',
  publishOrigin: 'https://apps.example.org',
  tenants: [{
    tenant: 'east', name: '华东租户', pool: eastPool,
    issuer: 'https://id.example.org',
    consoleClientId: 'east-console', appClientId: 'east-apps',
  }],
  readSession: (token, signal) => sessions.active(token, signal),
  findMember: (key, signal) => directory.activeMemberId(key, signal),
  allow: (who, app, signal) => grants.canRun(who, app, signal),
})
```

将两个 Node.js 请求处理器分别挂到对应的 HTTPS 站点。管理端用 `handler`，员工端用 `publishedHandler`。宿主负责建立登录入口和传递短期 Bearer 会话。模板不启动监听器，不提供 OIDC 跳转页面。内置网页可手动输入会话令牌，自动登录需要宿主接入自身的登录流程。禁止将令牌放进 URL。后端运行应用可使用 [invoke 和员工 API](publishing.zh-CN.md)。

## createEnterpriseSessions

已有自建服务可单独调用 `createEnterpriseSessions({ tenants, readSession })`。每项租户配置为 `{ tenant, consoleProviders, appProviders }`，两个数组分别接受一个或多个 [OrganizationProvider](organization.md)。将返回的 `authenticate` 交给管理处理器，将 `authenticateApp` 作为员工处理器的 `authenticate`。每次认证会通过 `organizationLookup` 核对当前绑定。成员 ID 发生变化、会话用途错误、过期或查询失败均返回 `null`。控制台和应用处理器再按当前成员状态和权限决定是否允许操作。

按企业分别配置[模型供应商](model-center.zh-CN.md)与[受信插件目录](extensions.zh-CN.md)。每次启动都应提供已注册的 `providers` 及 `studio.extensions`，并保留仍在使用的已审核版本。

跨企业分发默认关闭。若允许 `east` 向 `west` 分发模板，可在上例 `east` 的租户条目中配置 `templateRecipients: ['west']`，再由管理员在[私有市场](exchange.zh-CN.md)逐份共享。接收方需独立核对[知识库读者](library.zh-CN.md)、插件授权与模型预算。

## 5. 在组织目录核对结果

![按部门查看企业成员和启用席位](assets/studio-directory.png)

1. 以首位管理员打开 `/#directory`，按部门查看启用人数和总人数。结合姓名、成员 ID、角色、状态筛选，点击「已用席位」查看配额。
2. 管理员可以新增成员、调整部门或停用成员。审批员和审计员只读，普通成员使用员工应用。部门按成员资料分组，修改部门不会自动调整外部 IdP 或应用授权。
3. 在宿主目录完成新成员身份绑定和应用授权，使用员工端会话访问已发布应用。分别核对用途错误、跨租户和停用后的请求被拒绝。
4. 使用同一个工作流连接池配置重启服务，核对成员与发布版本保留。再次开户应得到冲突。离职时同步撤销宿主会话、企业目录绑定、应用授权和控制台成员资格。
