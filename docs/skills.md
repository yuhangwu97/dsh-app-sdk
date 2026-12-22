# Use local Agent Skills

[中文说明](#中文说明) · [Agent Skills specification](https://agentskills.io/specification) · [DSH plugins](plugin-catalog.md)

A Skill supplies reusable instructions. For a returns agent, the Skill can specify which dates to check and how to explain the decision. An authorized order API supplies delivery data. The host can also register a reviewed DSH calculator plugin. Loading the Skill alone grants access to neither resource.

## Try a local skill

After building the SDK in the repository, save this file as `skills/return-policy/SKILL.md`.

```markdown
---
name: return-policy
description: Check the return window when a customer asks about a delivered order.
metadata:
  owner: support
  version: "1"
---

Use the confirmed delivery date and the applicable policy.
If either is missing, ask for it. Never invent an order status.
```

Save the following as `demo-skill.mjs` in the repository root and run `node demo-skill.mjs`. A local scripted model checks the request from the DSH process. This example needs no model key.

```js
import { createAgent, loadSkill } from '@yuhangwu97/dsh-app-sdk'
import { listSkills } from '@yuhangwu97/dsh-app-sdk/runtime'

const catalog = await listSkills(['./skills/return-policy'])
const selected = catalog.find(item => item.name === 'return-policy')
if (!selected) throw Error('Missing returns skill')
const skill = await loadSkill(selected.path)
const agent = createAgent({
  skills: [skill],
  model: {
    script(request) {
      const messages = JSON.stringify(request.messages)
      if (!messages.includes('Never invent an order status.')) throw Error('Missing instructions')
      return 'Please confirm the delivery date and the applicable policy.'
    }
  }
})
const reply = await agent.run('Can I return my order?', { tenant: 'shop', user: 'lin' })
console.log(reply.text)
```

For a known skill, skip discovery with `await loadSkill('./skills/return-policy/SKILL.md')`. To use a real provider, configure the [model on the host](live-evaluation.md). Review the instructions before sending them to the provider.

## Record a skill in dsh.extensions.json

Record a reviewed Skill in a shared config with `dsh-app add skill ./skills/return-policy [--config file]` (new in `0.12.0`), then load it through `createAgent({ extensions: './dsh.extensions.json', model })` or `createApp({ extensions: ... })`; the agent loads skills, plugins and MCP tools lazily before `ready()` or `run()`. Relative paths resolve from the config file directory. See [Load DSH extensions](app-extensions.en.md#dshextensionsjson) and [Migrating from 0.12 to 1.0](migration-0.12-to-1.0.md).

## Discovery and activation

1. The host passes up to 100 reviewed local directories or explicit `SKILL.md` files to `listSkills`. Each result contains only `name`, `description` and the absolute `path`. The loader reads up to the first 8 KiB per file and parses only the header. The prefix may include body bytes. It never scans subdirectories.
2. Pick a skill using application policy. `loadSkill` reopens and validates the file. The result is immutable. The host controls updates to these files. If review must cover an exact revision, deploy a read-only, versioned directory.
3. Configure up to eight distinct loaded skills in `AgentOptions.skills`. Both listing and activation reject duplicate names. Pass the actual objects returned by this SDK instance. A catalog entry, plain object or serialized copy cannot activate a skill. Use `isSkill(value)` to check this at runtime.
4. Every run receives the selected names, descriptions and Markdown bodies as a prefix to the task in the user message, in configured order. This consumes model context. With no skills the task is unchanged. Create a new agent to apply changes. Tenant and team configurations snapshot their own selections. Configure each specialist separately.

## Compatibility and boundaries

The host supports the instruction portion of the [Agent Skills format](https://agentskills.io/specification). The [reference validator](https://github.com/agentskills/agentskills/blob/main/skills-ref/src/skills_ref/validator.py) informs Unicode name handling. Selection is explicit. There is no automatic discovery, model-driven activation or slash command.

| Field | Handling |
| --- | --- |
| `name` | Required. Matches the containing directory after NFKC normalization. 1–64 lowercase Unicode letters, numbers and single internal hyphens. |
| `description` | Required. 1–1,024 characters, with a non-whitespace description of when to use the skill. |
| `license`, `compatibility` | Optional non-empty strings. Compatibility is limited to 500 characters. |
| `metadata` | Optional mapping of string keys to string values. Quote numeric and boolean values. |
| `allowed-tools` | Optional string. Preserved on the loaded object for host review. It cannot register or authorize tools. |

The SDK requires a non-empty Markdown body, valid UTF-8, a file up to 32 KiB and a YAML header up to 8 KiB including delimiters. Unknown fields, duplicate keys, aliases, anchors, tags, merge keys and unsafe object keys are rejected. Optional fields and the local path are omitted from the generated prompt. Invalid files and configurations raise `AppError` with code `INVALID_INPUT` without echoing paths or source lines.

Use trusted, host-owned paths. Relative paths resolve from the working directory. Local file URLs are also accepted. Parent traversal in string paths, symlinks and hard-linked files are rejected. Do not derive paths from HTTP input or model output. The SDK reads only `SKILL.md`. It does not follow links, load referenced material, execute scripts, install plugins or enforce environmental requirements. Existing tool approvals, required receipts and tenant checks still apply. Review instructions as carefully as other prompts because they can influence the model's use of already authorized tools.

Run `npm run build && node --test test/skills.test.mjs` to verify discovery, permissions and the DSH request locally.

## 中文说明

Skill 适合复用业务步骤。例如，退货客服可按同一套说明核对签收日期和政策。订单状态由宿主授权的业务 API 提供，计算剩余天数可以复用[经审核的 DSH 插件](plugin-catalog.md#项目接入)。加载 Skill 本身不会开通这些能力。

**本地试用**　构建 SDK 后，在仓库根目录按文首示例创建 `skills/return-policy/SKILL.md` 和 `demo-skill.mjs`，运行 `node demo-skill.mjs`。示例由真实 DSH 进程发起请求，本地脚本模型检查指令是否传入，无需模型密钥。

**按需加载**

1. 宿主调用 `listSkills([...])`，显式给出最多 100 个已审核的本地目录或 `SKILL.md` 文件。每个文件最多读取开头 8 KiB，其中可能包含部分正文，但只解析文件头。结果按传入顺序返回名称、说明和本机绝对路径。SDK 不递归扫描目录。
2. 按业务规则选定后，调用 `loadSkill(selected.path)` 重新读取并校验文件。已知路径可直接调用 `loadSkill('./skills/return-policy')`。需要固定审核版本时，使用只读、按版本管理的目录。
3. 在 `createAgent({ skills: [skill], model })` 中显式配置最多 8 个技能。发现列表和启用列表均拒绝重名。仅接受当前 SDK 实例加载的只读对象。可用 `isSkill(value)` 判断，目录条目和序列化副本不能直接启用。
4. 每次运行时，名称、说明和 Markdown 正文按配置顺序放在原始任务之前，随同一条用户消息发送给模型，占用上下文。未配置技能时，原输入保持不变。租户和团队成员各自保存创建时的配置，每个专家需单独指定技能。修改文件后重新加载并创建 Agent 才会生效。

**兼容范围**　按 [Agent Skills 规范](https://agentskills.io/specification)支持指令文件。文件须为 UTF-8，最大 32 KiB，YAML 文件头含分隔行最多 8 KiB，正文不能为空。必填的 `name` 经 NFKC 规范化后须与父目录名一致，长度 1 至 64 个字符，可用小写字母、数字和单个内嵌连字符。`description` 须为非空文本，最多 1,024 个字符。可选的 `license`、`compatibility` 和 `allowed-tools` 使用非空字符串，兼容性说明最多 500 个字符。`metadata` 的键和值均为字符串，数字和布尔值请加引号。拒绝未知字段、重复键、别名、锚点、标签、合并键和不安全的对象键。无效输入返回 `INVALID_INPUT`，不回显本机路径或源文件内容。

**权限与数据**　相对路径从工作目录解析，也支持本机文件 URL。拒绝字符串路径中的上级目录跳转、符号链接和硬链接文件。只使用宿主管理的可信文件，禁止用请求参数或模型输出拼接路径。SDK 不自动选择技能，不读取附加材料，不运行脚本或安装插件。路径和可选字段不会写入生成的提示词。`allowed-tools` 只供宿主审阅，原有授权、工具回执和租户校验仍然生效。指令可能影响模型对已授权工具的选择，启用前需审查内容并确认允许发送给所选模型。
