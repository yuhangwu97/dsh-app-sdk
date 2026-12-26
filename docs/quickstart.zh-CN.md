# 企业接入快速开始

使用 `0.14.0` 正式发布版本（6 个 npm 包均已全量发布：`@yuhangwu97/dsh-app-sdk`、[`@yuhangwu97/dsh-app-client`](light-client.md)、[`@yuhangwu97/dsh-app-runtime-dsh`](distribution.md#中文说明)、[`@yuhangwu97/dsh-app-guardrails`](guardrails-package.md)、[`@yuhangwu97/dsh-app-studio`](studio-package.zh-CN.md)、[`@yuhangwu97/dsh-app-plugin-kit`](plugin-kit.zh-CN.md)）。核心 SDK 默认轻量安装（核心模式仅 Node.js 22+），可选拆出 DSH 运行时包和零 DSH 依赖的独立写护栏内核，主推 ERP/审批/退货三大业务模板（`replenishment`、`procurement-feishu`、`returns`）；详见 [0.14.0 特性明细](unreleased.md)与 [CHANGELOG](../CHANGELOG.md)。

<a id="用-npm-体验-v070"></a>
## 用 npm 安装 SDK

只需连接已有网关时，在前端项目直接安装已上架 npm 的轻量客户端：`npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-client@0.14.0`，然后按[独立客户端示例](light-client.md)调用。下面演示在服务端安装完整核心 SDK；若需触发 DSH 托管模型/插件（`scripted`、DeepSeek 或内置 `web`/`tools`），同时安装 `@yuhangwu97/dsh-app-runtime-dsh@0.14.0`；使用控制台或企业验收时同时按[安装指南](distribution.md#中文说明)安装 `@yuhangwu97/dsh-app-studio@0.14.0`。

准备 **Node.js 22+**，在已有 npm 项目中执行以下命令（下方演示与 Agent 若运行 DSH 运行时，需要 **Node.js `^24.22.3 || >=26.13.1`**，推荐）。在空目录试用时先运行 `npm init -y`。

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.14.0
npx --no-install dsh-app dev
```

打开终端打印的本机地址，点击「运行应用」，查看订单 A41 的工具调用、退货政策引用和回答。默认使用合成数据和宿主脚本模型，无需密钥。按 Ctrl+C 退出。[调试自己的应用](dev-tools.md)时，传入本机可信模块即可。

在新目录创建主推业务模板（例如[30 分钟接入 ERP 采购审批](erp-integration-30min.zh-CN.md) `procurement-feishu`，或 `replenishment`、`returns`；旧 `office` / `enterprise` 作为二级模板仍可生成）。示例自带模拟身份、审批与回执对账：

```sh
npx --no-install dsh-app init procurement-feishu erp-approval
cd erp-approval
npm install --ignore-scripts
npm start
```

| 接下来做什么 | 使用的入口 |
| --- | --- |
| 让助手查订单、读政策、返回结构化字段 | [createApp 和 app.generate](composed-app.md)，按需加上 [OpenAPI 工具](openapi-tools.md)与[写入审批](tool-approval.md) |
| 复用已有扩展 | [loadExtensions](app-extensions.md) 一次加载 Skill、已审核插件和业务工具 |
| 在 Vercel AI SDK / LangGraph / MCP 加写护栏 | 安装独立包 `@yuhangwu97/dsh-app-guardrails@0.14.0`，见[护栏包文档](guardrails-package.md) |
| 放进现有网页 | [React 与 Vue 组件](chat-ui.md) 复用同一个 [HTTP/SSE 客户端](composed-app.md#createclient) |
| 在后台运行并处理进程中断 | 给 [createAppTasks](app-worker.md) 配置 `scheduler`，持久化任务，按原单核对交付回执 |
| 判断能否上线 | 比较[上下文预算与评测结果](app-production.md)，分开核对[压测数据](app-load.md)和[真实模型回答](app-live.md) |

已有 `mode` 应用和手动领取任务可继续使用原接口。Go 与 Python 接入同一个 [HTTP v1 契约](client-compatibility.md#中文说明)。各语言安装方式见[分发说明](distribution.md#中文说明)。

## 从源码运行订单助手

使用 Node.js `^24.22.3 || >=26.13.1`，在 `main` 或 [`v0.14.0` 标签](https://github.com/yuhangwu97/dsh-app-sdk/tree/v0.14.0)源码根目录执行（脚本模型若切换至 DSH 模式则使用 DSH 运行时；核心与宿主模式支持 Node.js 22+）。示例使用合成订单和离线模型，无需模型密钥、数据库或 Docker。

```sh
npm ci --ignore-scripts
npm run build
node examples/composed.mjs --structured
```

要从查询订单继续到填写原因、主管审批和查看回执，构建后执行 `node examples/refund/server.mjs`，打开[本地退款页面](http://127.0.0.1:4321/)。按[退款指南](refund.md)可模拟回执丢失并核对原单。

运行上面的结构化输出示例会看到 `{ eligible: true, daysLeft: 4 }` 和退货政策引用 `returns#p1`。把 `--structured` 换成 `--browser`，可以从本机 HTTP/SSE 客户端看到检索、工具执行和最终答案。

要在自己的服务里使用同一份 SDK，可以在构建后的仓库根目录执行 `npm pack --ignore-scripts`，再从业务项目运行 `npm install /绝对路径/生成的文件.tgz`。以构建所用的 Git 提交区分主干包和同版本号的发行包。

按[应用开发速查](reference.zh-CN.md#typescript-应用开发速查)选择调用方式，或直接阅读[组合应用指南](composed-app.md)。只做一件事可以沿用[显式模式](app.md)。以下工作台和安装包按各自标注的版本使用。

**想体验企业工作台？** 用 ZIP 在本机启动工作台，查到差旅报销期限，再换成自己的手册。全程无需模型密钥、数据库或 Docker。已有 Node.js 项目可直接看[选择接入方式](#选择接入方式)。

## 创建企业工作台

准备 **Node.js `^24.22.3 || >=26.13.1`**（工作台演示使用 DSH 运行时，需要该版本；核心 SDK 支持 Node.js 22+）、npm 和约 1 GB 可用空间。首次安装依赖需要访问 npm 仓库。运行 `node -v` 和 `npm -v` 确认当前终端能找到它们。

1. [下载工作空间 ZIP](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip)，解压后找到同时包含 `app.mjs`、`handbook.md` 和 `package.json` 的目录。
2. 在该目录打开终端，运行下方命令。ZIP 已有编译好的前端和本地 SDK 归档，保留 `dsh-app-sdk-*.tgz`。无需再执行 `init`。

```sh
npm install --ignore-scripts
```

### 设置令牌并启动

在密码管理器中生成 **64 位随机十六进制字符串**，留作本机工作台的会话令牌。选择与你的终端对应的一段命令，看到提示后粘贴令牌，按回车。不要输入模型密钥。

**macOS 或 Linux，Bash / zsh**

```bash
(
  printf 'Local workbench token: '
  IFS= read -rs token || exit 1
  printf '\n'
  DSH_SESSION_TOKEN="$token" npm start
)
```

**Windows，PowerShell 7.1+**。在新终端使用隐藏输入，服务退出后清除环境变量。

```powershell
& {
  $env:DSH_SESSION_TOKEN = Read-Host "Local workbench token" -MaskInput
  try { npm.cmd start } finally { Remove-Item Env:DSH_SESSION_TOKEN }
}
```

终端出现 `http://127.0.0.1:8787 · local search` 后保持窗口打开。按 Ctrl+C 可停止服务。重启时重新运行上面的启动命令。

### 查到第一条原文

1. 在本机浏览器地址栏直接输入 `http://127.0.0.1:8787/`。如果改过端口，使用终端打印的地址。
2. 点击 **连接工作台**，粘贴同一个令牌，点击 **连接**。右上角变成 **断开连接**。打开 **工作上下文 → 知识库**，示例手册有 6 个章节。
3. 保持 **知识检索** 模式，输入“报销”并发送。找到“返程后 30 天内提交发票”，点击 **来源 · handbook#p1** 查看原文，展开 **引用版本** 核对版本标识。窄屏会打开资料抽屉。

这一步已经验证了本机会话、检索和来源展示。**知识问答** 和 **智能体** 默认锁定。刷新或断开连接会清空本页对话。

## 换成自己的手册

先用一段可公开的文字试改。停止服务，在项目根目录的 `handbook.md` 末尾另起一行，追加以下内容并保存。

```markdown
# 访客登记

来访人员请在一楼前台登记，携带预约编号。
```

重新启动、刷新页面并连接，再搜索“访客登记”。如果结果中包含“一楼前台”和“预约编号”，说明新资料已进入内存索引。每个章节用一个一级标题，标题下写正文。右侧目录最多预览 24 节，共 32 KiB，超出目录的内容仍可通过检索查找。

### 接入自己的服务

| 想改什么 | 从哪里开始 |
| --- | --- |
| 品牌、快捷任务、侧栏和样式 | 在 `web/workbench.jsx` 更换名称，在 `web/workspace.jsx`、`web/theme.css` 修改图标、任务和主题，按[工作空间定制指南](workspace.zh-CN.md)重建后重启 |
| 对话、模式和结果展示 | 修改 `web/workbench.jsx`，保留来源和授权失败处理 |
| 只读工单或计算器插件 | 在 `business.mjs` 核对允许访问的工单、工具名和版本，按[业务连接器](connectors.md)接入 |
| 登录与资料权限 | 在 `app.mjs` 替换 `authenticate`、租户配置和文档读者，同时按用户裁剪 `/session` 返回的目录和正文 |

模板把一个令牌映射到能读取整本手册的本机操作者。接入真实员工前，先完成[企业身份与操作授权](enterprise-identity.md)。不要将此示例直接暴露到公网。

## 启动或检索失败

| 现象 | 处理方法 |
| --- | --- |
| 安装时提示 `ENOENT` 或找不到 TGZ | 检查工作目录。将原始 SDK 归档放回 `package.json` 同级，再安装 |
| 提示 `Set DSH_SESSION_TOKEN` | 在应用目录重新运行带隐藏输入的启动命令。输入 64 位十六进制令牌，不加引号和空格 |
| 提示 `EADDRINUSE` | 在启动前运行 `export PORT=8788`，PowerShell 用 `$env:PORT = '8788'`。按新地址访问 |
| 网页打不开或返回 403 | 在运行服务的电脑直接输入终端打印的地址。保留 `127.0.0.1` 和端口，换成 `localhost` 会被拒绝 |
| 提示连接未获授权 | 确认输入的是这次启动时的令牌。遗失后停止服务，用新令牌重启 |
| 看不到修改后的手册 | 确认修改的是 `app.mjs` 同目录的文件，重启服务并重新连接。试用标题中的短关键词 |

## 选择接入方式

以下是 ZIP 之外的接入路径。已经启动工作台的读者可以跳到[按业务场景找示例](#按业务场景找示例)。

### TypeScript 直接调用

在已有 npm 项目根目录直接从 [npm](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.14.0) 安装 `@yuhangwu97/dsh-app-sdk@0.14.0`（企业工作台模板在 Studio 包中，可选 DSH 运行时与独立写护栏包同样直接从 npm 安装，见[分发说明](distribution.md#中文说明)）。也可在新目录先运行 `npm init -y`。

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.14.0
```

只需要检索能力时，将下方代码保存为 `demo.mjs`，运行 `node demo.mjs`。终端应打印 7 天退货条款。[Node.js 接口指南](node-api.zh-CN.md)

```js
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { syncKnowledge } from '@yuhangwu97/dsh-app-sdk/knowledge'

const index = markdownKnowledge()
await syncKnowledge(index, {
  tenant: 'shop',
  source: 'help-center',
  changes: [{ op: 'upsert', id: 'returns', markdown: '签收后 7 天内可以退货。' }]
})
const hits = await index.search('退货', { tenant: 'shop', user: 'lin' })
console.log(hits[0].text)
```

### 校验并保留安装包

如使用工作空间 ZIP 或离线 TGZ 归档而非直接从 npm 安装，安装前可核对 [ZIP 校验值](https://yuhangwu97.github.io/dsh-app-sdk/downloads/dsh-workspace.zip.sha256) 或 [TGZ 校验清单](https://yuhangwu97.github.io/dsh-app-sdk/downloads/SHA256SUMS)，留存原始下载、[源码提交号](https://yuhangwu97.github.io/dsh-app-sdk/downloads/SOURCE_COMMIT) 和安装生成的 `package-lock.json`。详见[版本管理](distribution.md#中文说明)。

## 从应用模板开始

在父项目直接从 npm 安装核心 SDK 与 [`@yuhangwu97/dsh-app-studio`](studio-package.zh-CN.md) 后，可用 CLI 创建企业工作台或业务模板。目标目录必须尚不存在。

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.14.0 @yuhangwu97/dsh-app-studio@0.14.0
npx --no-install dsh-app init enterprise my-service
cd my-service
npm install --ignore-scripts
```

在 `my-service` 中继续[设置令牌并启动](#设置令牌并启动)。新项目推荐优先使用主推模板 `replenishment`、`procurement-feishu` 或 `returns`，也可按需使用 `general`、`knowledge`、`support` 或 `approval`，另选新目录。[模板对照](../examples/templates/README.md) · [模板收敛说明](template-convergence.md)

### 先跑通一笔退货咨询

选用 `support` 模板，在生成目录安装依赖后运行 `npm start -- A41`。示例订单还可退 4 天，改用 `B12` 可看到过期结果。[多 Agent 版本](../examples/service-team.mjs)

### Go 和 Python 调用网关

本地工作台默认开放 `POST /v1/search`。请求体用 `{"query":"报销"}`，请求头带 `Content-Type: application/json` 和 `Authorization: Bearer <本机会话令牌>`。返回数组中的 `text`、`id`、`revision` 对应页面原文、来源和版本。选择 [Go](../clients/go/README.md)（进程内直调或网关）、[Python](../clients/python/README.md)（进程内直调或网关）或 [HTTP](http.md#中文说明) 继续接入。

### 让业务服务写入知识库

本机模板只在启动时同步手册。业务系统持续写入需要单独授权，参考[增量同步](sync.md)和[部署与隔离](enterprise.md#中文说明)。

### 浏览插件

先按[社区插件接入](community.zh-CN.md)检查包来源、版本和工具清单，再在隔离环境里调用获准的工具。

## 按业务场景找示例

- 连接已有知识库可选 [Dify / RAGFlow](rag.md) · [导入 PDF 和 Office 文件](documents.md) · [评估检索质量](retrieval.md)
- 编排业务流程可用 [并行步骤](dag.md) · [人工审批](checkpoint.zh-CN.md) · [失败恢复](durable.md)
- 准备企业试点先看 [企业接入与验收](enterprise-guide.zh-CN.md) · [租户网关](tenant-gateway.md) · [用量追踪](model-usage.md)

### 真实模型与验证边界

获准向模型发送问题、资料和工具输出后，在服务端配置 `DSH_LIVE_MODEL=1` 和 `DEEPSEEK_API_KEY`，重启并重新连接。选择 **知识问答**，询问“差旅报销需要在几天内提交发票？”，核对回答与引用。在线调用可能计费。模型密钥只保存在服务端。[模型接入与验证](live-evaluation.md)
