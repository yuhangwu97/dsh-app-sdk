# Docker 部署与生产配置

[下载企业项目 ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip)，解压后进入 `dsh-workspace`。需要 Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+）、npm 和带 Compose v2 的 Docker。每套 Compose 部署绑定一家企业，包含 PostgreSQL、管理控制台和员工应用服务。多企业共享宿主请按[企业开户](onboarding.zh-CN.md)注册各自的连接池。

## 在本机一键启动

在新目录直接执行 `npm run deploy` 即可使用默认租户和端口。已有演示服务占用端口时，先停止演示或通过向导选择其他端口。

```sh
npm run setup
npm run deploy
docker compose --env-file .studio/config.env ps
```

1. 首次设置选择 `local`，填写租户 ID、管理员 ID 和两个不同的本机端口。直接回车使用默认值。无人值守可在首次执行前设置 `STUDIO_PORT`、`STUDIO_APP_PORT`。
2. 等待 `studio` 和 `db` 健康。首次构建需下载镜像和 npm 依赖。请保留项目里的 SDK 压缩包。若已有 `package-lock.json`，镜像构建会用 `npm ci`。
3. 默认打开 `http://127.0.0.1:18874/#market`。用本机编辑器打开受保护的 `.studio/sessions.json`，将 `console` 值输入管理端。安装「会议纪要」，在画布发布后从发布中心打开员工页，使用 `app` 值运行。员工服务根地址不提供应用列表。
4. 回到控制台刷新并打开[运行调试](runs.zh-CN.md)。本机账号 `employee` 可运行该企业所有已启用且已发布的应用，Agent 只回显输入。切勿将本机令牌、页面或端口提供给真实用户。

本机配置不会预装业务知识或真实插件。可上传[知识文档](library.zh-CN.md)并将检索节点改为「企业知识库」。只需体验预置租户、插件和示例模型时，使用独立的 [npm run studio](studio.zh-CN.md) 内存演示。

## 生产配置向导

在独立的新目录运行 `npm run setup`，选择 `production`，填写真实租户、已核验的首位管理员 ID、两个本机端口和两个不同的 HTTPS 来源。例如 `https://console.example.org` 和 `https://apps.example.org`，末尾不加斜线。项目只把端口绑定在 127.0.0.1，反向代理需要终止 TLS，保留原 Host、Origin 与 Authorization，限制请求速率和包体。数据库不发布到宿主端口。

## 配置生产工作台

1. 为管理和员工端配置不同的 HTTPS 主机名。代理保留 Host、Origin、Authorization 和 Cookie 请求头及 Set-Cookie 响应头。日志中排除回调查询参数和凭据。
2. 按 [OIDC 登录指南](sso.zh-CN.md)填写受保护的 `.studio/sessions.json`。把 `sso.console.users` 中的空键换成首位管理员已核验的主体 ID。填写员工身份映射和应用授权，并在工作台组织目录中添加相应成员。
3. 需要[后端调用应用](api-keys.zh-CN.md)时才将 `apiKeys` 设为 `true`。为获批应用填写[模型路由](model-gateway.zh-CN.md)。没有路由时，生产模式的 Agent 节点无法运行。
4. 执行 `npm run deploy`，在「模型与成本」中选择企业模型。部署脚本会在切换前检查至少一位已映射用户是该租户的有效管理员。内置适配器使用静态映射，修改配置后须重新部署。会话保存在单进程内，进程重启后需要重新登录。

## 配置知识库与自动化

在生产 `.studio/sessions.json` 顶层按需加入以下字段，保留原有 SSO、授权与模型配置。保存后重新部署。管理页面按已配置的能力显示菜单。

