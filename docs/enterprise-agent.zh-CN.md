# 从企业知识问答到本人报销查询

已有 Dify 或 RAGFlow、企业 OIDC 和模型网关时，管理员可以用配置和画布发布一款制度助手。财务系统符合[只读接口契约](expense-connector.zh-CN.md)时，员工可在同一页附带查询本人报销进度。首次接入其他业务系统仍需映射身份和业务字段。材料上传、解析、向量化和索引继续由上游知识平台负责。

## 本机体验

从这份源码构建后生成独立目录。使用 Node.js 24.9 及以上版本，已有依赖时直接从构建开始。

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js init enterprise ./policy-studio
cd policy-studio
npm install --ignore-scripts
npm run studio
```

使用交付包时直接进入解压后的项目目录，运行 `npm ci --ignore-scripts --omit=optional` 和 `npm run studio`。该方式用于本机体验，正式部署保留生产依赖并核对版本。SDK 来自项目内的本地压缩包。

1. 打开终端打印的管理端地址，使用演示管理员。在「连接器市场」批准本机单据查询，在「应用市场」安装「制度问答」，应用 ID 填 `policy`。
2. 在「Agent 编排」切换为受保护知识问答，选择员工制度和附加查询 `connector-demo`，保存并发布。草稿只展示运行方式。点「用员工身份打开已发布版」，使用演示成员提交“差旅报销”并在专用字段填 `A41`。
3. 示例企业 A 的答复为返程后 30 天内提交发票，引用 `expenses#p1`、版本 `v1`，进度为「已提交」。单号留空时只查知识。每次提交后需重新选择演示成员。此处使用内存样例，不访问外部供应商。
4. 回管理端先刷新，再从私有市场基于保存的草稿创建模板，安装到第二个应用。确认来源为空、附加查询关闭。为新应用配置知识、模型与成员授权后才可发布。撤销原连接器的批准，旧发布链接应拒绝运行。

## 生产接入与复用范围

| 环节 | 已有能力与本轮接线 | 部署时要确认 |
| --- | --- | --- |
| [知识库](knowledge-readiness.zh-CN.md) | 复用 Dify、RAGFlow 适配器和证据复核，支持按成员核对命中、明确拒绝和重查 | Dify 的整库读者可读全库。需要限文档时选择 RAGFlow 文档授权。空结果不算拒绝 |
| [身份与恢复](shared-sso.zh-CN.md) | OIDC 与 PostgreSQL 检查点存储承载共享会话和跨实例注销。恢复沿用已有加密断点，增加单号绑定 | 每个租户单独部署，副本共享配置、密钥与一致读写存储。用真实账号切换副本并撤权核查 |
| [业务工具](expense-connector.zh-CN.md) | 复用 `readConnector`、`businessHttp` 和财务字段，按登录人查单 | 财务服务按实际记录核验企业、员工与单号，确保同一单据版本回执稳定 |
| [模板与编排](knowledge-template.zh-CN.md) | 私有市场的 `dsh.studio/2` 保留指令和布局，剥离资源绑定 | 核查自由文本中的敏感信息。每个应用独立审核模型、来源和可选连接器 |
| [预算](studio-budget.zh-CN.md) | 复用 `createBudget` 进行模型节点预占、按用量估算和最终账单对账 | 按合同设置单价和预占。结果未知保留预占，按原请求号查回。每租户每账期最多一万笔 |
| [DSH 扩展](locked-extensions.zh-CN.md) | 沿用 `loadExtensions`、DSH bundle 检查和 `mcpTool`，校验本地 Skill、插件及已注入工具名单 | 在受信构建阶段固定摘要、依赖和权限。MCP 连接和工具授权归宿主管理，插件进程需独立隔离 |

在生成目录运行 `npm run setup` 选择 `production`，按 [Studio 部署说明](studio-deploy.zh-CN.md) 配置。保留生成的独立密钥与原有授权，参考 [Dify](../examples/templates/config-examples/dify.json) 或 [RAGFlow](../examples/templates/config-examples/ragflow.json) 以及[路由、财务和预算](../examples/templates/config-examples/claims.json)逐项合并。样例使用同一应用 `policy` 和成员 `employee-17`。在工作台开通对应成员，选定获准处理知识正文的默认模型，再批准所需连接器。第一次发布前，先以受限凭据执行 `dsh-app diagnose knowledge-access --config /secure/access.json --json`。已部署实例可通过生成的 README 中的运维命令直接读取挂载配置，无须再次复制服务密钥。

## 调用和故障处置

沿用员工入口 `POST /api/apps/policy/run` 和现有鉴权。请求只需传入问题与请求号，附带单号才触发读操作。

```json
{ "requestId": "request-001", "input": "差旅报销有什么规定？", "lookupId": "BX-2026-001" }
```

- 回答与引用使用 `output` 和 `citations`，单据使用独立的 `businessReceipt`。请把单号放在专用字段。员工手工写进问题的内容会进入检索和模型请求。
- 附加查询只允许已批准的本人报销连接器和本机示例，不能连到任意插件。财务接口在模型调用前和提交前各读一次。撤权、证据变更或回执不一致会中止返回，已发生的模型调用仍需核账。
- 断点查询和恢复按原会话、问题、单号及请求号进行。未知调用先查供应商记录，无需重复提交。滚动升级前确保所有读写实例都能识别新的模板和节点格式。回退到旧版本前先备份并确认旧实例能读取现有租户快照。
- 知识平台、身份服务、真实账单、实际财务数据和外部插件须在目标环境分别验收。应在目标并发下核对租户写冲突、共享登录撤销、费用预占和备份恢复。
