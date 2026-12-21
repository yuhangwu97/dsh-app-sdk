# 私有市场与模板分发

将一份已保存的编排制成模板，在本企业安装为多个独立应用，或交给另一家企业审核。模板只复制创建当时的流程，原草稿后续修改不会同步。只有企业管理员可访问私有市场。

## 同企业复用草稿

1. 按[画布指南](studio.zh-CN.md)启动工作台，用示例租户 A 管理员安装「工单分流」，保留应用 ID `triage`，在画布保存草稿。
2. 进入「私有市场」`/#exchange`，点击「从草稿创建」。选择已保存的应用，填写模板 ID `triage-v1` 和名称。检查全部节点、角色任务、子流程与内嵌指令，确认不含敏感内容。
3. 在「企业模板」中展开「检查编排与摘要」。点击「安装草稿」，分配新应用 ID `triage-copy`。页面默认分配 0 预算。安装会占用企业应用名额，员工暂时不能运行。
4. 在 [Agent 编排](studio.zh-CN.md)打开新草稿，核对[插件版本与授权](extensions.zh-CN.md)、[检索来源](library.zh-CN.md)、[模型与费用](model-center.zh-CN.md)。试运行后按[发布指南](publishing.zh-CN.md)上线。再次复用时分配不同应用 ID。

![私有市场与定向分发](assets/studio-exchange.png)

## 在线定向分发

本机演示允许 `demo` 与 `north` 相互共享。发送方在模板卡片点击「分发」，选择 `north` 并确认。切换到示例租户 B 管理员，打开「私有市场 → 其他企业共享」，核对来源、指令和摘要，点击「收录模板」。为副本指定本企业模板 ID，再从「企业模板」安装草稿。

生产环境由宿主将两个控制台注册到同一个 [createMultiTenantConsoleHandler](studio.zh-CN.md#createmultitenantconsolehandler)。下例使用两家已开户企业各自的存储。仅 `east` 可向 `north` 分发，反向需另行配置。使用 [openEnterpriseHost](onboarding.zh-CN.md) 或 `createStudioHost` 时，在发送方租户条目设置同名字段。

```js
import { createEnterpriseConsole } from '@yuhangwu97/dsh-app-sdk/tooling'

const source = createEnterpriseConsole({
  tenant: 'east', store: eastStore, templateRecipients: ['north'],
})
const receiver = createEnterpriseConsole({ tenant: 'north', store: northStore })
```

`templateRecipients` 默认空，最多 32 个不同目标，不能包含自身。添加接收方后仍需管理员针对单份模板授权。撤回分发、移除源模板或从宿主允许列表移除目标，都会停止后续展示。已经取得的内容、已收录的副本及已安装的应用仍会保留。若需要永久停止分发，请在源模板执行撤回，避免恢复允许列表后重新展示。

## 离线导入与导出

- 私有市场中的「导出 JSON」生成 `<模板ID>.dsh.json`。接收方进入「导入 JSON」，在提交前核对文件内容和发送方另行提供的摘要，再选择「收录到私有市场」。
- 也可导入画布直接导出的 `{ id, template, steps }` 草稿。该文件没有原始校验摘要，收录时会按草稿 ID 命名并生成新摘要。仅接收可信来源的文件。
- 浏览器接受最多 60,000 字节的 JSON 文件，服务端处理后的模板包最多 48,000 字节，管理端 JSON 请求上限 64 KiB。模板包没有加密。通过企业批准的渠道传输，并按需限制文件权限。

## packStudioTemplate

传入 `{ name, steps }`，按画布契约校验后返回 `{ template: { format: 'dsh.studio/1', name, steps }, sha256 }`。模板包含指令、布局、连线和插件 ID。不会自动附带成员、授权、插件代码、密钥配置、知识库正文、读者清单、预算、运行记录或发布历史。直接写在指令里的数据会原样复制。

```js
import { packStudioTemplate, parseStudioTemplate } from '@yuhangwu97/dsh-app-sdk/tooling'

const packet = packStudioTemplate({
  name: 'Ticket triage',
  steps: [{ kind: 'agent', label: 'Triage', instruction: 'Summarize this ticket.' }],
})
const json = JSON.stringify(packet)
const checked = parseStudioTemplate(JSON.parse(json))
console.log(checked.template.name, checked.sha256)
```

## parseStudioTemplate

传入反序列化后的完整模板包，校验结构、步骤和摘要。失败抛出 `INVALID_INPUT`。摘要对应规范化后 `JSON.stringify(template)` 的字节，重新计算文件整体摘要得到的数值会不同。任何人都可以为改写后的内容生成新摘要，因此必须独立核实来源。直接导出的旧画布文件请使用 `importTemplate` 收录。

## instance.sharedTemplates

仅供受信后端调用。发送方 `await source.sharedTemplates('north')` 返回 `[{ from, packet }]`，只筛选允许列表内且获得该模板授权的目标。调用方负责验证接收企业及管理员身份，禁止将浏览器输入直接作为目标。

管理端使用 `POST /api/templates/offers`，以接收方管理员会话提交 `{ version }`，返回 `{ incoming: [{ from, packet }] }`。目标取自已验证会话，上限 200 条，超过时请求返回 `QUOTA_EXCEEDED`。读取不会自动收录。暂停的发送方停止提供模板，暂停的接收方无法读取。

## instance.apply

以下示例假定 `east` 的已验证管理员为 `admin`，已保存 `triage` 草稿。

```js
const { version } = await source.view(admin)
const saved = await source.apply(admin, {
  type: 'saveTemplate', version, app: 'triage', id: 'triage-v1', name: 'Ticket triage',
})
await source.apply(admin, {
  type: 'shareTemplate', version: saved, id: 'triage-v1', recipient: 'north', enabled: true,
})
```

管理端先用 `GET /api/state` 查看 `templates`、`templateRecipients` 和 `version`，再用 `POST /api/action` 提交命令。所有 POST 使用 JSON、管理员 Bearer 会话和匹配的 `X-Console-Tenant`。每个命令都传 `type` 和最新控制台 `version`。SDK 成功返回新版本号，管理端写入成功返回更新后的快照。

| type | 其他参数及行为 |
| --- | --- |
| `saveTemplate` | `id, app, name`。复制本企业应用的已保存草稿 |
| `importTemplate` | `id, packet`。接收方使用自己的管理员身份与版本号收录副本 |
| `installTemplate` | `id, template, name, budget`。分别是新应用 ID、本地模板 ID、应用名称与非负整数微元预算 |
| `shareTemplate` | `id, recipient, enabled`。授权传 `true`，撤回传 `false` |
| `removeTemplate` | `id`。删除本地模板并停止分发，已安装的应用保留 |

每家企业最多 40 份模板。ID 为 1–64 位 ASCII 字母、数字、下划线或短横线，名称最多 100 字符。暂停期间可撤回或移除模板。遇到 `REVISION_CONFLICT` 先刷新并检查重复 ID、版本和当前分发状态。
