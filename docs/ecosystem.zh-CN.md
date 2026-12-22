# 复用 DSH 生态方案

如果团队已有 DeepSeek Harness 项目，可以先挑一份技能、一种工具或一个工作台功能接入。以下示例使用官网的[企业工作空间](quickstart.zh-CN.md)。已生成的旧项目不会自动更新模板文件，请在新目录解压，对照修改。

## 按场景选方案

| 你要解决的问题 | 可借鉴的方案 | 本项目能直接用什么 |
| --- | --- | --- |
| 团队复用审核规则 | [DSH 项目级技能目录](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/skills.md) | `loadSkillSet` 按名单加载标准目录中的指令文件 |
| 规划复杂任务 | [Planning with Files](https://github.com/OthmanAdi/planning-with-files) 区分计划、依据和进度 | `review-plan` 技能和可选的官方 `todo_write`。模板没有写项目文件、恢复上次进度或执行钩子 |
| 查看工具与消耗 | [Better Sidebar](https://github.com/omdsh-dev/DSH-better-sidebar) 和 [Usage Stats](https://github.com/lanlandeli/dsh-usage-stats) | 工作上下文里查看已启用技能、本次连接的请求分布、用量和回执。面板由 SDK 实现 |
| 找更多现成扩展 | [DSH Works](https://github.com/dshworks/awesome-dsh-plugins) 的 format-1 市场 | 按关键词查询 npm 候选，查看仓库星标和版本约束。安装与执行单独授权 |
| 多轮对话保留业务信息 | [dsh-mnemon](https://github.com/omdsh-dev/dsh-mnemon) 的分层记忆思路 | 用现有 [gateway.chat](gateway-api.zh-CN.md#gatewaychat) 和 [retain](memory.md) 只保留授权字段。模板默认不保存对话 |
| 已有第三方 MCP 服务 | [MCP 工具接入](mcp.md) | 由宿主绑定工具、参数与授权，再交给 Agent |

本页注明了直接使用的包和借鉴的设计。第三方 GUI、内存服务和工作流插件没有随模板安装。下面所有命令都在完成依赖安装的项目目录中执行。

## 把团队技能装进项目

项目中已附带三份可编辑的指令。先阅读并调整正文。修改文件后重启应用。

| 文件 | 适用任务 | 试用问题 |
| --- | --- | --- |
| `.dsh/skills/policy-review/SKILL.md` | 区分金额、期限与例外条件 | 在知识问答中询问“采购金额刚好 5000 元，需要哪些材料？” |
| `.dsh/skills/case-handoff/SKILL.md` | 区分工单事实、用户陈述和待确认项 | 在智能体中输入“客户说已退款，尚无支付回执。请写交接草稿。” |
| `.dsh/skills/review-plan/SKILL.md` | 拆解多步骤任务 | 在智能体中输入“列出采购审核计划，标出还需要谁提供哪些依据。” |

**本地查看**。将以下内容保存为 `show-skills.mjs`，运行 `node show-skills.mjs`，输出应为所选的两个名称，无需模型密钥。

```js
import { loadSkillSet } from '@yuhangwu97/dsh-app-sdk/runtime'

const skills = await loadSkillSet(new URL('./.dsh/skills/', import.meta.url), [
  'policy-review', 'review-plan',
])
console.log(skills.map(skill => skill.name))
```

**工作台启用**。在 `business.mjs` 修改 `loadSkillSet` 的名单。获准使用在线模型后，按[模型配置](workspace.zh-CN.md)设置服务端密钥，并启用 `DSH_LIVE_MODEL=1` 和 `DSH_ENABLE_SKILLS=1`。重新连接后在 **工作上下文 → 工具** 查看技能名。选中的指令会随每次智能体或知识问答调用发给模型，请勿放入内部凭据。

已有 `.agents/skills/` 时，将示例根目录替换为该目录。只支持 `<名称>/SKILL.md` 的[指令子集](skills.md)。SDK 不自动扫描用户主目录，不读取脚本和附带资料，`allowed-tools` 不会授予权限。名称、路径和返回类型见 [loadSkillSet](agent-api.zh-CN.md#loadskillset)。

## 给智能体加任务清单

模板使用官方的 [DSH Todo](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.2-rc.5/packages/todo/tool-todo)。审查源码和依赖后，在独立安装环境固定版本。

```sh
npm install --save-exact --ignore-scripts @deepseek-ai/dsh-tool-todo@0.2.2-rc.5
```

在已配置在线模型的服务端启用 `DSH_TRUST_TODO=1`，重启并打开 **工作上下文 → 工具 → 任务规划**。要求智能体“用任务清单规划采购审核，每次推进一步”。模型自行决定是否调用。检查回答下方的实际工具名或 `/v1/run` 的 `executedTools`。清单属于本次 DSH 运行。要跨请求接续任务，请接入[审批检查点](checkpoint.zh-CN.md)或[持久化任务](durable.md)。

## 从社区按热度筛选

```sh
npx --no-install dsh-app plugins search --dshworks memory --limit 5
npx --no-install dsh-app plugins search --dshworks planning --limit 5 --json
```

`--dshworks` 只访问 [DSH Works 市场索引](https://dsh.works/awesome-dsh-plugins/market/index.json)，关键词在本地匹配。精确包名优先，其余按索引提供的仓库星标降序排列。多个包可能共用同一仓库。星标只反映仓库关注度，不能证明安装量、代码安全或本项目的兼容性。

```js
import { dshWorksIndex, searchPluginDirectory } from '@yuhangwu97/dsh-app-sdk/tooling'

const page = await searchPluginDirectory('planning', { index: dshWorksIndex, limit: 5 })
for (const row of page.matches) console.log(row.package, row.stars, row.selector)
```

1. 先审查作者、许可、插件入口、文件和网络访问。界面扩展可能依赖完整 DSH Web 宿主。仅有 `selector` 不代表能作为 Agent 工具运行。
2. 只对有 `selector` 的条目使用命令输出中的 `--dry-run` 预览，并保留同一 `--index`。显示 `[browse only]` 时查看 `unavailableReason`。
3. 按[兼容性指南](plugin-compatibility.zh-CN.md)在受限环境里确认工具名、参数和实际回执，再把确切版本和完整工具集合加入[允许名单](plugin-api.zh-CN.md#loadapprovedplugins)。

2026-12-17 的现场读取返回 16,251 个包，`memory` 命中 3,744 项。此数字会变化。该来源默认超时 60 秒，解压后最多 64 MiB。其他来源仍为 20 秒、32 MiB。内网可用 `--index` 指向已审查并裁剪的本地索引，不与 `--dshworks` 同时使用。

## 工作台用量怎么看

在 **工作上下文 → 用量** 核对当前页面最近 30 个对话中的成功请求。先在知识检索中查“报销”，成功后检索计数加一，不调用模型。知识问答没有返回 Token 明细，智能体也可能缺少用量。面板会注明缺失，业务工具回执另计。刷新页面或断开连接会清空这些记录。生产核算请使用[服务端用量追踪](model-usage.md)和[账单核对](production-billing.md)。