| 字段 | 配置与核验 |
| --- | --- |
| [knowledgeSources](#用已有-dify-或-ragflow-数据集发布制度问答) | 从 Dify、RAGFlow 或企业自建 RAG 绑定已有数据集。使用应用 ID 和员工 ID 分别限制应用与读者 |
| [queue](queue.zh-CN.md) | 配置独立的 `queue.key` 和 `recovery`，每个密钥单独执行一次 `openssl rand -hex 32`。多个消费者共享同一企业的 PostgreSQL 工作流存储，启动后核查[积压与死信](operations.zh-CN.md) |
| [connectors](connector-market.zh-CN.md) | 仅在服务端填写连接器数组和授权范围，部署后到市场批准使用。PostgreSQL 视图需宿主注入专用只读池 |
| [vectors](vectors.zh-CN.md) | `{"provider":"local","mode":"hybrid"}` 在本机使用词项哈希。语义模型需指定受信地址、密钥、模型及维度，评估资料出域和独立费用 |
| [recovery](recovery.zh-CN.md) | 用 `openssl rand -hex 32` 生成独立密钥，保存为 64 位小写十六进制字符串。密钥跨副本保持一致，恢复仍要求原会话或原 API Key |
| [schedules](schedules.zh-CN.md) | 设为 `true` 后，管理员可选择获授权的普通成员运行已发布应用。部署后核对下一次触发时间 |
| [webhooks](webhooks.zh-CN.md) | 按指南填写 `sources` 和 `targets`。反向代理须保留签名头和原始正文，将 `/api/webhooks/` 转到员工服务 |

部署脚本在两个服务监听成功后启动后台任务，收到 SIGTERM 时停止。若自行集成 `createStudioHost`，在租户参数中传 `vectors`、`queue`、`connectors`、`studio.recovery`、`schedules` 和 `webhooks`，调用 `const stop = host.startWorkers()`，关闭数据库前 `await stop()`。禁用配置前先暂停任务和端点，核对在途请求。已有数据使用原检查点存储，升级前备份，避免新旧版本交替写入。

<a id="external-knowledge"></a>
## 用已有 Dify 或 RAGFlow 数据集发布制度问答

在生成的企业工作区运行 `npm run configure`，打开终端显示的本机向导。选择应用和员工后，在「知识库」中选择 Dify、RAGFlow 或企业自建 HTTP RAG。Dify 和 RAGFlow 填 HTTPS 服务根地址，自建 RAG 填完整检索端点。仅 RAGFlow 提供指定文档授权。

输入一条允许发送给知识库的查询。「检测连接」会验证一次真实检索响应，空结果也可以通过。「试检索」展示返回片段数，可选填目标原始文档 ID。「核验知识库」还会检验受限用户拒绝和证据重查。以上步骤均为只读，也不调用模型。保存配置后，可在「管理资源」中复测，向导会从服务端读取已保存的密钥。修改配置后，请重新打开向导再测试。

此功能随当前源码提供。使用包含本次改造的企业项目包，或在已安装依赖的源码目录运行 `npm run build`、`node dist/cli.js init enterprise ./policy-workspace` 生成新项目（0.12.0 起 `init enterprise` 需要安装 [`@yuhangwu97/dsh-app-studio`](studio-package.zh-CN.md)）。保留该项目内的 SDK 压缩包。不要直接用旧工作区的同版本发布包替换。

在生产模式下将以下字段合入服务端挂载的 `.studio/sessions.json`。只使用受信 HTTPS 服务根地址，可带反向代理前缀，去掉 `/v1` 或 `/api/v1` 后缀。服务端凭据应只读，限制网络出口。不要将私有配置上传到画布或提交到仓库。

```json
{
  "knowledgeSources": [
    {
      "ref": "staff-policy", "name": "员工制度", "revision": 1,
      "apps": ["policy"], "provider": "dify",
      "baseURL": "https://kb.example.org", "datasetId": "staff",
      "apiKey": "<dataset-read-key>", "scope": "dataset",
      "readers": ["employee-17"]
    }
  ]
}
```

1. `apps` 使用已安装应用的 ID。`readers` 使用映射后的本地成员 ID，每人还需在 `grants` 中获准访问这个应用。`scope: "dataset"` 表示每个列出的读者可看整个数据集。Dify 只支持这种登记方式，混合权限资料请先按授权分库。
2. 整库使用 RAGFlow 时改 `provider`、服务根地址、凭据与数据集。需要文档限制时，设置 `"provider": "ragflow", "scope": "documents"`，删除 `readers`，换成 `"grants": [{"user":"employee-17","documents":["doc-1","doc-2"]}]`。每个成员填 1–100 个文档 ID。知识源内的授权与顶层应用授权同时生效。服务端在检索前限定范围，在交付前再次校验。详见[供应商适配](knowledge-providers.zh-CN.md)。
3. 部署后在市场安装「制度问答」，应用 ID 用 `policy`。进入编排，选择「切换为受保护知识问答」，确认替换画布，选择来源，保存并发布。该节点须独立运行，不能导出为跨租户模板。画布预览不访问上游。实际问答在员工入口运行，使用当前已配置的模型并产生相应费用，返回答案和经校验的引用。
4. 更换服务、数据集或授权配置时递增 `revision`，更新部署并重新发布。旧发布版本绑定来源摘要，变更后会拒绝运行。同权限密钥轮换不改变绑定。需要动态授权时，由宿主实现 [Knowledge 适配器](rag.md) 和 [注册表](app-presets.md)，交给 `studio.knowledgeRegistry`。
5. 发布前必须选中已授权给该应用的模型。切换企业默认模型、修改网关地址或应用范围会使旧的受保护版本停止服务。核对接收资料的模型和员工授权后重新发布。自定义 `StudioProvider` 要用于受保护问答，须提供 `knowledgeBinding(app)`，对无权限的应用返回 `null`，对获准应用返回稳定的路由和策略标识。请勿使用密钥作为标识。
6. 使用[单平台诊断](production-access.md#diagnose-a-single-deployment)核对专用凭据的允许和拒绝结果，再分别用有权和无权的员工登录应用。Dify 输入上限为 250 个 Unicode 码点。一次普通远程问答会先检索、生成一次、答复前复核、提交前再复核，只有搜索能力的来源通常收到三次检索。重排导致旧片段消失时也会拒绝交付。

仅需体验界面时，在构建过的源码仓库运行 `node dist/cli.js console --studio`，到管理端安装 ID 为 `policy` 的应用，按第 3 步选择「员工制度（本机演示）」。员工提问“差旅报销”时，本机示例从已有资料中摘录文本并显示引用，不调用外部模型或知识库。

### 更新配置、轮换密钥和撤销权限

运行 `npm run configure`，在「管理已有资源」选择知识源。可更新名称、地址、数据集和超时，或调整组合来源的成员顺序。更新保留应用和员工授权。对新地址或新密钥，可先做连接检测和试检索再保存。保存时会备份旧配置，浏览器不会读取旧密钥。

- **同等权限轮换**。重新部署后，现有发布版会使用新密钥，无需重发。用获权员工复测成功后，再在知识服务停用旧密钥。
- **更新来源配置**。重新部署后，发布中心会标出直接绑定该来源、或通过组合使用它的应用。核对影响后重发。
- **即时撤权**。升级并部署支持实时撤权的工作区一次后，向导保存撤权即生效。旧链接和原会话的后续提问会返回 `403 DENIED`，其他获权员工继续使用原发布版。
- **移除来源**。先调整引用它的组合，原应用要重新绑定可用来源。

实时撤权文件为 `.studio/knowledge-access/revocations.json`，随私有配置备份。文件不可读或格式错误时，Studio 拒绝读取知识源。恢复旧知识源配置不会取消实时撤权。地址、数据集或密钥变更仍按正常部署流程生效。

## access

已有集中会话服务时，可定制 [studio-access.mjs](../examples/templates/studio-access.mjs) 或使用 [createEnterpriseSessions](onboarding.zh-CN.md#createenterprisesessions)。启动时调用 `access({ tenant, admin, origin, publishOrigin, settings })`，其中 settings 来自挂载配置。以下替代示例需要企业提供会话库、当前成员查询、授权服务、审核后的插件和模型。

```js
export function access({ tenant }) {
  const resolve = purpose => async (token, signal) => {
    const record = await sessions.lookup(token, signal)
    if (!record || record.purpose !== purpose || record.tenant !== tenant ||
        !Number.isSafeInteger(record.expiresAt) || record.expiresAt <= Date.now()) return null
    const user = await directory.resolveCurrent(record, signal)
    if (!user || user !== record.user || signal.aborted || record.expiresAt <= Date.now()) return null
    return { tenant, user }
  }
  return {
    authenticate: resolve('console'),
    authenticateApp: resolve('app'),
    allow: (who, app, signal) => grants.canRun(who, app, signal),
    studio: { extensions: approvedExtensions },
    providers: approvedModels,
  }
}
```

- 在创建 npm 锁文件前补齐宿主依赖。自定义源文件需显式加入 `Dockerfile.dockerignore` 的允许清单和 `Dockerfile` 的 COPY。凭据通过部署环境的密钥挂载传入，勿写入镜像、前端或版本库。
- 生产模式只初始化管理员，员工需单独加入组织目录、完成身份绑定并授予应用权限。先确认管理端令牌和员工令牌不能相互替代，再开放外部流量。
- [插件安装](extensions.zh-CN.md)需受控的可写制品缓存，默认镜像根目录只读。使用付费模型前先设置[费率、预算与账单核对](model-center.zh-CN.md)。多实例、备份、高可用和外部登录页面需由宿主配置。

## 停止、恢复和排查

```sh
docker compose --env-file .studio/config.env logs --tail=60 studio
npm run stop
npm run deploy
```

`stop` 保留数据卷。再次部署会复用原项目名、凭据和数据库，先核对结构摘要、模式和租户，不覆盖已有管理员。初始化作业独立持有数据库管理凭据，常驻服务使用受限的 workflow 角色。请分别备份数据卷和受保护的 `.studio` 目录。不要执行 `down -v`、重生成密钥或直接切换已有实例的模式。更换目录部署时应先恢复原配置和对应卷。

| 现象 | 先核对 |
| --- | --- |
| 生产接入检查失败 | `access` 的三个必需回调、依赖与挂载配置 |
| 登录返回 401 或 403 | 使用的令牌用途、租户和成员状态、反向代理中的来源及 Host |
| 初始化失败 | 数据卷、数据库凭据和 `.studio` 配置是否属于同一实例 |
| 打开网页正常，运行返回 503 | 节点选择的知识源、供应商、插件版本及授权是否在当前宿主可用 |
