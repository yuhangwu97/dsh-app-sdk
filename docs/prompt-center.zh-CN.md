# Prompt 管理中心

在工作台打开 `#prompts` 保存和查看租户内的 Prompt，将指定版本用于应用草稿，也可跳转 `#regressions` 做回归评测。完整 Prompt 库仅对管理员可见。复制到草稿后，节点正文沿用应用查看权限，请勿填写敏感信息。

调用 `POST /api/action` 时，须携带与管理服务配置一致的 `Origin`、与会话一致的 `X-Console-Tenant` 和有效的管理员凭据。请求体须包含当前租户的正整数 `version`。

| 命令 | 结果 |
| --- | --- |
| `{ type: 'promptSave', version, id, name, instruction, note }` | 创建 Prompt，或以原 ID 和原名称追加版本。 |
| `{ type: 'promptRestore', version, id, revision, note }` | 复制指定历史版本的正文并追加新版本，记录 `sourceRevision`。 |
| `{ type: 'promptApply', version, id, revision, app, index }` | 把指定版本的正文复制到应用草稿中顶层普通 `agent` 的 `instruction`。`index` 是该节点在完整 `steps` 数组中的位置，从 0 开始。目标应用有灰度时拒绝应用。 |

`state.prompts` 每个租户最多保存 64 个 Prompt，每个保留最近 20 个版本，最新的在前。追加第 21 版时移除最老一版。已被移除的修订号无法用于还原、应用或评测，已复制的草稿指令和发布快照仍可使用。新增版本的 `revision` 是服务端分配的租户修订号，同时记录操作者和 ISO 时间。

ID 限 1–64 位 ASCII 字母、数字、下划线或连字符，名称去除首尾空白后须为 1–64 字符。正文去除首尾空白后须为 1–600 字符，备注为 0–160 字符，名称和备注禁止控制字符。保存或还原后的正文与最新版一致，以及应用后的正文与草稿指令一致，都会拒绝写入。比较以去除首尾空白后的全文为准，模板变量保留原文。

保存和还原只更新 Prompt 历史，写入草稿只更新节点指令，这些操作均不会自动发布。对于已有正式版的应用，可在 Prompt 管理中心直接发起灰度（`rollout`）、转为全量发布（`promote`）、撤回灰度（`cancelRollout`）或回滚（`rollback`）。这些操作影响整个应用。灰度会将草稿冻结为灰度快照。已上线且没有灰度时，可以使用历史正式发布修订号回滚，以新修订号发布该应用快照。还原 Prompt 使用 Prompt 自身的修订号，只新增一条 Prompt 版本。[发布中心操作指南](publishing.zh-CN.md#灰度发布和快速回滚)
