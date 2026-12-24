# 能力层：原生 web、通知与 DSH 插件接入

[English](capabilities.md)

`@yuhangwu97/dsh-app-sdk/capabilities` 是 SDK 的薄 **DSH 能力消费与治理层**。`dsh-app-sdk` 仍是企业 Agent 应用 SDK（`createAgent`、`createApp`、网关、知识、记忆、审批、工作流、Studio、客户端；**18 个根运行时导出**）；该子路径让应用在同一套企业控制下使用 DSH 生态能力——宿主授权、租户/应用白名单、受限输出、经由宿主工具路径的审计与健康状态——而不重新实现 DSH 官方能力、不把 DSH 插件代码放进宿主，也不会变成另一个 DSH 或插件市场。

该层包含两个原生能力包与一条 DSH 插件接入路径：

| 来源 | 内容 | 说明 |
| --- | --- | --- |
| 原生 `web`（只读） | 宿主持有的 `web_search` 与 `web_fetch` 工具 | 宿主模式/企业可控的后备方案；无需 DSH 运行时或 API 密钥（默认免密钥 DuckDuckGo，可配置其他 provider）；SSRF 安全、允许/拒绝列表与受限输出。DSH 运行时可用时，官方 DSH web 预设（`dsh-tool-web`、`dsh-web-fetch-http`）是首选的 web 能力。 |
| 原生 `notify`（无模型工具） | 出站通知：通用 HMAC 签名 webhook + 飞书自定义机器人 | 不暴露给模型；供宿主/Studio 发送审批、提问、运行与系统通知；受限载荷、仅安全状态重试、SSRF/主机白名单保护。 |
| DSH 插件接入 | 把已安装的工具型 DSH 插件通过温热的 DSH 插件 worker 暴露为能力工具 | 复用现有 `dsh-app plugins install` 的固定版本/信任路径；**未显式加入白名单前不暴露任何插件工具**；插件代码只在 DSH 子进程中运行。 |

规划/目标/todo 复用现有 SDK 的持久化工作流/审批/知识/记忆以及官方 DSH 预设；不存在原生 `planning` 或 `memory` 能力包，MCP/HTTP/OpenAPI 连接器仍是现有 SDK 适配器（`mcpTool`、`openApiGetTool` 等），而不是能力 provider 来源。见[企业能力层设计](enterprise-capability-design.md)与[能力包研究与计划](capability-packs-plan.md)。

## 快速开始（宿主模式，无需 DSH）

```js
import { createAgent } from '@yuhangwu97/dsh-app-sdk'
import { createCapabilityRuntime } from '@yuhangwu97/dsh-app-sdk/capabilities'

const capabilities = await createCapabilityRuntime({
  web: { search: { provider: 'duckduckgo' }, fetch: { allow: ['docs.example.org'] } },
  policyFile: './dsh.capabilities.json', // 可选；文件缺失即空策略
})

const agent = createAgent({
  instructions: 'Use web tools when the answer needs current public sources.',
  model: 'deepseek',
  tools: [...capabilities.tools], // 或 capabilities.toolsFor({ tenant: 'shop', app: 'returns' })
})

const result = await agent.run('What is new in the release notes?', { tenant: 'shop', user: 'lin' })
await capabilities.close()
```

