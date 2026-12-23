# 把检索接入业务后端

已有网站或 App，只想增加一个搜索接口？下面用两名员工查同一份退货政策。林有阅读权限，凯没有。整个过程只使用内存，不用模型密钥。若只想先体验界面，请看[快速开始](quickstart.zh-CN.md)。

## 1. 在独立目录安装 SDK

使用 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+）和 npm。先在空目录里运行，已有项目跳过第一行。离线归档与校验清单见[分发说明](distribution.md#中文说明)。

```sh
npm init -y
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.12.0
```

## 2. 保存一份只读服务

将以下代码保存为同目录的 `server.mjs`。这里的两个会话标识是公开的本机样例，只允许监听回环地址。请勿带入真实环境。

```js
import { createServer } from 'node:http'
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { createHttpHandler, createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'

const sessions = new Map([
  ['local-lin', { tenant: 'shop', user: 'lin' }],
  ['local-kai', { tenant: 'shop', user: 'kai' }],
])
const knowledge = markdownKnowledge()
await knowledge.upsert({
  tenant: 'shop', id: 'returns', revision: 'r1',
  readers: ['lin'], markdown: '# Returns\nReturn items within 7 days.',
})
const gateway = createTenantGateway({
  authenticate: token => sessions.get(token) ?? null,
  tenants: [{
    tenant: 'shop', agent: {}, knowledge,
    authorizeOperation: (_, operation) => operation === 'search',
  }],
})
const handler = createHttpHandler(gateway, { healthChecks: {} })
createServer(handler).listen(8790, '127.0.0.1', () => {
  console.log('http://127.0.0.1:8790')
})
```

运行 `node server.mjs`，看到本机地址后保留终端。它与工作空间示例使用不同的端口，可以同时运行。停止服务用 Ctrl+C，内存中的索引随进程释放。

## 3. 用不同身份读取同一条款

另开一个 Bash 或 zsh 终端，发送以下请求。用户名、租户和读者列表由服务器确定，客户端只提交检索词和条数。

```sh
curl -i http://127.0.0.1:8790/v1/search \
  -H 'Authorization: Bearer local-lin' \
  -H 'Content-Type: application/json' \
  -d '{"query":"returns","limit":3}'
```

| 改动 | 预期结果 | 说明 |
| --- | --- | --- |
| 原样发送 | 200，数组中有 `returns#p1`、`r1` 和 `7 days` | 可以把段落 ID 和版本作为来源展示 |
| 把 `local-lin` 换为 `local-kai` | 200，返回 `[]` | 允许搜索，但没有可见的匹配段落 |
| 去掉 Authorization 整行 | 401，`UNAUTHORIZED` | 请求缺少凭据 |
| 把令牌换为 `unknown` | 403，`DENIED` | 业务服务无法识别会话 |
| 在 JSON 中追加 `"tenant":"shop"` | 400，`INVALID_INPUT` | 请求体不接受身份字段 |

若始终得到空数组，先核对 `readers` 和 `user` 的大小写，再检查检索词与文档的用词是否一致。要看完整请求与返回字段，请查[HTTP 接入指南](http.md)。

## 4. 替换成公司的服务

| 示例位置 | 需要替换的部分 | 接入后怎样核对 |
| --- | --- | --- |
| `sessions.get` | 用已有的[企业会话校验](enterprise-identity.md)返回可信的租户和用户；停用或过期时拒绝 | 两名员工分别登录，撤销一人的会话后再访问 |
| `knowledge` | 从[已有知识库](rag.md)读取或[同步本地文档](sync.md)，由数据源核对读者范围 | 用相同关键词核对允许、不可见和已撤回的三类文档 |
| `authorizeOperation` | 保留只读操作，按具体需要单独授权问答、工具或同步 | 用只读身份访问已配置但未授权的操作，应被拒绝 |
| `createServer` | 将处理器挂到现有服务，保留完整的 `/v1/…` 路径和原始请求流 | 反向代理同时验证普通 JSON、超时、断连与[事件流](http.md) |

Go 与 Python 服务可复用这一个 Node.js 网关（也支持进程内直调），分别查看 [Go](../clients/go/README.md)、[Python](../clients/python/README.md) 的接入写法。开始接触真实用户数据前，按[部署与隔离](enterprise.md)配置 HTTPS、限流、日志脱敏和进程隔离。
