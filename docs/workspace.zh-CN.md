# 定制企业工作空间

[复用 DSH 生态方案](ecosystem.zh-CN.md) · 项目技能、任务清单、热门插件与工作台用量

跟着[快速开始](quickstart.zh-CN.md)跑通检索后，用下面的步骤把工作台改成一个访客接待助手。前两节只用本地资料，不需要模型密钥。以下路径均相对于解压或生成的项目根目录，里面应有 `app.mjs`、`handbook.md` 和 `web/`。

![工作空间左侧管理对话，中间选择任务，右侧查看手册章节](https://yuhangwu97.github.io/dsh-app-sdk/assets/enterprise-workbench.png)

## 让员工查到访客登记流程

1. 停止服务。保留原手册副本，用编辑器把下面两节放在 `handbook.md` 开头。如果已在快速开始里添加“访客登记”，移动原章节即可。
2. 保存为 UTF-8，按快速开始重新设置 `DSH_SESSION_TOKEN` 并启动服务。浏览器刷新后重新连接。
3. 打开 **知识库**，在目录中筛选“访客”。点开“访客登记”应看到登记地点和所需凭证。点 **检索相关内容**，再点结果下方的 **来源**，即可对照原文和引用版本。

```markdown
# 访客登记 · Visitor registration

来访人员请在一楼前台登记，携带预约编号。

# 访客停车

访客车辆从东门进入。接待人须提前一天登记车牌号。
```

[服务端入口](../examples/templates/enterprise.mjs)在启动时建立内存索引。右侧目录单独从一级标题（`# `）提取，标题只取 `·` 前的文字，正文不能留空。目录最多预览 24 节，序列化后的章节数组上限为 32 KiB。**目录筛选只查预览内容**，中间的知识检索会查询已索引的段落。更新手册只需重启，无需编译前端。

## 把常用流程放到首页

连接后，快捷任务按手册目录顺序出现，每组最多三项。把常用章节放在前面，点击卡片会把章节标题作为关键词发送到 `/v1/search`。这一步只查资料，不会办理登记或预约车位。

要为新章节指定图标和提示，在 [web/workspace.jsx](../studio/enterprise-web/workspace.jsx) 中找到 `const shortcuts`，在对象内部加入下面两行。

```js
'访客登记': ['user', '查看登记地点和所需凭证'],
'访客停车': ['calendar', '查询车辆入口和预约时间'],
```

键名必须与目录标题一致。未匹配的标题使用通用图标和提示。未登录或目录为空时，页面会用 `shortcuts` 的键名作为候选任务，避免在这里写入内部项目名或受限资料标题。

| 要修改的内容 | 编辑位置 |
| --- | --- |
| 侧栏品牌文字、欢迎语、结果与引用 | [web/workbench.jsx](../studio/enterprise-web/workbench.jsx) 的 `brand`、`intro`、`Result` 和 `Citation` |
| 品牌图标、插图、快捷任务、资料面板 | [web/workspace.jsx](../studio/enterprise-web/workspace.jsx) 的 `Mark`、`Visual`、`Tasks`、`Context` |
| 强调色和布局 | [web/theme.css](../studio/enterprise-web/theme.css) 的 `:root`、`.brand`、`.new` 和 `.composer`。可先把 `--accent` 改为 `#0f766e`，渐变色需单独调整 |
| 浏览器标题 | 同步修改 [web/index.html](../studio/enterprise-web/index.html) 的 `title` 和 [web/build.mjs](../studio/enterprise-web/build.mjs) 的 `DSH_CLIENT_TITLE` |

在项目根目录执行以下命令。仅首次开发或依赖变化时需要安装前端依赖。

```sh
npm install --prefix web --ignore-scripts
npm run build --prefix web
```

重启 Node.js 服务并刷新，连接后选择 **新建对话**，确认两张卡片的图标、提示及检索结果。服务启动时会把静态文件读入内存。直接编辑生成的 `workbench.js` 和 `workbench.css` 会在下次构建时丢失修改。再分发时保留 `enterprise-web/NOTICE.txt` 与 `enterprise-web/THIRD_PARTY_NOTICES.md`（以及本地适配文件 `AppFrame.tsx`、`DocumentTitle.tsx`、`columns.ts`、`control-row-layout.ts`、`message-clock.ts` 中的归属头注释）。

## 选择模型和业务工具

通过服务端进程环境注入配置。所有模式都需要独立的 `DSH_SESSION_TOKEN`。在线模式可能产生费用，先确认问题、资料片段和工具输出可以发送给模型服务。

| 目标 | 服务端配置 | 如何确认 |
| --- | --- | --- |
| 本机查询手册 | 保持 `DSH_LIVE_MODEL`、`DSH_TRUST_CALC`、`DSH_ENABLE_TICKETS` 未设置 | 知识检索返回原文，模型模式锁定 |
| 生成带引用的答案 | 设置 `DSH_LIVE_MODEL=1` 并注入 `DEEPSEEK_API_KEY` | 选择 **知识问答**，问“访客登记要带什么？”，检查回答是否引用登记条款 |
| 调用计算器 | 在线模式下，在项目中[安装并审核插件](community.zh-CN.md)，准备 `plugins.json`，设置 `DSH_TRUST_CALC=1` | **智能体** 中要求计算 `1280 × 0.85`。检查工具记录含 `calc` 且结果为 1088 |
| 查询一张工单 | 在线模式下设置 `DSH_ENABLE_TICKETS=1`、HTTPS 根地址 `DSH_TICKET_API`、只读凭据 `DSH_TICKET_TOKEN` 和授权编号 `DSH_TICKET_ID` | 在 **智能体** 中查询该编号，核对 `ticket_status` 和上游状态 |

[业务工具配置](../examples/templates/business.mjs)只允许 `dsh-calc-tool@0.1.0` 的 `calc` 工具。工单示例请求 `GET /tickets/{id}`，要求返回与请求编号一致的 JSON，例如 `{"id":"A41","status":"open"}`。状态只接受 `open`、`pending` 或 `closed`。接入其他服务时，同步修改路径、授权条件和输出字段。

修改配置后重启并重新连接。**工具中心**展示服务端启用的能力，实际调用请核对本轮 `/v1/run` 返回的 `executedTools` 与 `receipts`。页面中的历史只存在于当前标签页，刷新或断开即清空。需要跨轮上下文时，参考[会话记忆](memory.md)。

## 按现象排查

| 现象 | 先检查 |
| --- | --- |
| 检索能命中，目录却找不到 | 清空筛选，核对一级标题、非空正文、预览数量与大小限制 |
| 修改样式后页面没变化 | 确认在正确项目执行了前端构建，并重启服务。使用终端打印的 `127.0.0.1` 地址 |
| 反复要求连接 | 核对本次启动的会话令牌。`GET /session` 的 401 表示认证失败。403 还需检查访问来源和操作授权 |
| 启用插件后启动失败 | 确认已开启在线模式，核对清单位置、确切版本、工具名和安装目录。不要放宽允许列表来绕过错误 |

**多人接入前**，替换单用户身份与整本手册授权。示例的 `GET /session` 会直接返回预览正文。必须按当前用户过滤目录、正文、工具和模式，同时在业务请求中重新验权。模型和工单凭据只保存在服务端。继续阅读[企业身份与操作授权](enterprise-identity.md)、[租户网关](tenant-gateway.md)和[生产验收](production.md)。
