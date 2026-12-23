# 企业单点登录（OIDC）

用企业账号登录管理控制台和员工应用。以下示例为企业 `east` 注册两个 OIDC 客户端，将管理员映射到 `emp_42`，员工映射到 `emp_56`，允许后者运行 `minutes`。该接入适用于单进程、单租户的 HTTPS 服务。已有集中式会话存储、多实例或多租户宿主可使用 [createEnterpriseSessions](onboarding.zh-CN.md#createenterprisesessions)。

## 在身份平台登记回调

| 入口 | 客户端 ID 示例 | 唯一回调地址示例 |
| --- | --- | --- |
| 管理控制台 | `studio` | `https://console.example.org/sso/callback` |
| 员工应用 | `apps` | `https://apps.example.org/sso/callback` |

1. 使用两个不同的 HTTPS 主机名和两个不同的机密客户端。各自配置精确回调地址。启用授权码流程、`openid` 范围、PKCE S256 和 GET 查询参数回调。使用 RS256 或 ES256 签名，各客户端仅接受自己的单一受众。
2. 从企业审核过的身份平台元数据复制 `issuer`、授权端点、令牌端点和 JWKS 地址。SDK 不自动发现端点。四项均须使用 HTTPS 且无查询串、片段和内嵌凭据。签发者字符串须与 ID Token 的 `iss` 完全相同，包括末尾斜线。
3. 由身份管理员分别核实两个客户端的 `sub`。同一员工在两个客户端的值可能不同。只按已核验的主体映射到本企业成员 ID，不根据邮箱、昵称或页面中的租户参数授予权限。

## 配置 Docker 企业项目

按 [Docker 部署指南](studio-deploy.zh-CN.md)执行 `npm run setup`，选择 `production`。示例租户为 `east`，首位管理员 ID 为 `emp_42`，两个来源填写上表中不含路径的地址。通过受保护的部署流程写入 `.studio/sessions.json`。替换下方示例中的所有域名、主体和密钥占位符。保留 `.studio` 目录的私有权限和容器读取密钥文件所需的权限，不将密钥加入镜像、日志或 Git。

```json
{
  "sso": {
    "issuer": "https://id.example.org",
    "authorizationEndpoint": "https://id.example.org/authorize",
    "tokenEndpoint": "https://id.example.org/token",
    "jwksUri": "https://id.example.org/jwks",
    "tokenAuth": "client_secret_basic",
    "sessionSeconds": 900,
    "console": {
      "clientId": "studio",
      "clientSecret": "REPLACE_CONSOLE_SECRET",
      "users": { "admin-subject-at-studio": "emp_42" }
    },
    "app": {
      "clientId": "apps",
      "clientSecret": "REPLACE_APP_SECRET",
      "users": { "employee-subject-at-apps": "emp_56" }
    }
  },
  "grants": { "emp_56": ["minutes"] },
  "apiKeys": false,
  "routes": []
}
```

- `users` 的键是身份平台的 `sub`，值是控制台成员 ID。首次部署时，至少将一个经核实的管理端主体绑定到首位管理员。向导生成的空键须先替换。
- `grants` 只给已映射的员工分配指定应用。还需在控制台启用该成员、安装并发布应用。示例保留空模型列表，调用模型前另行配置[模型和预算](model-center.zh-CN.md)。
- 两个反向代理都要保留 `Host`、`Origin`、`Authorization`、`Cookie`、`Set-Cookie` 和 `Sec-Fetch-Site`，并保留客户端来源 IP（待完成登录上限按套接字对端地址计算，不信任 `X-Forwarded-For`）；禁止缓存会话相关响应，限制登录请求频率。关闭回调查询串和敏感请求头日志。反向代理与服务之间的直连端口仅限受信环境。
- 执行 `npm run deploy`。配置校验只检查本地设置，不会替你确认 IdP 连通性、密钥或用户绑定。默认 [studio-access.mjs](../examples/templates/studio-access.mjs) 在启动时加载固定映射和授权。修改文件后需重新创建服务容器。需要即时撤权时，接入下方实时目录查询。

## createEnterpriseSso

在自有 Node.js 后端使用下列方式。示例中的 `directory`、`grants` 与 `store` 分别由企业提供当前有效成员映射、应用授权和[租户检查点存储](onboarding.zh-CN.md)。查询必须响应 `signal`，成员停用、绑定不唯一或无法验证时返回 `null`。

```js
import { createEnterpriseSso } from '@yuhangwu97/dsh-app-studio'
import { createStudioHost } from './studio-host.mjs'

const tenant = 'east'
const issuer = 'https://id.example.org'
const origin = 'https://console.example.org'
const publishOrigin = 'https://apps.example.org'
const client = (origin, clientId, clientSecret) => ({
  origin, clientId, clientSecret,
  resolveUser: (subject, signal) =>
    directory.activeUserId({ tenant, issuer, clientId, subject }, signal),
})
const sso = createEnterpriseSso({
  tenant, issuer,
  authorizationEndpoint: issuer + '/authorize',
  tokenEndpoint: issuer + '/token',
  jwksUri: issuer + '/jwks',
  console: client(origin, 'studio', process.env.CONSOLE_CLIENT_SECRET),
  app: client(publishOrigin, 'apps', process.env.APP_CLIENT_SECRET),
})
const { handler, publishedHandler } = createStudioHost({
  origin, publishOrigin, sso, tenants: [{ tenant, name: '华东租户', store }],
  allow: (who, app, signal) => grants.canRun(who, app, signal),
})
```

| 选项 | 约束 |
| --- | --- |
| `tenant` | 一个固定租户，1 至 64 位字母、数字、下划线或短横线 |
| `console`、`app` | 分别提供 `origin`、`clientId`、`clientSecret`、`resolveUser(subject, signal)`。来源不含路径及末尾斜线 |
| `tokenAuth` | 默认 `client_secret_basic`，也可选 `client_secret_post`，两个客户端使用同一方式 |
| `sessionSeconds` | 默认 900，范围 60 至 3600 秒。实际期限还受 ID Token 到期时间限制，不会自动续期 |

将 `handler` 和 `publishedHandler` 分别绑定到两个来源。[studio-host.mjs](../examples/templates/studio-host.mjs) 已完成下表中的接线。若直接使用 SDK 的 HTTP 处理器，每端都需要认证函数和对应包装。

| 方法 | 用途 |
| --- | --- |
| `sso.wrapConsole(handler)` | 包装管理端 HTTP 服务，内部处理器传 `authenticate: sso.authenticate` |
| `sso.wrapApp(handler)` | 包装员工 HTTP 服务，内部处理器传 `authenticate: sso.authenticateApp` 并单独设置 `allow` |
| `sso.revokeUser('emp_56')` | 同步清除该企业成员在两端的现有本机会话，返回清除数量。永久停用还需先撤回目录绑定和业务授权 |

## 验证登录与撤权

1. 从控制台首页点击「通过企业账号登录」，完成身份平台验证，核对当前企业和角色。打开员工链接 `https://apps.example.org/apps/minutes?tenant=east`，在顶层页面独立登录。管理端 Cookie 不能用于员工服务。
2. 登录请求访问 `GET /sso/login` 或 `GET /sso/login?app=minutes`。服务端保留一次性状态、nonce 和 PKCE 校验值 5 分钟，回调校验签名、签发者、受众、nonce 和时效。浏览器仅获得本站会话 Cookie，设置 `Secure`、`HttpOnly`、`SameSite=Lax`，不会收到上游令牌。
3. 登录后，`GET /api/info` 返回 `sso.tenant`、`sso.user` 和 `sso.csrf`。页面通过同源 Cookie 与 `Authorization: Bearer <csrf>` 共同提交请求，写操作还会核对来源。防伪值不能单独调用 SDK。认证时会复查成员映射，变更绑定后需要重新登录。
4. 将成员停用或撤回应用授权，确认旧页面不能继续操作。点击退出触发 `POST /sso/logout`，只清除当前来源的本地会话。公共设备还应退出另一入口和身份平台。服务重启后两端均需重新登录。每个入口允许 4096 个有效会话。待完成登录按套接字对端地址限制为 32 条（同来源最旧记录被移出），全局内存上限 1024 条（满时移出最旧待完成记录，读取时清理过期记录），不再以 429 拒绝；使用共享存储时每个登录分区最多 64 条（每来源 32 条，满时移出最旧记录）。登录句柄为 44 个字符并带来源分桶前缀；旧的 43 字符待完成登录 Cookie 不再解析，升级后需重新发起登录。反向代理必须保留客户端来源 IP 估算（按套接字对端地址；不信任 `X-Forwarded-For`），否则所有客户端共用代理来源。

若登录入口不显示，检查生产模式和 `/api/info` 的 `sso` 字段。若回调被拒，核查回调地址、时钟、密钥认证方式、客户端主体绑定及同一浏览器内是否重复发起登录。若登录成功却无法运行应用，依次检查成员状态、`grants` 和发布版本。
