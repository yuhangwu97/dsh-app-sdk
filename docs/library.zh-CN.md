# 企业知识库

管理员可以将小型制度手册、FAQ 和业务说明保存在本企业的控制台存储中。文档按段落检索，员工应用按当前运行者的读者权限取回内容。文档变化会直接影响已发布的应用。

## 从文件到员工问答

1. 按[应用市场与画布指南](studio.zh-CN.md)启动工作台，以管理员身份进入「企业知识库」，点击「新增文档」。
2. 可以[导入可信 PDF、DOCX 或 XLSX](library-import.zh-CN.md)，也可选择 UTF-8 编码的 `.md`、`.markdown` 或 `.txt` 文件。本例直接粘贴下方正文。将文档名称填为「差旅管理」，ID 填为 `travel`。
3. 点击「预览分段」。下方示例应得到两个段落，都带「差旅管理」标题。新文档默认仅勾选当前管理员。要让演示成员查询，请在「允许检索」里同时勾选该成员，或在内容适合全员时选择「企业全员」。
4. 保存后在「检索调试」输入「报销申请」。第一条结果应显示 `travel#p1`、版本和对应正文。关键词模式仅检索已保存的正文。可切换到[向量与混合检索](vectors.zh-CN.md)，对照排名和得分，调整服务端配置。
5. 安装「制度问答」，在「检索制度」节点把「检索来源」从「宿主默认」改为「企业知识库」。检索指令留空时使用上一步输入。试运行「报销申请」，保存并[发布到员工页](publishing.zh-CN.md)。用获权员工身份提交同一问题，核对来源编号。
6. 编辑文档，将 30 天调整为 20 天并保存。下次调用会读取新版本。移除文档或取消成员的读者权限后，该成员无法再命中此文档。企业暂停时仍可移除资料，但不能新增、编辑或调试。

```md
# 差旅管理

报销申请须在返程后 30 天内提交。

住宿报销需要发票。
```

![企业知识库与检索调试](assets/studio-library.png)

## instance.inspect

`instance` 是 [createEnterpriseConsole](studio.zh-CN.md#createenterpriseconsole) 创建的实例，`admin` 是服务端验证过的当前管理员身份。SDK 与管理端 HTTP 都会在读取前、返回前核对权限与版本。调用返回 `{ version, passages }`。调试检索按管理员本人读者权限返回最多三段，不能传入其他用户身份。

```js
const markdown = '# 差旅管理\n\n报销申请须在返程后 30 天内提交。\n\n住宿报销需要发票。'
const { version } = await instance.view(admin)

const preview = await instance.inspect(admin, { type: 'preview', version, markdown })
console.log(preview.passages.map(p => p.id))

const saved = await instance.apply(admin, {
  type: 'saveDocument', version, id: 'travel', expectedRevision: null,
  title: '差旅管理', markdown, readers: [admin.user],
})
const hits = await instance.inspect(admin, {
  type: 'search', version: saved, query: '报销申请',
})
console.log(hits.passages.map(({ id, revision }) => ({ id, revision })))
```

| 操作 | 管理端接口 | 参数 |
| --- | --- | --- |
| 读取文档 | `GET /api/state` | 仅管理员快照包含 `library.revision`、`library.documents` 和 `library.vectors` |
| 文件导入 | [POST /api/library/import](library-import.zh-CN.md#instanceinspect) | `{type: 'extract', version, filename, base64, compare?}`，提取后供管理员复核 |
| 预览正文 | `POST /api/library/inspect` | `{ type: 'preview', version, markdown, compare? }`，只解析当前输入，编号以 `preview#p` 开头 |
| 调试检索 | `POST /api/library/inspect` | `{ type: 'search', version, query, mode?, rerank? }`，检索词 1–600 字，至少含可检索的字母、汉字或数字。显式指定 `keyword`、`vector` 或 `hybrid` 后，响应增加 `mode` 和 `scores` |
| 新增或替换 | `POST /api/action` | `{ type: 'saveDocument', version, id, expectedRevision, title, markdown, readers }` |
| 移除 | `POST /api/action` | `{ type: 'removeDocument', version, id, expectedRevision }`，必须提供当前文档版本 |

使用管理员 Bearer 会话。POST 请求使用 JSON，并携带与会话一致的 `X-Console-Tenant`。管理端写入成功返回新快照，SDK 的 `instance.apply` 返回新控制台版本号。写入审计只记录动作、操作者、文档 ID 和时间，请勿将敏感信息放入 ID。

## 正文更新与撤回

`version` 对应控制台快照，`expectedRevision` 对应单份文档的整数版本。创建时传 `null`，更新和删除时从最新快照读取实际值。出现 `REVISION_CONFLICT` 时请先刷新并比较内容。应用版本回滚不会把文档恢复为旧版本。

```js
const current = await instance.view(admin)
const doc = current.library?.documents.find(item => item.id === 'travel')
if (doc) {
  await instance.apply(admin, {
    type: 'saveDocument', version: current.version, id: doc.id,
    expectedRevision: doc.revision, title: doc.title, readers: doc.readers,
    markdown: doc.markdown.replace('30 天', '20 天'),
  })
}
```

- `readers` 必须明确指定。传 `null` 表示允许本企业全员检索，非空数组限定为指定的启用成员 ID，不允许重复。管理员可管理库内所有正文，检索调试和画布试运行仍按本人读者权限执行。
- 检索节点的 `source: 'library'` 只访问当前企业的文档，未命中不会改查外部数据。正式流程无命中时按已配置的异常路径处理，否则返回 `INSUFFICIENT_EVIDENCE`。省略 `source` 则保留原有的预览资料及宿主知识适配器。模板跨企业转移只携带节点设置，正文和读者清单不会随模板分发。
- 使用企业库的流程会在授权检查时核对库版本，资料变更后阻止旧流程继续提交。已经发送到模型、插件或外部服务的内容无法追回，发布前应审查下游使用权限。

## 存储与容量

每家企业最多 32 篇，正文合计 256 KiB，每篇 32 KiB，按 UTF-8 字节计算。文档 ID 允许 1–64 个字母、数字、下划线或短横线，名称最多 100 字符。正文预览与保存使用的 JSON 最多 64 KiB。浏览器在本地解码 Markdown 和 TXT。[文件导入接口](library-import.zh-CN.md)支持最大 2 MiB 的可信 PDF 或 Office 原文件。

分段沿用 [Markdown 检索](knowledge-api.zh-CN.md) 的空行、标题与围栏代码块规则。仅有标题、没有正文时无法保存。每篇最多 128 段，每段含标题最多 4000 个 UTF-16 代码单元，所有展开段落合计最多 64 KiB。正文过长时请用空行分段或拆成多份文档。

演示进程退出会清空资料。生产环境请配置[租户隔离的持久化存储](onboarding.zh-CN.md)，妥善保护检查点及备份。大型文档集合、持久化向量索引和外部同步可通过[宿主知识源](rag.md)接入。