原生 `web` 工具是只读的且默认允许，因此无需策略文件就会出现在 `capabilities.tools` 中。DSH 插件工具在存在租户/应用白名单条目之前不会被暴露（见 [策略](#策略dshcapabilitiesjson)）。

使用已安装的 CLI（原生能力包不需要 DSH）：

```sh
dsh-app capabilities list --tenant shop --app returns
dsh-app capabilities tools --json
dsh-app capabilities call web_search '{"query":"dsh-app-sdk release notes"}' --tenant shop --user lin
```

## 公开子路径与导出

`@yuhangwu97/dsh-app-sdk/capabilities` 是公开子路径（`exports` **60 → 61**；根入口仍为 **18**）。它位于 5 层守卫内的新 `src/capabilities` 层（17 个文件：契约、策略、运行时/路由、审批、schema、策略存储、PostgreSQL 存储、配额、审计、web provider、DSH 插件 provider、CLI；`check-layers`：203 个文件 / 938 条内部导入 / 0 违规；capabilities 仅可导入 `contracts`、`runtime`、`connectors`、`capabilities` 与 contracts 级存储，绝不导入 gateway/tooling）。核心随包提供五份示例清单：`examples/plugins.json`、`examples/community-plugins.json`、`examples/dsh-plugins.json`、`examples/dsh-connectors.json`、`examples/mcp-presets.json`。能力层位于核心包内；没有第五个 npm 包。

| 导出 | 用途 |
| --- | --- |
| `createCapabilityRuntime(options?)` | 基于内置 provider 与策略创建运行时；返回 `{ tools, providers, toolsFor, list, health, call, close }` |
| `nativeWebProvider(options?)` | 基于宿主 web 工具的 `CapabilityProvider`（`web_search`、`web_fetch`；`readOnly: true`，来源 `native`） |
| `dshPluginProvider({ plugins, timeoutMs?, maxTenants? })` | 通过温热的按租户 worker 池（默认最多 16 个）接入已安装 DSH 插件工具的 `CapabilityProvider` |
| `parseCapabilityPolicy`、`readCapabilityPolicy`、`writeCapabilityPolicy`、`isCapabilityAllowed`、`isCapabilityExposed`、`enableCapabilityTool`、`disableCapabilityTool` | 策略校验、读取/原子写入与允许/拒绝判断 |
| `capabilitiesCommand`、`capabilitiesUsage` | `dsh-app capabilities` CLI 实现 |
| `webSearch`、`webFetch`、`webTools`、`searchWeb`、`fetchWeb`、`WEB_*` 常量 | 从 `src/connectors/web.ts` 重新导出 |
| `createNotifier`、`notifyChannel`、`notify`、`verifyNotifySignature`、`normalizeNotifyEvent`、`notificationId`、`notificationEvents`、`NOTIFY_EVENT_TYPES`、`NOTIFY_ENV_NAMES` | 从 `src/connectors/notify.ts` 重新导出 |
| 类型 | `CapabilitySource`、`CapabilityTool`、`CapabilityBlockedTool`、`CapabilityDescriptor`、`CapabilityHealth`、`CapabilityInvokeContext`、`CapabilityProvider`、`CapabilityPolicy`、`CapabilityPolicyRule`、`CapabilityPolicyTenant`、`CapabilityApprovalOptions`、`CapabilityApprovalContext`、`CapabilityApprovalReview`、`CapabilityPolicyStore`、`CapabilityPolicySnapshot`、`CapabilityQuotaOptions`、`CapabilityQuotas`、`CapabilityAuditEvent`、`CapabilityAuditSink`、`PostgresCapabilityPolicyStoreOptions` |
| 审批与企业辅助 | `isCapabilityApproval`、`buildCapabilityInputSchema`、`boundCapabilityOutput`、`capabilityApprovalSummary`、`createCapabilityWriteTool`、`resolveCapabilityApprovalOptions`、`createFileCapabilityPolicyStore`、`createMemoryCapabilityPolicyStore`、`createPostgresCapabilityPolicyStore`、`postgresCapabilityPolicySchema`、`createCapabilityQuotas`、`createPostgresCapabilityQuotas`、`postgresCapabilityQuotaSchema`、`PostgresCapabilityQuotaOptions`、`CAPABILITY_AUDIT_TYPES`、`normalizeCapabilityAuditEvent`、`createSafeCapabilityAuditSink`、`createMemoryCapabilityAuditSink`、`createAuditJournalSink` |

### 运行时契约

```ts
const runtime = await createCapabilityRuntime(options?)
```

选项：
- `providers?: readonly CapabilityProvider[]` — 在内置 provider 之后评估的额外自定义/原生 provider；重复的 provider id 会失败关闭。
- `web?: WebToolsOptions | false` — 原生 web 能力包（`web_search`、`web_fetch`）；**默认启用**；`false` 禁用。
- `plugins?: string | URL | readonly Plugin[] | false` — 已安装 DSH 插件清单（`plugins.json` 路径/URL）或显式条目；省略/`false` 时**默认禁用**。CLI 使用 `--manifest`（默认 `plugins.json`）。
- `policy?: CapabilityPolicy` — 内联策略；优先于 `policyFile`。
- `policyFile?: string` — 本地策略文件（`dsh.capabilities.json`）；文件缺失即空策略。
- `app?: string` — `tools` 与策略解析的默认应用范围。
- `authorize?: (principal, tool, args) => boolean | Promise<boolean>` — 在策略解析之后调用的额外宿主授权钩子。
- `approval?: CapabilityApprovalOptions` — 宿主写审批（`reviewer`、可选 `reconcile`/`summary`；见[工具级写审批](#工具级写审批)）。
- `policyStore?: CapabilityPolicyStore`、`policyRefreshMs?: number`（默认 5,000；`0` 每次检查）— 共享企业策略（见[企业策略存储、配额与审计](#企业策略存储配额与审计)）。
- `memory?: CapabilityMemoryOptions | boolean` — 可选启用的原生记忆能力包（默认禁用；`true`/`{}` = 新内存存储；`{ store, capabilityId? }` = 宿主存储；见[原生记忆能力包](#原生记忆能力包p3可选启用)）。
- `quota?: CapabilityQuotaOptions` — 本进程的按租户请求速率/并发限制（内存、按节点）。
- `quotas?: CapabilityQuotas` — 共享限流器实例（例如 PostgreSQL 支持）；优先于 `quota`（见[共享 PostgreSQL 配额限流器](#共享-postgresql-配额限流器已实现)）。
- `audit?: CapabilityAuditSink` — 尽力而为的能力审计事件。

运行时成员：
- `tools` — 在已加载策略（`app` 范围）下暴露的 `BusinessTool[]`；传给 `createAgent({ tools })` / `createApp({ tools })`。
- `toolsFor({ tenant, app? })` — 某个租户/应用范围允许的工具；每次调用仍会检查运行时主体/策略。
- `providers` — 生效的 provider（启用时的原生 `web`；设置 `plugins` 时的 `dsh-plugins`；以及自定义 provider）。
- `list()` — `CapabilityDescriptor[]`（id、source、version、tools、blocked、health）。
- `health()` — `{ providerId, source, version, health }[]`。
- `call(tool, args, { tenant, user, app?, signal? })` — 直接调用（校验参数、策略、可选 `authorize` 钩子与 `AbortSignal`）；返回受限的文本输出。
- `close()` — 关闭 provider/worker（幂等）。

Provider 契约（`CapabilityProvider`）：`id`、`source`、`version`、`describe(): Promise<{ tools, blocked?, health }>` 与 `invoke(tool, args, context: { principal, app?, signal }): Promise<string>`，可选 `close()`。`CapabilityTool` 包含 `name`、`description`、`inputSchema`（封闭的 JSON Schema 对象）、`readOnly`、可选 `origin` 与可选 `originalName`（因名称冲突被分配确定性宿主别名时的声明名）；`CapabilityHealth` 为 `{ state: 'ready' | 'degraded' | 'unavailable', code?, detail? }`。

运行时行为：
- 工具参数按编译后的 schema 校验；参数必须是普通 JSON 对象；schema 不合法的参数返回 `INVALID_INPUT`。
- 工具名校验规则为 `^[a-zA-Z][a-zA-Z0-9_]{0,63}$`；首次声明保留原名，冲突的 DSH 插件工具获得确定性的宿主别名（见[工具名、冲突与别名](#工具名冲突与别名)）；非法名称与不支持的输入 schema 会被**阻止且不暴露**（失败关闭；记录在 `blocked`/健康状态中），绝不静默覆盖。
- 只有 `native` provider 的工具可以是 `readOnly: true`；插件 provider 的工具无论插件元数据如何都会归一化为 `readOnly: false`。
- 原生 `web` 工具默认暴露；其他所有工具（包括接入的 DSH 插件工具）都需要策略白名单条目。
- 输出文本限制为 **63,000 UTF-8 字节**，截断时附加显式 `…[truncated]` 后缀。
- 失败映射为现有 `DshError` 错误码：`DENIED`（未加入白名单、未知工具、宿主钩子拒绝）、`INVALID_INPUT`（参数不合法）、`INVALID_OUTPUT`（provider/工具输出无效或超限）、`TOOL_FAILED`（provider/工具失败）、`ABORTED`（取消/超时）、`TENANT_BUSY`（按租户 worker 容量）、`RUNTIME_FAILED`（worker 崩溃/DSH 运行时失败）、`NOT_CONFIGURED`（provider/能力未配置）。不新增第 27 个错误码（已决定保留 26 个；见决策与剩余工作）。

### 工具名、冲突与别名

Provider 按顺序处理：先内置原生 `web`，再 DSH 插件 provider（清单/插件顺序），最后自定义 provider。工具名的首次声明保留原名；**原生 web 工具保留其名称**。后续工具若与已有名称冲突（DSH 插件工具与原生 `web`、与其他插件冲突，或同一 provider 内重复），运行时会根据其 `origin`（DSH 插件即所属插件 id）或未设置 origin 时的 provider id 加原工具名生成**确定性的宿主别名**：

- 清理前缀：把 `[A-Za-z0-9_]` 之外的字符替换为 `_`，去掉开头的下划线；结果为空则用 `dsh`；若不以字母开头则加 `dsh_` 前缀。
- 基础别名：`<prefix>_<original>`，截断到 64 个字符。
- 同一基础别名再次冲突时追加 `_2`、`_3`……（必要时缩短基础部分以保持 ≤64 个字符）。
- 别名对相同的 provider/清单顺序在不同运行间是确定的；更改 provider/插件顺序可能改变别名，请保持清单顺序稳定并在升级后复核白名单。

示例：
- 已有原生 `web_search`；DSH 插件 `acme.crm/v2` 声明 `web_search` → `acme_crm_v2_web_search`（`origin: 'acme.crm/v2'`，`originalName: 'web_search'`）；另一个插件 `other` 声明 `web_search` → `other_web_search`。
- 同一 provider `dups` 声明 `ping`、`ping`、`ping` → `ping`（首个）、`dups_ping`、`dups_ping_2`。
- 被别名的工具在描述符与扁平工具列表中携带 `originalName`（声明名）与 `origin`（插件 id 或 provider id），`name` 为规范别名；`provider.invoke` 内部接收原始工具名。
- `dsh.capabilities.json` 白名单与 `dsh-app capabilities enable|disable` 使用**规范别名**（例如 `enable acme_crm_v2_web_search --tenant shop`）；`capabilities call <alias>` 有效；原始冲突插件名不能单独调用。非法工具名与不支持的输入 schema 仍失败关闭（`blocked`/健康状态），不会被别名化。

## 策略：`dsh.capabilities.json`

本地策略是一个小型 JSON 文件（默认 `dsh.capabilities.json`；CLI `--config` 可覆盖）。它是可选的：文件缺失即空策略。

```json
{
  "version": 1,
  "approval": ["write_order"],
  "deny": ["dangerous_tool"],
  "tenants": {
    "shop": {
      "allow": ["job_list", "web_search"],
      "deny": ["job_kill"],
      "apps": {
        "returns": { "allow": ["job_list"], "deny": ["job_kill"] }
      }
    }
  }
}
```

规则：
- `version` 必须为 `1`；`deny` 为全局；`tenants.<tenant>` 有可选 `allow`/`deny`；`apps.<app>` 有可选 `allow`/`deny`。未知键、非法名称或无效 JSON 会以 `INVALID_INPUT` 失败关闭。
- `approval` 是根级规范工具名（被别名时用别名）列表，表示需要宿主审批：全局宿主写分类（无按租户/应用审批列表），计入条目上限，旧策略不变。原生只读工具出现在 `approval` 中会被阻止（`approval cannot apply to a read-only native tool`）；非原生审批工具缺少运行时 `approval.reviewer` 会被阻止（`approval reviewer not configured`，不暴露，`call` 返回 `DENIED`）。见[工具级写审批](#工具级写审批)。
- **原生只读工具**（`source: 'native'`、`readOnly: true`）默认启用，除非全局或租户 `deny` 阻止它们。
- **其他所有工具**（接入的 DSH 插件工具、官方预设、非只读原生工具）需要租户的 `allow` 条目；当应用条目定义了自身的 allow 列表时，则需要该应用条目的 `allow` 条目。
- 全局与应用 `deny` 始终优先；租户/应用 `deny` 甚至会阻止原生只读工具。
- 应用级 `allow` 列表对该应用具有权威性，并替代租户的 allow/deny 默认值。
- 工具名必须匹配 `^[a-zA-Z][a-zA-Z0-9_]{0,63}$`；范围名（租户/应用）为 1–128 个字符且不含控制字符。
- 文件限制：**256 KiB** 与 **1,024 个条目**（表条目计数共 4,096）；无效、超大或符号链接文件以 `INVALID_INPUT` 失败关闭；写入是原子的（`0600`，临时文件 + 重命名）。
- 白名单条目使用**规范工具名**——对冲突的插件工具即其确定性别名，而不是原始声明名（见[工具名、冲突与别名](#工具名冲突与别名)）。
- `dsh-app capabilities enable <tool...> --tenant t [--app a]` 把工具加入该范围的 allow 列表并从其 deny 列表移除；`disable` 把它们加入 deny 并从 allow 移除。`enable`/`disable` 只写入策略文件。
- `dsh-app capabilities list|tools` 为所请求的租户/应用报告每个工具的 `allowed`/`exposed`（`isCapabilityAllowed`/`isCapabilityExposed`）。

## 工具级写审批

`dsh.capabilities.json` 可全局分类规范工具名（含别名）为需要宿主审批：根 `approval?: string[]`（工具名正则，最多 256 项；没有按租户/应用的审批列表；旧策略不变）。原生只读工具出现在 `approval` 中会被阻止（`approval cannot apply to a read-only native tool`）；非原生审批工具缺少运行时 `approval.reviewer` 会被阻止（`approval reviewer not configured`；不暴露、`call` 返回 `DENIED`、`list` 的 blocked 可见）。`isCapabilityApproval(policy, name)` 检查分类。

运行时选项 `approval`：`{ reviewer(who, tool, args, { owner, runId, decision })`（审批工具必需）；`reconcile(context)` 返回 `{ status: 'completed', output: string } | { status: 'failed' } | null`（默认 `null`；响应丢失时任务保持 running，直到宿主提供回执读取器）；`summary(tool, args)` 自定义申请人可见文本（默认 `Approve <tool>` + 受限参数摘要 ≤200 字符；总计 ≤2,048 字符）}。

审批分类工具以 SDK `tool()` 写规范构建（`requiresApproval: true`）：由编译参数映射生成严格 zod 输入（`buildCapabilityInputSchema`；保持 enum/const/array/object 保真）；输出为字符串，限制 30,000 UTF-8 字节且 JSON ≤63,000 字节（`\n…[truncated]`）；`authorize` = 策略允许 + 宿主 `authorize`（执行前复核）；执行使用原始工具名调用 provider（策略/摘要/审批人使用规范别名）；`readReceipt`/`reconcile` 来自 `options.reconcile`（默认 `null`）；`summary` 默认/自定义受限。

- 无审批的 `runtime.call` 与 `createAgent` → 写工具返回 `NOT_CONFIGURED`（`approval`），即使已授权也零 provider 调用；被阻止/未知工具 → `DENIED`。
- 配合 `createApp({ tools: runtime.tools, approvals: { name, version, store } })`：模型调用挂起为 `pending_approval`（零 provider 调用）；所有者不能批准（`DENIED`）；其他审批人 `app.resume(reviewerSession, runId, { decision: 'approve' })` 恰好执行一次 provider；拒绝执行 0 次；响应丢失时保持 `running` 直到 `reconcile` 完成（provider 仍只调用一次）；`app.run` 的策略/授权拒绝发生在 provider 之前。审批人必须是不同用户（SDK 强制）。
- 限制：分类是全局宿主写分类（无按租户/应用审批）；插件写工具的直接写入可提供 `approval.idempotencyKey`（业务键哈希为 `idempotencyKey`/`runId`；租户/作用域/工具隔离；旧工具回退参数哈希并在开发环境每个 (scope, tool) 警告一次 `DSH_APP_APPROVAL_IDEMPOTENCY_FALLBACK`，生产静默；非法键/声明 → `INVALID_INPUT` `approval.idempotencyKey`，不执行写入），但没有下游事务；挂起审批写入仍使用按运行持久化的键（回调被校验但不调用；尚无跨运行业务键去重）；默认 `reconcile` 为 `null`（响应丢失可能保持 running 直到宿主核对）；`reconcile` 上下文的 `args` 来自当前运行缓存（重启/跨主机后可能为 `{}`——不要用 args 做幂等）；CLI `capabilities call` 没有审批路径（除非运行时提供 `approval`，否则写工具因缺少 reviewer 被阻止）；`enable`/`disable` 不变。

## DSH 插件接入（工具型插件）

接入复用现有安装路径：`dsh-app plugins install <package[@version]|github:owner/repo[/dir][#sha]|id>`，支持 `--dry-run`、`--trust`、`--options`、`--config`，并在 `plugins.json` + `.dsh-plugins` 存储中固定精确版本；安装脚本保持关闭。只有暴露**工具**的插件会被接入（工具映射为 SDK `BusinessTool`）；Skill 走现有 skill 加载器/`dsh-app add skill`；UI、Skill、上下文、会话与服务类插件只作为目录/预设/文档，**不会**作为模型工具接入。

```sh
# 审查、安装（现有固定版本/信任路径），然后为租户/应用加入工具白名单：
npx --no-install dsh-app plugins install <tool-capable-plugin>@<exact-version> --dry-run
npx --no-install dsh-app plugins install <tool-capable-plugin>@<exact-version> --trust
npx --no-install dsh-app capabilities enable <tool1> <tool2> --tenant shop --app returns
npx --no-install dsh-app capabilities list --tenant shop --app returns --json
```

- **默认不暴露任何插件工具。** 已安装插件工具为 `readOnly: false`，需要按租户/应用显式加入白名单。
- `dshPluginProvider({ plugins, timeoutMs?, maxTenants? })`：`plugins` 为已安装清单（`plugins.json` 路径/URL）或显式条目；每次调用的 `timeoutMs`；按租户的温热 worker 池**最多 16 个**（超限返回 `TENANT_BUSY`）。`describe()` 使用探测 worker，返回已接入工具（`readOnly: false`，`origin` 为插件 id 或 `dsh-plugin`，被分配确定性宿主别名时还带 `originalName`）以及被阻止的工具/健康状态。
- **冲突工具与不支持的 schema：** 首次声明保留原名（原生 `web` 工具先处理并保留其名称）；冲突的 DSH 插件工具获得确定性宿主别名（`<prefix>_<original>`、`_2` 后缀；记录 `origin`/`originalName`；见[工具名、冲突与别名](#工具名冲突与别名)）；`provider.invoke` 接收原始工具名；不支持的输入 schema 与非法名称仍被阻止且不暴露（`health: degraded`，错误码 `blocked-tools`），绝不覆盖或别名化。
- **DSH 缺失：** provider 报告 `health: unavailable`，错误码 `DSH_UNAVAILABLE`；不暴露插件工具，原生 `web`/`notify` 仍可用。不会有静默回退绕过策略/授权。
- P1 接入的插件工具是白名单内的只读/已批准工具；**插件工具的写操作审批属于 P2**。宿主若接入可写插件，应仅为适当范围加入白名单。
- 规范工具名（含别名）是策略/审批/审计使用的名称。别名对给定的 provider/清单顺序是确定的；新增与已有工具名冲突的插件可能改变别名，请保持清单顺序稳定并在升级后复核白名单。安装新固定版本或移除插件通过 `dsh-app plugins install`/`plugins.json` 完成（插件安装的注册表/回滚仍为剩余决策；企业策略存储已实现）。

### 安装注册表与回滚（本地，P3 已实现）

- **注册表：** `.dsh-plugins/registry.v1.json`（严格 `{ version: 1, plugins: [record] }`；0600、普通文件、无符号链接、≤256 KiB、≤128 条记录）。记录：`{ id, package, version, selector, kind: 'manifest'|'package'|'community', trust: true, installedAt, tools[], previous?: { version, package, selector, installedAt, snapshot }, history[] }`（每 id 历史 ≤10，丢弃最旧；不含配置/密钥/绝对路径/URL；不伪造 tarball 完整性）。写入获取 `.dsh-app-install.lock`（忙 → `PLUGIN_CONFLICT`），CAS 重读 + 原子临时文件+重命名；损坏/符号链接/超大/模式错误 → 固定 `INVALID_INPUT`（`Plugin install registry is corrupt or unreadable`），绝不覆盖；dry-run/preview 不写入。
- **快照：** 替换不同固定版本/selector 时，将之前 `.dsh-plugins/<sha256(selector)>/` 存储内容 + 之前 `plugins.json` 行/记录保存到 `.dsh-plugins/.rollback/<id>/<sha256(identity)>/{manifest.json,store/}`（≤2048 文件 / 32 MiB / manifest ≤2 MiB；跳过符号链接且不恢复；阶段+重命名；失败安装丢弃新快照；首次安装无 previous；同固定版本重装不改历史）。
- **回滚：** `dsh-app plugins rollback <id> [--dry-run] [--trust]` — 默认或 `--dry-run` 是无写入预览（`{ ok: true, executed: false, plugin: <current>, previous: <target>, command }`）；`--trust` 校验快照（manifest/摘要/ref/行/存储哈希、普通文件/无符号链接穿越/边界）、获取安装锁、校验当前 registry + `plugins.json`、原子恢复之前存储目录 + 之前 `plugins.json` 行、更新 registry（当前 = previous）、**消费单层 `previous`**（不可来回切换；历史保留回滚记录）、无网络。无 previous → `INVALID_INPUT`（`No previous plugin version recorded`）；快照损坏/缺失 → `INVALID_INPUT`（`Previous plugin snapshot is missing or corrupt`）；manifest/package 之前版本无本地存储快照 → 仅预览，`--trust` → `NOT_CONFIGURED`（`Previous plugin version has no local store snapshot; reinstall it with plugins install`）；失败时补偿、无部分恢复。
- **查看/API：** `dsh-app plugins registry [--json]`、`dsh-app plugins history <id> [--json]`；`/tooling` 导出 `rollbackPlugin`、`pluginRegistry`、`pluginHistory`（+类型）。`plugins restore --trust` 不变，但为恢复的同 selector 安装记录缺失的 registry 条目；`plugins list --json` 不变；安装结果新增 `updated`。
- **限制：** 仅按项目本地；无远程注册表/自动升级；仅本地计算的快照哈希（无包 tarball 完整性）；仅从本地存储快照回滚；回滚消费 `previous`（不可来回切换）；旧/新存储目录不 GC；快照跳过符号链接/`.bin` 链接/空目录；注册表损坏会阻止安装/回滚直到修复；无跨文件 journal。

## 温热的 DSH 插件 worker

`dshPluginProvider` 由 `src/runtime/plugin-worker.ts`（以及共享的 `src/runtime/plugin-worker-core.ts`，位于 DSH 适配器边界）中的 `createPluginWorker({ plugins, timeoutMs?, signal? })` 支撑：一个持久的 **`DeepSeekHarness` 子进程**（sdk-minimal profile、回环脚本模型端点、与 runner 相同的插件 profile 补丁）在调用之间保持温热；插件代码只在 DSH 子进程中运行，绝不在宿主中。`invoke(tool, args, { signal?, timeoutMs? })` 返回 `{ tool, text }`；`tools()` 条目带有可选的所属 `plugin` id。

在 DSH 0.3.0-rc.4 / Node 24.24.0 上以计算器 `evaluate_expression` 实测：首次调用 **≈1.1–1.3 s**（启动 harness + 加载插件），温热调用 **≈37–43 ms**，而 `callPluginTool` 每次约 **1.1–2.0 s**（测试套件：baseline 1565 ms、cold 1344 ms、warm 43 ms、warm2 37 ms）。预热的逐调用 worker 池仍作为同一 provider API 下的后备方案。

- 每个 harness 上的调用**按 FIFO 串行化**；每个 `invoke` 获得新的 DSH 会话，而插件模块状态保留在子进程中。并行/租户隔离使用 worker 池；能力 provider 维护按租户的 worker（最多 16 个）。
- 保护措施：声明工具强制校验、插件工具清单/上下文标记检查、JSON 参数在启动 harness 前拒绝超过 **64,000 字节**、DSH/Ajv schema 校验；只接受匹配的 `call_0` `tool_result` 作为回执（绝不返回模型文本）；工具输出限制为 **4 MiB**（超限 `INVALID_OUTPUT`）。
- 中止/超时 → 立即返回 `ABORTED`；子进程清理在后台继续，下一次调用等待并启动新的 harness。harness 崩溃 → 一次 `RUNTIME_FAILED`，随后下一次调用自动重启。`close()` 幂等并回收子进程。
- 环境变量被清理，使用私有临时根目录，回环模型端点使用令牌认证。sdk-minimal 是非交互式的：worker 内**没有用户提问/审批提示**。
- DSH 0.3 特性：较大的工具输出会在回执前触发一次 `CONTEXT CHECKPOINT COMPACTION` 辅助模型请求；worker 以中性方式回答它，并只接受 `call_0` `tool_result` 作为回执（调用时模型调用上限为 8）。
- 现有 `callPluginTool`/`describePluginTools` 行为不变（共享辅助已重构；调用路径也容忍压缩请求）。`dsh-plugin test|report`、`dsh-app plugins install|verify` 与 plugin-kit 仍是校验/安装路径；见 [plugin-kit 指南](plugin-kit.zh-CN.md)、[插件兼容性报告](plugin-compatibility.zh-CN.md)、[DSH 原生运行时](dsh.md#中文说明)。

## `dsh-app capabilities` CLI

```text
capabilities list [--tenant t] [--app a] [--manifest file] [--config file] [--json]
capabilities tools [--tenant t] [--app a] [--manifest file] [--config file] [--json]
capabilities call <tool> [json|--file args.json] [--tenant t] [--user u] [--app a] [--manifest file] [--config file] [--timeout ms] [--json]
capabilities enable|disable <tool...> [--tenant t] [--app a] [--config file] [--json]
```

- `--manifest` — 已安装 DSH 插件清单；默认 `plugins.json`。文件不存在时只列出原生 `web` 能力包（宿主模式无需 DSH 或策略文件即可工作）。
- `--config` — 本地策略文件；默认 `dsh.capabilities.json`（缺失即空策略）。
- `--tenant` — 租户范围；默认 `local`。`--user` — 调用主体；默认 `cli`。`--app` — 可选应用范围。
- `call` 参数是 JSON 对象，可位置传入或通过 `--file args.json`；≤**64,000 字节**；`--timeout ms` 限制调用（超时 `ABORTED`）。`call` 打印受限文本输出，加 `--json` 时打印 `{ "ok": true, "tool": ..., "text": ... }`。
- `list` 打印带健康状态/被阻止工具及每个工具 `name`（规范别名）、`originalName`（被别名时）、`origin`（设置时）、`allowed`/`exposed` 的能力描述；`tools` 打印同样字段的扁平工具列表；两者都返回 `{ "ok": true, ... }` 并支持 `--json`（紧凑 JSON；默认格式化 JSON）。`call`/`enable`/`disable` 接受别名；原始冲突插件名不能单独调用。`enable`/`disable` 写入策略文件并报告 `{ policy, tenant, app?, enabled|disabled, tenants }`。
- 所有命令成功退出码为 `0`；错误向 stderr 打印一个 JSON 对象（`{ "ok": false, "code": "...", "message": "..." }`）并退出 `1`；`--help` 打印用法。
- 全局 `--json`/`--markdown` 参数只在**字面量 `--` 之前**剥离：`dsh-app capabilities list --json` 有效，而 `--` 之后的参数原样传递（例如 `dsh-app add mcp <cmd> ... -- --json` 会把 `--json` 保留为 MCP 服务器参数）。`capabilities` 命令请在字面量 `--` 之前使用 `--json`。
- `--` 本身不是 capabilities 命令参数；capabilities 解析器不接受 `--` 分隔符。

## 原生 `web` 能力包

`src/connectors/web.ts` 导出 `webSearch(options)`、`webFetch(options)`、`webTools(options)`（宿主 `BusinessTool`）、`searchWeb`/`fetchWeb` 与边界常量；`src/capabilities/web-provider.ts` 中的 `nativeWebProvider(options)` 把 `web_search` 与 `web_fetch` 暴露为 `readOnly: true`、来源 `native` 的工具。在宿主/无 DSH 模式（或需要企业 provider 控制）下，这是 web 能力；DSH 运行时可用时，官方 DSH web 预设（`dsh-tool-web`、`dsh-web-fetch-http`；见[官方 DSH 预设](#官方-dsh-预设)）是首选。

搜索（`web_search`）：
- Provider：`duckduckgo`（默认；免密钥 HTML）、`brave`、`tavily`、`exa`、`serper`、`custom`（宿主 endpoint/method/query/count/结果字段路径/`map`）。宿主通过 `apiKey` 或 `apiKeyEnv` 持有密钥；默认变量：`BRAVE_SEARCH_API_KEY`（或 `BRAVE_API_KEY`）、`TAVILY_API_KEY`、`EXA_API_KEY`、`SERPER_API_KEY`。密钥留在宿主，绝不发送到 DSH 子进程或模型输入。
- 选项：`timeoutMs` 默认 15,000 / 最大 60,000；`maxBytes` 默认 1 MiB / 最大 4 MiB；`headers`（仅宿主；保留/敏感名称被拒绝）；`fetchImpl`、`authorize`、`name`/`description` 覆盖。
- 输入/输出：查询 ≤500 字符，`count` 1–10（`WEB_MAX_RESULTS`），URL ≤2048 字符；结果是受限的 `{ title, url, snippet }`（标题/摘要/URL 长度截断；≤10 条结果）；输出 ≤63,000 字节。
- 错误：`INVALID_INPUT`（选项/输入不合法）、`DENIED`（授权钩子/被阻止主机）、`ABORTED`（超时或调用方中止）、`TOOL_FAILED`（上游/解析失败）、`NOT_CONFIGURED`（缺少 provider 密钥/配置）、`INVALID_OUTPUT`（provider 响应格式错误）。

抓取（`web_fetch`）：
- `allow`/`deny` 主机列表：普通条目匹配精确主机（`docs.example.org`）；以 `.` 或 `*.` 开头匹配该域名及子域名；deny 优先。省略 allow 列表不施加主机白名单限制（私有地址仍被阻止）。
- SSRF/网络：回环、私有、链路本地与元数据地址默认被阻止（`allowPrivate: true` 仅用于测试）；仅允许不含凭据的 `http(s)` URL；`redirect: 'error'`；内容类型白名单（默认 HTML/plain/Markdown/JSON/XML/CSV）；不携带 Cookie 或凭据；最小固定 User-Agent；测试可注入 `lookupImpl`/`fetchImpl`。
- 边界：`timeoutMs` 默认 20,000 / 最大 60,000；`maxBytes` 默认与最大值均为 4 MiB（`WEB_MAX_RESPONSE_BYTES`）；`maxChars` 默认 20,000 / 硬上限 60,000；可选 `title`/`links` 提取（≤10 个链接、链接 URL ≤1024 字符）；输出 ≤63,000 字节。
- 错误：`INVALID_INPUT`（URL/选项不合法）、`DENIED`（主机被阻止/授权钩子拒绝）、`ABORTED`（超时/调用方中止）、`TOOL_FAILED`（上游/解析失败）、`NOT_CONFIGURED`（缺少配置）、`INVALID_OUTPUT`（响应无效）。

```js
import { webTools } from '@yuhangwu97/dsh-app-sdk/capabilities'

const tools = webTools({
  search: { provider: 'duckduckgo' },
  fetch: { allow: ['docs.example.org', '.example.org'], deny: ['internal.example.org'], maxChars: 20_000 },
  authorize: (context, tool, input) => context.principal.tenant === 'shop',
})
```

## 原生 `notify` 能力包

`src/connectors/notify.ts` 是**没有模型工具**的出站通知适配器：它不注册到 `createCapabilityRuntime`，模型无法调用它。它供宿主代码与 Studio 控制台发送审批/提问/运行/系统通知。

事件（`NotifyEvent`）：`type`（内置 `NOTIFY_EVENT_TYPES`：`approval.pending`、`question.pending`、`run.completed`、`run.failed`、`capability.installed`、`system`；宿主可发送其他小写点分类型）、`tenant`、`subject`、`text`（≤4 KiB UTF-8）、可选 `id`（省略时生成确定性的内容 id）、`app`、`url`、`at`、`data`（受限 JSON 对象）。事件会被归一化/校验（`normalizeNotifyEvent`），`notificationEvents` 可构造常见事件；`notificationId(event)` 计算稳定 id。

通道：
- `webhook` — `url`（默认环境变量 `NOTIFY_WEBHOOK_URL`）、`secret`（默认环境变量 `NOTIFY_WEBHOOK_SECRET`）、可选 `name`、`allowPrivate`（默认 false）、`headers`（保留签名/时间戳/帧头名称被拒绝）。有 secret 时发送 HMAC-SHA256 签名头与可由 `verifyNotifySignature(headers, rawBody, secret, { now?, toleranceMs? })` 校验的时间戳；无 secret 时发送稳定事件 id 且不带签名头。
- `feishu` — 飞书自定义机器人 webhook（`webhookUrl`，默认环境变量 `FEISHU_WEBHOOK_URL`；`secret`，默认环境变量 `FEISHU_WEBHOOK_SECRET`；可选 `endpoint` 覆盖用于测试/自托管代理）、`format` 为 `'card'`（默认）或 `'text'`、可选 `name`、`allowPrivate`；卡片/文本载荷包含链接/备注与可选的自定义机器人签名。
- `NOTIFY_ENV_NAMES` 列出四个环境变量名（`NOTIFY_WEBHOOK_URL`、`NOTIFY_WEBHOOK_SECRET`、`FEISHU_WEBHOOK_URL`、`FEISHU_WEBHOOK_SECRET`）。

发送：`createNotifier({ channels, timeoutMs?, retries?, concurrency?, tenant?, allowHosts?, allowPrivate? })` → `{ channels, send(event, { signal? }) }`；`notifyChannel(channelConfig, options?)` 是单通道发送器；`notify(event, options)` 发送一次。
- `timeoutMs` 默认 10,000（1–60,000）；`retries` 在首次尝试后 0–3 次（默认 0），仅针对网络错误、超时、`429` 与 `5xx`；`concurrency` 1–16（默认 4）。
- `tenant`：设置后，其他租户的事件以 `DENIED` 失败；`allowHosts`：精确的出站主机白名单（小写主机名；不绕过私有地址阻止）；`allowPrivate` 默认 false。
- 多渠道发送报告每个通道的 `{ channel, kind, ok, status?, error?, attempts }`，并共享一个稳定事件 id；某个通道失败不会掩盖成功通道；错误文本绝不包含上游响应体、URL 或密钥。
- 错误：`INVALID_INPUT`（事件/配置/选项/URL 不合法）、`DENIED`（租户不匹配、主机不允许、私有主机被阻止）、`NOT_CONFIGURED`（通道/URL/密钥配置缺失）；单通道失败携带固定错误码（调用方中止/超时为 `ABORTED`，传输/响应失败为 `TOOL_FAILED`）。

```js
import { createNotifier, notifyChannel, verifyNotifySignature } from '@yuhangwu97/dsh-app-sdk/capabilities'

const notifier = createNotifier({
  channels: [
    { kind: 'webhook', name: 'ops', url: process.env.NOTIFY_WEBHOOK_URL, secret: process.env.NOTIFY_WEBHOOK_SECRET },
    { kind: 'feishu', name: 'feishu', webhookUrl: process.env.FEISHU_WEBHOOK_URL, secret: process.env.FEISHU_WEBHOOK_SECRET, format: 'card' },
  ],
  retries: 2,
  concurrency: 2,
})
const result = await notifier.send({
  type: 'approval.pending',
  tenant: 'shop',
  subject: 'Refund approval needed',
  text: 'Order A41 refund approval is waiting in Studio.',
})
```

Studio 通知使用同一个能力包与四个环境变量名；见 [Studio 能力与通知面板](#studio-能力与通知面板)。

### 共享 PostgreSQL 配额限流器（已实现）

- 运行时选项 `quotas?: CapabilityQuotas` 优先于内存 `quota` 选项；`acquire` 会被等待，并应用于每次 provider 调用（读取、`call` 与通过审批的写执行）。在 `acquire` 之前被拒绝的调用不计数；速率计入已准入的尝试，即使 provider 之后失败；数据库不可用时失败关闭（不回退本地）；代价是逐调用数据库往返；内存 `createCapabilityQuotas` 仍是按节点/开发后备。
- `createPostgresCapabilityQuotas(pool, { requestsPerMinute? = 60, concurrency? = 8, leaseMs? = 60_000 (1000..600000), maxTenants? = 1024（仅校验，共享模式不强制执行）, now?, schema? = 'dsh_app', lockTimeoutMs? = 5_000 })` 使用结构化 `PostgresPool`/`acquirePostgres`（不依赖 `pg`）与 `postgresCapabilityQuotaSchema`（`dsh_app.capability_quota_window(tenant, window_start bigint 分钟索引, count, PK(tenant, window_start))` 与 `dsh_app.capability_quota_active(id text PK, tenant, expires_at bigint)` + 索引 `(tenant, expires_at)`）。在 primary 上部署一次 schema（例如经 `postgresHaPool` 的 Patroni primary）；应用角色需要对两张表 SELECT/INSERT/UPDATE/DELETE；定期清理旧窗口行。
- 跨无状态节点的按租户固定 60 秒请求窗口 + 并发租约；acquire 事务：`BEGIN`、可选 `set_config('lock_timeout')`、中止复查、删除该租户过期租约（清理陈旧租约；租约 TTL 限制崩溃 worker）、统计活跃数、`>= concurrency` → 回滚 `TENANT_BUSY('capability quota')`、插入随机 UUID 租约（`expires_at = now + leaseMs`）、窗口 `INSERT ... ON CONFLICT DO UPDATE count = count + 1 WHERE count < $limit RETURNING count`（无行 → 回滚 `TENANT_BUSY`）、`COMMIT`；任何 `AppError` 回滚；回滚失败销毁连接；`40001`/`40P01`/`55P03` → `TENANT_BUSY`；连接/查询/行错误 → `RUNTIME_FAILED`；遵守 `ABORTED`；连接始终释放；release 是尽力而为、幂等的按 id `DELETE` 租约（数据库错误被吞掉；租约 TTL 恢复）。共享模式不驱逐租户（`maxTenants` 仅校验）。

## 企业策略存储、配额与审计

`CapabilityRuntimeOptions` 新增：
- `policyStore?: CapabilityPolicyStore` — 创建时优先于内联 `policy` 与 `policyFile`；策略检查前最多每 `policyRefreshMs`（默认 5,000 ms；`0` 每次检查；最大 3,600,000 ms）重新读取策略。deny/allow 变更在刷新后生效；工具暴露列表在运行时创建时固定；存储读取失败以 `RUNTIME_FAILED` 失败关闭，不回退旧策略。
- `quota?: CapabilityQuotaOptions` — 本进程的按租户请求速率与并发限制（内存、按节点）。
- `audit?: CapabilityAuditSink` — 尽力而为的能力事件 sink（不含参数、提示词或结果）。

策略存储（`CapabilityPolicyStore`）：`{ read(): { policy, revision }, write(policy, expectedRevision): { policy, revision } }`；`write` 是乐观 CAS（`expectedRevision` 为 null 表示策略必须尚不存在）；过期/竞争写入返回 `REVISION_CONFLICT`。
- `createFileCapabilityPolicyStore(file)` — revision 为存储字节的 SHA-256；原子 `0600` 临时文件+重命名，256 KiB 上限，拒绝符号链接/非普通文件/损坏内容；CAS 仅在进程内串行（多节点用 Postgres）。
- `createMemoryCapabilityPolicyStore(initial?)` — 测试/单进程示例用的内存存储；revision 为策略 JSON 的 SHA-256。
- `createPostgresCapabilityPolicyStore(pool, { schema?, id?, lockTimeoutMs? })` — 结构化 `PostgresPool`/`acquirePostgres`（不依赖 `pg`；应用提供如 `postgresHaPool`/`pg.Pool`）；表 schema `postgresCapabilityPolicySchema`（`dsh_app.capability_policy`：id、revision bigint ≥1、policy jsonb、updated_at）；带 `lock_timeout`（默认 5,000 ms）的事务 CAS；过期 → `REVISION_CONFLICT`；数据库/连接/行错误 → `RUNTIME_FAILED`；`40001`/`40P01`/`55P03` → `TENANT_BUSY`；校验标识符；schema 在 primary 上部署一次（应用角色需要 SELECT/INSERT/UPDATE）；每次读取都访问数据库（无本地缓存）、每次写入都是单行 CAS，因此无状态节点共享状态并在数据库不可用时失败关闭（无脑裂写入）；HA 使用 Patroni 管理的 primary（`postgresHaPool`，见 [PostgreSQL HA](postgres-ha.zh-CN.md)）。没有内置审计表。

配额（`createCapabilityQuotas({ requestsPerMinute = 60, concurrency = 8, maxTenants = 1024, now? })`）：固定 60 秒请求窗口与按租户并发；`acquire(tenant, signal?)` 返回幂等的 `release()`（在 `finally` 调用）；超限或活跃租户表满 → `TENANT_BUSY`（`capability quota`）；预先中止的信号 → `ABORTED`；租户隔离；`maxTenants` 限制保留计数，按最旧优先驱逐空闲/过期租户，绝不驱逐活跃租户。内存限流器（`createCapabilityQuotas`）是按节点/单节点回退；共享 PostgreSQL 限流器（`createPostgresCapabilityQuotas`，`quotas` 选项）跨副本执行全局限制。配额应用于每次 provider 调用（读取、`call` 与通过审批的写执行）之外；被拒绝在配额之前的调用不计数。

审计（`CapabilityAuditEvent`、`CAPABILITY_AUDIT_TYPES`）：类型 `capability.invoke`、`capability.deny`、`capability.error`、`capability.quota`；结果 `ok`、`denied`、`error`、`limited`；字段 `tenant`、`user`、`app?`、`tool`、`source`、`provider`、`version`、`outcome`、`code?`、`durationMs?`、`at`；严格 schema——不含参数、提示词、结果、密钥或额外键（额外键被拒绝）。
- `createSafeCapabilityAuditSink(sink, onError?)` — 尽力而为包装（规范化/传输/日志失败绝不让能力调用失败；可选观察者）；`createMemoryCapabilityAuditSink(max = 1000)` — 内存 sink；`createAuditJournalSink(journal)` — 结构化 `{ append(event) }`（现有治理 `AuditJournal` 没有通用 append；由宿主适配）。
- 运行时 `audit` 在 provider 调用成功时发出 `capability.invoke`（`ok`；读取、通过审批的写执行或直接 `call`），策略/宿主授权拒绝与已知被阻止的 `call` 发出 `capability.deny`（`denied`），provider/其他失败（含 `ABORTED`，带 code）发出 `capability.error`（`error`），`TENANT_BUSY` 发出 `capability.quota`（`limited`）；记录耗时；写工具直接调用 `NOT_CONFIGURED`/待审批不发出 invoke 事件（写执行只在实际通过审批调用 provider 时审计）；审计失败被吞掉。
- HA 摘要：无状态网关/API 节点共享 Postgres 策略存储（以及现有检查点/账本/记忆存储，经 `postgresHaPool`/Patroni）；DSH 插件 worker 是按节点/按租户的温热 harness；配额按节点；审计交给宿主 sink；策略存储失败时失败关闭。

## 原生记忆能力包（P3，可选启用）

原生 `memory` 能力包（`nativeMemoryProvider({ store?, capabilityId? })`；source `native`，id 默认 `memory`）是**可选启用**的：运行时选项 `memory?: CapabilityMemoryOptions | boolean` 默认禁用；`true`/`{}` 创建新的内存存储；`{ store, capabilityId? }` 接入宿主存储；`false`/`undefined` 禁用。CLI `capabilities list|tools` 会以临时内存存储包含记忆能力包。

- **工具：** `memory_remember`（写，内在 `requiresApproval: true`；文本 1..4000 字符非空、tags ≤8（每个 ≤64）、namespace ≤64、source ≤256；按调用者 `{tenant, user}` 隔离；返回 `{ id, revision, createdAt }`）、`memory_search`（只读，**原生默认启用**，同 `web`；query ≤512、tags 全匹配过滤、精确 namespace、limit 1..10 默认 5；按租户+用户隔离；确定性词法+新近度评分；返回 `{ records: [{ id, revision, text, tags, namespace?, source?, createdAt, updatedAt, score }], truncated }`，有效 JSON ≤62,000 字节）、`memory_recall`（只读；按 id 精确读取；未知/跨范围 → `DENIED`）、`memory_forget`（写，内在 `requiresApproval: true`；删除一条记录；未知/已忘记 → `DENIED`；返回 `{ id, forgotten: true }`）。
- **写操作需审批：** 内在 `requiresApproval` + 策略 allowlist 条目 + 运行时 `approval.reviewer`；缺少 reviewer 被阻止（`approval reviewer not configured`）；原生只读工具出现在策略 `approval` 中被阻止（`approval cannot apply to a read-only native tool`——读取工具不受影响）。`createApp` 审批流：`memory_remember` 挂起，审批人批准 → 存储一次，拒绝 → 0 次，所有者不能批准，响应丢失保持 running（默认 `reconcile: null`）；无审批的 `call`/agent → `NOT_CONFIGURED`（`approval`）。读取工具可被策略 deny 禁用，默认启用。默认审批摘要含 ≤200 字符参数摘录——宿主可传 `approval.summary` 避免展示记忆文本。
- **存储接缝：** `CapabilityMemoryStore { remember(scope, input), get(scope, id), search(scope, query), forget(scope, id), close?() }`；`createMemoryCapabilityMemoryStore()`（内存）与 `createFileCapabilityMemoryStore(file, { maxRecords?, maxScopes?, now? })`（明文 0600 原子文件存储、O_NOFOLLOW、严格版本化 JSON、≤4 MiB、拒绝损坏/符号链接/超大）。租户+用户 ACL，按范围单调 revision（forget 也推进计数）。上限：默认每范围 1000 条（最大 10,000）、默认 10,000 范围（最大 100,000）、文本 ≤4000 字符/16 KiB、tags ≤8、query ≤512、搜索 limit ≤10；满 → `TENANT_BUSY`；非法输入 → `INVALID_INPUT`；其他存储错误 → `TOOL_FAILED` 且不回显内容。**尚无 Postgres 记忆存储**——宿主可实现该接口。能力层是 provider；会话记忆（`createMemory`/`/memory`）保持独立。
- **安全：** 记忆文本是不可信模型数据，作为数据返回、绝不当指令（提示注入风险）；不静默采集、不从会话/模型输出抽取——只有显式 `memory_remember` 写入；审计事件绝不含记忆文本、tags、query 或 id；错误不回显内容。不保证 PII/密钥安全：保留期由宿主存储负责（文件存储明文 0600）。
- **CLI：** `dsh-app capabilities list|tools` 显示记忆能力包；读取默认启用，可用临时内存存储调用；写操作在 CLI 中被阻止（无审批人/审批流）；策略 deny 可禁用工具。
- **测试：** `test/capability-memory.test.mjs`（11 个测试）。

## Studio 能力与通知面板

Studio 控制台提供只读的 **Capabilities** 管理页与三个 HTTP 端点。它们使用公开的 `/capabilities` 子路径以及控制台工作目录中的本地 `dsh.capabilities.json` / `plugins.json` 文件（可通过 `ConsoleHttpOptions.capabilities` 配置——`root`、`allowPrivateNotify`、默认 30,000 的 `providerCacheTtlMs`、默认 8,000 的 `notifyTimeoutMs`、`env`）。通知测试历史与 `capabilityNotify` 审计事件自动使用控制台自己的 CheckpointStore（传给 `createEnterpriseConsole` 的 store）——`ConsoleHttpOptions.capabilities` 没有新选项。能力服务是 Studio 内部实现（`studio/src/console/capabilities.ts`）；`EnterpriseConsole` 新增 `capabilityNotificationHistory`、`appendCapabilityNotification` 与 `auditCapabilityNotification`（供 HTTP handler 使用）；没有新的 Studio 根导出。

面板：
- **Capabilities** 管理页：provider 清单（id、来源、版本、健康徽标、被阻止工具、工具数）、工具表（名称、provider、来源、只读、允许/拒绝、描述；被别名的工具在名称下方显示 `Original name: <originalName>`）、策略摘要（`dsh.capabilities.json` 已加载/缺失、版本；注册清单 `plugins.json` 存在/缺失；应用/租户范围；截断提示）、计数（providers/tools/allowed/blocked）、通知通道标签与最近测试结果（控制台 store 可用时按租户持久化，否则保存在内存；最多 20 条），以及主按钮 **Send test notification**（未配置通道时禁用；成功/失败/`NOT_CONFIGURED`/`DENIED` 有英文提示）。英文导航项 **Capabilities**（网格图标）位于 安全与合规 下的 操作审计 之后。
- 页面对于 provider/工具/策略是只读的；测试通知是唯一的写操作；应用范围仅通过 API 指定（`?app=` / `{"app":...}`——UI 没有应用范围输入）。只有控制台管理员能看到该管理页（`capabilities` 属于管理页面集合）。测试发送会向租户控制台状态追加一条 `capabilityNotify` 审计事件，可在 Studio 的 Operations Audit 视图中以 `发送通知测试` 查看成功/失败、通道、失败数、应用范围与失败码。测试发送后 UI 会先尽力刷新 `GET /api/state` 再重新加载能力页，避免审计版本变化导致后续版本化 Studio 操作使用过期快照。

端点（都需要已认证且**角色为 `admin`** 的控制台会话：reviewer/auditor/member 收到 `403 DENIED`；无令牌/未知令牌收到 `401`；跨源 GET/POST 收到 `403`；`X-Console-Tenant` 处理与其他管理操作一致）：
- `GET /api/capabilities[?app=<app>]` — 管理员所属租户与可选应用的只读 provider/工具清单与策略允许状态。未知查询键或重复 `app` → `400 INVALID_INPUT`；策略文件无效 → `400 INVALID_INPUT`；缺少 `plugins.json` → 只有原生 `web`；DSH 缺失 → `200` 且带 `dsh-plugins` 不可用行。响应：`{ ok: true, tenant, app: string|null, manifest: { file: 'plugins.json', present }, policy: { file: 'dsh.capabilities.json', present, version }, providers: [{ id, source, version, health: { state, code?, detail? }, blocked: [{ name, reason }], tools: [{ name, provider, source, readOnly, allowed, description, origin?, originalName? }] }], tools: [...], counts: { providers, tools, allowed, blocked }, truncated }`。
- `GET /api/capabilities/notifications` — 不接受查询参数（任何查询 → `INVALID_INPUT`）。响应：`{ ok: true, tenant, configured, channels: [{ kind, name }], env: NOTIFY_ENV_NAMES, retention: 20, recent: [...] }`。只返回通道标签/类型与环境变量名——绝不返回 URL 或密钥。`recent` 是租户的测试发送历史（最新在前，硬上限 **20**）：控制台 CheckpointStore 是权威来源（`studio.capabilities.notifications.v1.<sha256(JSON.stringify([tenant]))>`，每租户一个 JSON 数组）；本 handler 的内存结果会按最新在前合并到已存记录之前，用于尚未持久化的条目（按多重集匹配，因此重复的确定性通知 id 会保留）。store 读取失败时回退到内存 recent；损坏的存储历史在写入时失败关闭（append 绝不覆盖），全新的 handler 在修复前看到空历史。历史按租户隔离且只有租户管理员可读；除 20 条上限外没有 TTL、分页或导出。
- `POST /api/capabilities/notifications/test` — 不接受查询；要求 `Origin` 等于 Studio origin、`X-Console-Tenant` 等于会话租户、`Content-Type: application/json`；JSON 对象请求体 ≤4,096 字节且只允许 `{}` 或 `{"app":"<scope>"}`（未知键/数组/其他类型 → `400 INVALID_INPUT`）；通过环境变量配置的通道发送一条受限的 `system` 事件（`subject: "Studio notification test"`，固定文本）；响应 `200` 与 `{ ok, id, type: 'system', at, app?, results: [{ channel, kind, ok, status?, error?, attempts }] }`。单通道失败以固定错误码与 HTTP 状态捕获，仍返回 `200` 且 `ok: false`；未配置通道 → `503 NOT_CONFIGURED`；通道配置无效（例如非飞书主机）→ `400 INVALID_INPUT`；回环/私有目标 → `403 DENIED`；意外运行时失败 → `RUNTIME_FAILED`。请求期限为 25 秒；通知器超时默认 8 秒。
- **历史与审计写入（尽力而为）：** 发送后，handler 通过 CAS 把结果追加到租户的存储历史（最多 4 次尝试；最新在前，硬上限 20；损坏的 store 绝不被覆盖；store 失败时条目保留在内存回退中），并追加一条 `capabilityNotify` 审计事件（控制台状态 `events`；CAS/写入路径，最多 4 次重试）。两者都是尽力而为：历史或审计失败绝不使通知响应失败（仍返回 `200` 与结果）。被拒绝/无操作请求（`NOT_CONFIGURED` 503、`DENIED` 403、`INVALID_INPUT` 400、非管理员/未认证、GET 读取）不写历史也不写审计。审计事件为 `{ actor: <who.user>, action: 'capabilityNotify', target: <应用范围匹配 /^[a-zA-Z0-9_-]{1,64}$/ 时取应用范围，否则为 'notifications'>, at: <ISO 时间戳>, requestId: <通知事件 id，例如 ntf_<32hex>>, capabilityNotify: { ok, app?, channels: ['webhook'|'feishu'], failed: <数量>, results: [{ channel, kind, ok, status?, error?, attempts }], code?: <首个失败固定错误码> } }`——不含 URL、密钥、主题、事件文本、参数或 PII。历史条目只保留固定结果字段（`{ ok, id, type: 'system', at, app?, results: [...] }`）。
- **回环限制：** 回环/私有通知目标默认被拒绝（SSRF 保护）。测试或自托管本地接收方请设置 Studio 选项 `capabilities.allowPrivateNotify: true`（默认 false）；这不会绕过其他环境通道/主机保护。
- **DSH 缺失降级：** 如果 `plugins.json` 存在但 DSH 运行时/插件 worker 不可用，provider 列表仍包含原生 `web`（ready），并把 `dsh-plugins` 报告为 `health: { state: 'unavailable', code: 'DSH_UNAVAILABLE', detail: ... }`，无工具；损坏/不可读的插件清单会回退为原生 web 能力包加同样的 `dsh-plugins` 不可用行。通知不依赖 DSH。
- 冲突的插件工具在 `name` 中显示为规范别名，并带 `originalName`（声明名）与 `origin`；Studio 视图使用与 `capabilities list|tools` 相同的工具结构。
- 边界：最多包含 50 个 provider、203 个工具与 100 个被阻止条目（截断时 `truncated: true`）；provider/工具名 ≤64 字符，描述 ≤300 字符，健康详情 ≤200 字符，被阻止原因 ≤120 字符，错误文本 ≤64 字符；响应中不出现文件系统路径、出站 URL 或密钥；provider 清单按 `providerCacheTtlMs` 缓存（默认 30 秒，以清单大小/mtime 为键）。

- **策略端点（已实现）：** `GET /api/capabilities/policy`（仅管理员；不接受查询 → `INVALID_INPUT`）通过核心文件策略存储读取 `<root>/dsh.capabilities.json`，返回 `{ ok: true, file: 'dsh.capabilities.json', present, revision: <精确存储字节的 SHA-256 hex>|null, policy }`；文件缺失为 `{ present: false, revision: null, policy: { version: 1 } }`；损坏/无效/非普通/超大（>256 KiB）文件 → `400 INVALID_INPUT`（固定；无路径/详情）；受核心策略解析器限制；无路径/密钥。`POST /api/capabilities/policy`（管理员 + `Origin` == Studio origin + `X-Console-Tenant` == 会话租户 + `Content-Type: application/json`；请求体 ≤64 KiB 且恰为 `{ expectedRevision, policy }` 的严格 JSON 对象；未知/缺失键、数组、坏 JSON、超大请求体或查询 → `400 INVALID_INPUT`）要求 `expectedRevision` 为 `null` 或 64 位小写 SHA-256 hex，并用 `parseCapabilityPolicy` 校验 `policy`；先预读当前策略（损坏/不可读 → `400 INVALID_INPUT`，绝不被覆盖），过期 → `409 REVISION_CONFLICT`，缺失 + `null` → 创建，然后由核心文件存储执行原子 CAS 写入（`0600` 临时文件+重命名）；成功响应 `{ ok: true, revision, policy }`（无 file/path；不接受路径覆盖）；成功后尽力追加 `capabilityPolicy` 审计事件（审计失败被吞掉；失败/过期/无效写入不记录审计）。
- **审计列表（已实现）：** `GET /api/capabilities/audit?limit=<1..100>`（仅管理员、绑定租户）只返回 `capabilityNotify` 与 `capabilityPolicy` 控制台事件，按 `at` 降序最新在前（对插入稳定）：`{ ok: true, limit, events: [{ actor, action, target, at, requestId?, revision?, capabilityNotify?, capabilityPolicy? }] }`；`limit` 默认 50，严格十进制 1..100（`0`/`101`/负数/小数/前导零/空/重复/未知查询 → `400 INVALID_INPUT`）；不含主题/正文/URL/密钥；其他动作永不返回；每个租户管理员只能看到自己租户的事件。
- **UI（已实现）：** 面板获取 `/api/capabilities`、`/api/capabilities/notifications`、`/api/capabilities/audit?limit=50` 与 `/api/capabilities/policy`（策略单独获取，因此损坏的策略错误显示在 Policy editor 中而其余面板仍渲染）。**Policy editor** 显示文件/存在/版本、预填格式化 JSON 的文本域与 **Save policy**（客户端 `JSON.parse`，POST `{ expectedRevision, policy }`，成功提示 + 尽力 `GET /api/state` 刷新 + 重新加载；`REVISION_CONFLICT` 显示固定消息并重新加载最新策略；`INVALID_INPUT` 保留文本域；策略加载失败时禁用保存）。**Capability audit** 表（`Time/Actor/Action/Target/Details`）显示最新事件、英文动作标签（`Send test notification`、`Update capability policy`）和受限详情（≤240 字符）；策略保存/测试发送后刷新审计；只用 DOM 文本节点（无 `innerHTML`）。
- **`capabilityPolicy` 审计事件：** `{ actor: <who.user>, action: 'capabilityPolicy', target: 'policy', at, capabilityPolicy: { revision, tenants: [排序后的名称，最多 50 个], approval, allow, deny } }`（`allow` = 租户+应用范围的 allow 总数；`deny` = 全局+租户+应用 deny 总数；`approval` = 策略 approval 数量；计数保持完整；不含工具名/规则/路径/URL/密钥；顶层 `revision` 对其他动作仍为整数）；可在 `GET /api/state` 与 Operations Audit 查看（`更新能力策略` 标签，详情 版本/租户/允许/拒绝/审批）。
示例（控制台 handler 令牌 + 租户头）：

```sh
curl -s -H "Authorization: Bearer $TOKEN" -H "X-Console-Tenant: shop" \
  "http://127.0.0.1:18874/api/capabilities?app=returns"
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "X-Console-Tenant: shop" \
  -H "Origin: http://127.0.0.1:18874" -H 'Content-Type: application/json' \
  -d '{"app":"returns"}' "http://127.0.0.1:18874/api/capabilities/notifications/test"
```

## 官方连接器目录

官方连接器目录是 `examples/dsh-connectors.json`（7 个 DSH `0.3.0-rc.4` 连接器 bundle：`feishu`、`wecom`、`dingtalk`、`tencent-meeting`、`notion`、`tencent-docs`、`linear`，含本地化标题/描述/能力/备注、`kind: 'connector-bundle'`、`appRuntimePreset: false`、`requiresDshProfile: true`、安装命令与文档 URL）。连接器不在 `examples/dsh-plugins.json`/应用运行时预设中；它们在 DSH profile 层级安装：`dsh plugin --profile web add @deepseek-ai/dsh-<id>@0.3.0-rc.4`（DSH profile 级；不随 DSH 提供；宿主自有 OAuth/权限；没有 `dsh-app connectors install` 包装——只有列表与固定命令）。`dsh-app connectors list [term] [--json]` 按 id、package、本地化标题/描述、能力或备注过滤，返回 `{ ok: true, connectors: [...] }`；清单只读取普通文件 ≤256 KiB 且不跟随符号链接（`O_NOFOLLOW`），`DSH_CONNECTORS_MANIFEST` 覆盖路径，无效/超大/缺失/畸形清单或查询以 `INVALID_INPUT` 失败关闭。目录模块（`src/tooling/connectors-catalog.ts`）在 P2 是 CLI 内部实现（不是新的 `/tooling` 导出）；目录同时也是随包示例清单。

- **安装命令（已实现）：** `dsh-app connectors install <id|package> [--profile web] [--dry-run] [--trust]` 解析精确目录条目（id、package 或精确 `package@version`）并构建固定命令 `dsh plugin --profile <profile> add <package>@<version>`（`profile` 校验 `^[a-z][a-z0-9-]{0,31}$`，默认 `web`）。不带 `--trust` 或带 `--dry-run`（dry-run 优先）时不执行，返回 `{ ok: true, connector, command, executed: false }`；只有 `--trust` 且无 `--dry-run` 才以 spawn 参数数组启动 `dsh plugin --profile <profile> add <package>@<version>`（无 shell；子进程输出有界排空且不回显），返回 `{ ok: true, connector, command, executed: true }`。`ENOENT` → `NOT_CONFIGURED`（`DSH CLI not found`）；非零/spawn 错误 → `TOOL_FAILED`（`DSH connector install failed`）；非法 profile → `INVALID_INPUT`（`Invalid DSH profile`）；绝不运行任意包/命令。`connectors list [term] [--json]` 不变。
## 官方 DSH 预设

官方预设清单是 `examples/dsh-plugins.json`（所有条目为 `@deepseek-ai/*`，固定 `0.3.0-rc.4`；**4 个经清单验证的预设**——`todo`、`time-context`、`tool-jobs`、`timeline`）；目录条目可用 `dsh-app plugins search <id|tool>` / `dsh-app plugins install <id>` 检索，并用 `dsh-app plugins verify examples/dsh-plugins.json` 或 `dsh-plugin test` 校验。`dsh-app plugins verify examples/dsh-plugins.json` 对 4 个清单预设全部通过。`tool-present` 为仅文档预设，因为其探针呈现主机路径（`/usr/bin/env`），依赖平台。启用前请先校验条目，并通过 `dsh-app capabilities enable <tool...>` 为租户/应用启用工具。

经清单验证的预设（带探针/上下文标记；用 `dsh-app plugins install <id>` 或 `@deepseek-ai/<pkg>@0.3.0-rc.4 --trust` 安装）：

| 预设 id | 包 | 工具 | 探针/标记 |
| --- | --- | --- | --- |
| `todo` | `@deepseek-ai/dsh-tool-todo` | `todo_write` | 探针 `todo_write`（1 项待办），`allowParallelInProgress: false` |
| `time-context` | `@deepseek-ai/dsh-time-context` | （仅上下文） | `contextIncludes: "Time sampled while preparing turn"`；`timeZone: UTC` |
| `tool-jobs` | `@deepseek-ai/dsh-tool-jobs` | `job_output`、`job_list`、`job_kill` | 探针 `job_list` → `(no background jobs)` |
| `timeline` | `@deepseek-ai/dsh-timeline` | `timeline_tree`、`timeline_tasks`、`timeline_pull`、`timeline_read`、`timeline_reply` | 探针 `timeline_pull`；`config.allowTodo: true` 以便与 `todo` 组合 |

仅文档提供的官方预设（安装指令；不是 `examples/dsh-plugins.json` 的清单条目——用 `dsh-app plugins install @deepseek-ai/<pkg>@0.3.0-rc.4 --trust` 安装固定版本包（先 `--dry-run` 审查），然后按上文启用其工具）：

| 预设 | 包 | 能力 |
| --- | --- | --- |
| tool-web | `@deepseek-ai/dsh-tool-web` | 官方面向模型的 `web_search`/`web_fetch`（DSH 运行时可用时首选的 web 能力） |
| web-fetch-http | `@deepseek-ai/dsh-web-fetch-http` | 官方 HTTP 抓取能力 |
| tool-ask-user | `@deepseek-ai/dsh-tool-ask-user` | 结构化用户提问 |
| plan-mode | `@deepseek-ai/dsh-plan-mode` | 带用户审阅退出的单 Agent 计划模式 |
| tool-goal | `@deepseek-ai/dsh-tool-goal` | 同一会话目标 |
| tool-schedule | `@deepseek-ai/dsh-tool-schedule` | 宿主级持久提醒 |
| tool-skill | `@deepseek-ai/dsh-tool-skill` | 官方 skill 工具 |
| session-search | `@deepseek-ai/dsh-experimental-session-search` | 历史会话检索 |
| auto-review | `@deepseek-ai/dsh-experimental-auto-review` | LLM 逐工具授权审查 |
| token-meter | `@deepseek-ai/dsh-token-meter` | Token 计量/用量 |
| tool-present | `@deepseek-ai/dsh-tool-present` | 官方 `present` 工具；探针呈现主机路径（`/usr/bin/env`），依赖平台——用 `dsh-app plugins install @deepseek-ai/dsh-tool-present@0.3.0-rc.4` 安装，并在你的平台上先校验再使用 |

- **DSH 运行时可用时，官方 web 预设是首选**；原生 `web` 能力包是宿主模式/企业可控的后备方案。`tool-web`、`web-fetch-http` 及其他仅文档包在通过 plugin-kit/DSH 矩阵验证前有意不放入清单预设；请通过安装指令与文档跟踪。
- **应用运行时预设排除：** `dsh-tool-fs`/`dsh-tool-fs-search`、`dsh-tool-bash`、`dsh-tool-pwsh`/`dsh-pwsh-sandbox`、`dsh-tool-terminal`、`cordis*`、`worktree*` 与 `office-frame*` 包。SDK 的 DSH 子进程有意禁用 OS 工具；宿主自有工具与显式 DSH web/桌面配置仍是受支持路径。不要把这些家族加入应用运行时预设。
- `timeline` 默认隐藏 `todo_write`；其 `config.allowTodo: true` 使它可与 `todo` 预设组合。请从 4 个清单预设（`todo`、`time-context`、`tool-jobs`、`timeline`）开始，并审查后再添加仅文档预设；`tool-present` 为仅文档预设，因为其探针呈现主机路径、依赖平台（请在你的平台上校验）。
- **晋升调查（已完成）：** 在 DSH 0.3.0-rc.4/sdk-minimal 下测试所有仅文档候选后，没有候选合格可晋升为清单预设（仅服务条目无法表示；交互/网络/状态依赖；复杂 bundle patch；`tool-present` 没有平台无关探针）。清单保持 4 个清单验证 + 11 个仅文档预设；见[决策与剩余工作](#决策与剩余工作)。
- **官方连接器**（飞书、企业微信、钉钉、腾讯会议、Notion、腾讯文档、Linear）是 DSH 运行时 bundle；在 P1/P2 中保持文档/安装辅助（`dsh-app connectors install` SDK 包装是 P2 决策）——使用 `dsh-app plugins install <package>@<version> --trust` / 官方 DSH bundle 文档，并让凭据保留在宿主。原生 `notify` 能力包是宿主模式出站适配器，不是连接器桥接。
- Skill 使用现有 skill 加载器/`dsh-app add skill`/`.dsh/skills`；不要把第三方 skill 打包为预设。

## P3 经审查的 MCP 预设

`examples/mcp-presets.json` 是 **20** 个预置的仅文档经审查列表（全部 `appRuntimePreset: false`，无 `tools`/`probe`/`contextIncludes`；**3 个 `pin: 'verified'`**、17 个 `pin: 'unverified'`；见[元数据快照](#元数据快照2026-12-23-检查仍未验证)与[安装验证](#安装验证隔离环境2026-12-24)）：vision（4：`modlens`、`dsh-vision-router`、`dsh-vision-toolkit`、`archify-dsh`）、browser（1：`browser-skill-dsh-plugin`）、computer-use（3：`dsh-windows-mcp`、`dsh-computer-use-win`、`dsh-cua-mcp`）、artifacts（4：`next-ai-drawio`、`dsh-genui`、`dsh-openpencil`、`guizang-design`）、providers（4：`workbuddy`、`openrouter`、`openai-compatible`、`image-gen`）与 tui-mobile（4：`dsh-tui`、`dsh-pocket`、`dsh-mobile`、`dsh-zen-remote`）。每条含安装/使用/信任说明：安装前审查源码、版本/提交、`engines.dsh`/DSH 0.3 兼容性与请求权限；不自动安装或接入，也不是应用运行时预设。`dsh-tui` 研究仅限 0.2；WorkBuddy 通过 `dsh-connect-workbuddy` 使用；OpenRouter/OpenAI-compatible 是 SDK 模型网关配置，不是 MCP 工具。面向模型的记忆工具仍未构建（仅在证明官方 DSH 缺口时考虑）。

### 元数据快照（2026-12-23 检查；仍未验证）

`examples/mcp-presets.json` 条目现在带有 `version`（最新已发布版本或 `null`）、`published`（`true`/`false`/`null`）、`enginesDsh`（声明的范围或 `null`）、`dsh03`（`declared-compatible` | `declared-incompatible` | `unknown` | `null`）与 `checkedAt: '2026-12-23'`，并更新了备注；它们仍是 `pin: 'unverified'`、`appRuntimePreset: false`，无 tools/probe。快照：**17 个已发布**，1 个未找到（`dsh-openpencil`，404 → `published: false`、`version: null`），2 个无包 provider（`openrouter`、`openai-compatible`，均为 `null`）；`dsh03`：**6 个声明兼容**（`dsh-vision-router`、`dsh-computer-use-win`、`dsh-genui`、`guizang-design`、`workbuddy`、`dsh-zen-remote`）、0 个声明不兼容、**12 个未知**、2 个 `null`。**该元数据不是 plugin-kit 或 DSH 运行时验证**——`declared-compatible` 仅来自 `engines.dsh` 的 semver `includePrerelease`。注意：`guizang-design`/`dsh-vision-router` 的范围只在 `includePrerelease` 下允许 `0.3.0-rc.4`（上界可能只针对 0.2.x）；`dsh-tui` 研究备注仅限 0.2；`@deepseek-ai/dsh-cua-mcp` 最新是 `0.2.3-alpha.1` 预发布。安装指引：审查包/源码并固定精确版本；DSH 插件管理器/`dsh plugin --profile <profile> add`、MCP 用 `dsh-app add mcp`、provider 用 SDK 模型网关/DSH 设置、client/TUI 用 DSH profile；SDK 不安装也不验证任何预设。
### 安装验证（隔离环境，2026-12-24）

每条带 `installVerification: { status, method, checkedAt: '2026-12-24', detail }`。**`pin: 'verified'` 仅限 3 个隔离安装+探针成功**——`modlens`（`modlens_read_image`）、`dsh-genui`（`render_ui`/`validate_dsh_ui`）、`next-ai-drawio`（经 `tools/list` 的 draw.io MCP 工具；注意未固定版本的 npx MCP 服务器）；**17 个仍未验证**（`pin: 'unverified'`）；全部 20 个保持 `appRuntimePreset: false`、仅文档、不自动安装或接入应用运行时。快照：**verified 3、failed 7、skipped 3、dry-run 4、not-found 1、not-applicable 2**。失败：`dsh-vision-router`、`dsh-vision-toolkit`、`archify-dsh`、`browser-skill-dsh-plugin`、`workbuddy`、`image-gen`（Web-UI/skill/provider bundle → `PLUGIN_CAPABILITY_MISSING`）、`guizang-design`（`INSTALL_FAILED`）。跳过（computer-use/OS 未执行）：`dsh-windows-mcp`、`dsh-computer-use-win`、`dsh-cua-mcp`。Dry-run（client/TUI 仅检查 + selector dry-run）：`dsh-tui`、`dsh-pocket`、`dsh-mobile`、`dsh-zen-remote`。未找到：`dsh-openpencil`（npm 404）。不适用：`openrouter`、`openai-compatible`（provider 配置）。方法：npm pack 检查（全部 18 个已发布）；`plugins install --dry-run`（全部 17 个已发布）；隔离临时 `--trust` + DSH 0.3.0-rc.4 探针（尝试 10 个；仅 `tools/list`，无工具调用）。`pin: 'verified'` 仅限该隔离检查——不是 plugin-kit matrix、全局 DSH 兼容性或应用运行时接入；`trust` 文案仍为未验证/需审查。注意：`next-ai-drawio` 未固定版本的 npx MCP 服务器、`dsh-vision-toolkit` 声明 `compatibility.dsh` 含 `0.3.0-rc.4` 但无 `engines.dsh`、`dsh-tui` 研究仅限 0.2。安装指引不变。

## 决策与剩余工作

**已决定：**
- **保留 26 个 `DshError` 错误码；不新增第 27 个 `CAPABILITY_UNAVAILABLE`。** 能力状态映射到现有错误码/健康状态：被阻止/禁用/未加入白名单/未知/重复工具 → `DENIED`（403）；输入 → `INVALID_INPUT`（400）；输出 → `INVALID_OUTPUT`（502）；provider/工具失败 → `TOOL_FAILED`（502）；取消/超时/中止 → `ABORTED`（504）；按租户 worker 容量/配额/背压 → `TENANT_BUSY`（429）；worker 崩溃/DSH 运行时 → `RUNTIME_FAILED`（500）；审批/provider/能力未配置 → `NOT_CONFIGURED`（503）；不可用/禁用的能力从暴露工具中省略，并在 provider 健康状态中报告（`state: 'unavailable'|'degraded'`、`code: 'DSH_UNAVAILABLE'|'blocked-tools'`；`DSH_UNAVAILABLE` 是健康详情码，不是 `DshError` 错误码）。理由：没有消费者需求；新增第 27 个码会波及 TS/错误/文档/测试/Go/Python 映射/OpenAPI/Studio 枚举；仅当真实调用方需要时再考虑。
- **记忆能力包已实现（P3，可选启用）。** 官方 DSH 0.3.0-rc.4 缺口证明：官方 DSH 有会话持久化/检索、Skill、元数据与 token 计量，但没有面向模型的精选 `remember`/`recall`/`forget`。原生 `memory` 能力包以可选启用方式实现（运行时 `memory?`；默认禁用），带租户+用户 ACL、内在审批写操作、内存/文件存储、不静默采集且审计/错误不含记忆文本；尚无 Postgres 记忆存储（宿主可实现 `CapabilityMemoryStore`）；提示注入/不可信数据与 PII/保留风险已记录；会话记忆保持独立。见[原生记忆能力包](#原生记忆能力包p3可选启用)。
- **插件安装注册表/回滚已实现（P3，本地）。** `.dsh-plugins/registry.v1.json` 在 `.dsh-app-install.lock` 下以 CAS 记录已安装固定版本/历史；替换不同固定版本时把之前存储+行快照到 `.dsh-plugins/.rollback/<id>/<sha256(identity)>/`；`dsh-app plugins rollback <id> [--dry-run] [--trust]` 预览或原子恢复之前版本（消费单层 `previous`、无网络）；`plugins registry`/`plugins history` 查看；`/tooling` 导出 `rollbackPlugin`/`pluginRegistry`/`pluginHistory`。事实来源仍是 `plugins.json` + `.dsh-plugins/`；限制：仅按项目本地、无远程注册表/自动升级、无 tarball 完整性、不可来回切换、不 GC、注册表损坏阻止安装/回滚直到修复。见[安装注册表与回滚](#安装注册表与回滚本地p3-已实现)。
- **可选兄弟包拆分已评估并推迟。** 能力层保留为核心 `./capabilities` 子路径。证据：该层 17 个文件，只导入核心 contracts（经 `/contracts` 公开）加上内部 runtime/connector 辅助（`compileJsonObjectParameters`/`validateJsonObjectArguments`、`createPluginWorker`/plugin-worker-core、`resolveDshVersions`、`connectors/web`/`notify` 未经 `/connectors` 公开）；拆分需要公开/桥接导出、移除或重新导出核心 `./capabilities`、Studio/CLI/测试/check-release/发布 5 个归档/文档改动，以及第 5 个包，而 Studio/plugin-kit/client 的 npm 发布仍在等待。仅当该层超出子路径规模（>~2–3k 行代码/测试）或需要独立发布节奏时再考虑。
- **官方预设晋升已调查——没有候选合格。** 清单保持 4 个清单验证预设（`todo`、`time-context`、`tool-jobs`、`timeline`）+ 11 个仅文档预设。在 DSH 0.3.0-rc.4/sdk-minimal 下测试：`tool-web`（sdk-minimal 无 web 服务/provider；探针会访问网络）；`web-fetch-http`（仅服务 provider，无模型工具/上下文标记）；`tool-ask-user`（缺少交互式用户提问通道）；`plan-mode`（exit_plan_mode 仅在 plan 模式下生效）；`tool-goal`/`tool-schedule`/`tool-skill`（+ goal/schedule/skill 服务 bundle 是 Cordis 服务，无模型工具/上下文标记；清单无法表示仅服务条目；只有工具缺少服务）；`session-search`（复杂的多插入 bundle patch 被原生 DSH 客户端解析器拒绝）；`auto-review`（无模型工具/上下文标记）；`token-meter`（已内置于 sdk-minimal；无工具）；`tool-present`（没有平台无关的确定性探针：需要已存在的普通文件；相对路径解析到随机临时根；`/usr/bin/env` 依赖主机，在 Ubuntu CI 失败；`/etc/hosts` 因 OS 而异）。

**剩余：**
1. P3 预设更深入的安装/审查（桌面/OS/客户端预设：3 个隔离验证、7 个失败、3 个跳过、4 个 dry-run、1 个未找到、2 个不适用；全部仅文档、不自动安装或接入应用运行时）。
2. 可选兄弟包拆分——已评估并推迟（见上）；仅当该层超出核心子路径规模时再考虑。
3. 现有边界：写审批为全局宿主分类；直接写入可提供 `approval.idempotencyKey`（无下游事务）；挂起写入无跨运行业务键去重；默认 `reconcile: null`；Studio 策略编辑器仅本地文件/原始 JSON，能力审计仅覆盖两个 Studio 动作；`connectors install` 需要本地 DSH CLI；无 DSH UI/shell/fs/桌面/视觉能力。
## 限制

- **工具别名依赖 provider/清单顺序。** 冲突的 DSH 插件工具获得确定性别名（`<prefix>_<original>`、`_2` 后缀；原生 web 工具保留名称；记录 `originalName`/`origin`）；别名对相同 provider/清单顺序稳定，但更改插件/清单顺序可能改变别名，请保持顺序稳定并复核白名单。非法名称与不支持的 schema 仍失败关闭。
- **插件工具的写操作审批属于 P2。** P1 接入的插件工具是白名单内的只读/已批准工具（`readOnly: false`）；原生 web 只读；notify 没有模型工具。插件写操作的能力级审批/对账未实现。
- **还没有 Postgres 注册表、租户配额或 HA。** P1 使用本地 `dsh.capabilities.json` + `plugins.json`/`.dsh-plugins`；唯一的按租户池限制是 `maxTenants` 16（`TENANT_BUSY`）。Postgres 注册表、按租户策略/配额/审计管理与 HA 多节点属于 P2。
- **不接入 DSH UI/Skill/上下文/会话/服务类插件。** 只有工具型 DSH 插件作为模型工具接入；其他插件类型只作为目录/预设/文档；Skill 走现有 skill 加载器。
- **温热 worker 串行化。** 每个 harness 上的调用按 FIFO 串行化；并行/租户扩展使用按租户的 worker 池。慢调用会串行化同一租户的 harness。崩溃/中止的 harness 会被拆除；下一次调用启动新的 harness（中止/超时的清理在后台继续）。
- **插件 worker 中没有用户提问/审批提示。** sdk-minimal 是非交互式的；用户提问/审批流程留在 SDK/Studio 宿主流程。需要交互式宿主流程的官方预设（例如 `dsh-tool-ask-user`）在 P1 中是仅文档的安装指令。
- **DSH 0.3 压缩特性。** 较大的工具输出会在回执前触发一次 `CONTEXT CHECKPOINT COMPACTION` 辅助模型请求；worker 以中性方式回答，并只接受 `call_0` `tool_result`。调用的模型调用上限为 8。
- **不新增第 27 个错误码。** P1 复用现有 `DshError` 错误码；已决定保留 26 个 `DshError` 错误码，不新增第 27 个 `CAPABILITY_UNAVAILABLE`（见决策与剩余工作）。DSH 缺失报告为 provider 健康状态 `unavailable`，错误码 `DSH_UNAVAILABLE`。
- **Studio 通知历史、策略编辑器与审计是尽力而为/有边界的。** 历史按租户存储在控制台 CheckpointStore（`studio.capabilities.notifications.v1.<sha256([tenant])>`，最新在前，硬上限 20；无 TTL、分页或导出；确定性通知 id 可重复并按多重集保留）；内存回退按 handler 实例存在、重启丢失；store 写入失败时条目可能永远不被持久化；损坏的存储历史在 append 时失败关闭（绝不覆盖），读取时回退到内存；`capabilityNotify` 审计事件使用控制台 CAS/写入路径（最多 4 次重试），可在 `GET /api/state` 与 Studio Operations Audit 查看，但审计写入失败会被吞掉、绝不使通知响应失败；被拒绝/无操作请求不写历史也不写审计；审计只保存固定结果字段/错误码/计数、通道标签与应用范围（不含 URL、密钥、主题、事件文本、参数或 PII）。只使用环境变量配置的 webhook/飞书通道；回环/私有目标被阻止，除非设置 `allowPrivateNotify`（仅测试/自托管）；`POST .../test` 要求控制台 `Origin` 头；没有持久化 outbox/投递队列或重试。Studio 策略编辑器只写入本地文件策略（核心文件策略存储的单节点/单进程 CAS；不接线 Postgres 策略存储——多节点网关部署仍以编程方式使用；文件 CAS 无法跨主机协调）；Studio 没有策略审批运行时（`policy.approval` 只被校验/存储/计数；宿主审批接线仍为编程方式）；能力审计只覆盖 `capabilityNotify`/`capabilityPolicy` 两个 Studio 动作（没有运行时 invoke 事件，除非宿主 sink 另行处理；审计列表只含最近事件——控制台事件上限 1000、API 每次最多 100；无分页/导出）；策略编辑器是原始 JSON（无按工具/租户结构化编辑器）；损坏的现有策略文件失败关闭（无法通过 API 覆盖；需带外修复/删除）；审计失败是尽力而为（策略保存成功、审计事件可能缺失）；`expectedRevision` 必须精确匹配当前 revision（无合并/强制）；租户管理员共享同一全局策略文件，而审计事件按操作者租户隔离。
- **MCP/HTTP 连接器仍是现有适配器。** `mcpTool`、MCP 扩展、`openApiGetTool` 与业务连接器在 P1 中不是能力 provider 来源；官方 DSH 连接器 bundle 是文档/安装辅助（P2 包装决策）。
- **P3 项是可选的。** 经审查的 MCP 预设（视觉/浏览器/计算机使用/产物/provider/TUI/移动端）与可选的面向模型记忆工具只在 P3，后者仅在证明存在官方 DSH 缺口时才构建。

## 相关

- [企业能力层设计](enterprise-capability-design.md) · [能力包研究与计划](capability-packs-plan.md)
- [plugin-kit 指南](plugin-kit.zh-CN.md) · [插件兼容性报告](plugin-compatibility.zh-CN.md) · [内置插件](plugin-catalog.md) · [开发插件](plugin-development.md#中文说明) · [DSH 原生运行时](dsh.md#中文说明) · [MCP](mcp.md#中文说明) · [Agent Skills](skills.md#中文说明)
- [扩展](app-extensions.md) · [Agent 指南](agent-guide.zh-CN.md) · [错误处理](errors.zh-CN.md) · [Studio 包](studio-package.zh-CN.md) · [Studio 中文指南](studio.zh-CN.md) · [架构](architecture.md#中文架构概览) · [迁移 0.12 → 1.0](migration-0.12-to-1.0.md)
