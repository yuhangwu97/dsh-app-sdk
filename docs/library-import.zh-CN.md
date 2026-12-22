# 文件导入与增量更新

企业政策更新后，管理员可以用新版文件替换已有正文。先检查提取结果和变更段落，保留原文档 ID 和读者范围，再保存。知识库按当前权限检索新版本，未改动段落可复用已有向量。

## 在工作台更新一份制度

1. 以管理员身份打开[企业知识库](library.zh-CN.md)，点击「新增文档」，选择一份可信的 `travel.docx`，确认上传。查看提取的内容与分段，核对 ID 为 `travel`。勾选需要查阅的成员并保存。
2. 在「检索调试」中按本人读者权限搜索原文关键词。勾选[本地重排序](vectors.zh-CN.md)比较初排和最终排名。
3. 文档变更时，点击原文档的「编辑」，选择新版文件。在预览区核对「保留」「新增」「移除」三个数量。也可手改正文后点「预览分段」。如果三个段落中改动了一个段落，通常会看到保留 2、新增 1、移除 1。
4. 复核读者和正文后点「保存文档」。用同一问题核对结果中的文档版本与原文。关闭编辑框会放弃本次草稿。

![导入 Word 后确认正文与分段](assets/studio-import.png)

| 文件 | 导入内容 | 需要留意 |
| --- | --- | --- |
| PDF | 按页提取文字，附页码 | 需要已有文本层。扫描件请先做 OCR。检查多栏阅读顺序 |
| DOCX | 文档正文和表格单元格中的段落 | 忽略图片、版式、页眉和页脚 |
| XLSX | 工作表、行号、单元格位置和可见值 | 忽略隐藏工作表、隐藏行、公式与其缓存值、错误单元格。日期可能是序列号 |
| Markdown、TXT | 浏览器读取 UTF-8 文字 | 编辑或预览时提交正文。单篇上限 32 KiB |

## 安装解析依赖

当前[企业工作空间](studio-deploy.zh-CN.md)已声明 PDF 和 Office 解析依赖。自建服务在 SDK 所在项目安装需要的解析器。PDF 还需要对应平台的可选原生依赖。打包部署时请保留 `@yuhangwu97/dsh-app-studio` 的 `dist/console/imports.js` 及其相对模块路径。

```sh
npm install --save-exact pdfjs-dist@6.5.438
npm install --save-exact fflate@0.8.4 saxes@6.0.0
```

## instance.inspect

在已开户的 [createEnterpriseConsole](studio.zh-CN.md#createenterpriseconsole) 实例上操作。由业务后端提供当前已验证的管理员身份 `admin`，只允许访问受信文件。下面的读取路径由宿主指定。SDK 的 `filename` 只用于选择解析器，不会读取路径或请求 URL。

```js
import { readFile } from 'node:fs/promises'

const snapshot = await instance.view(admin)
const current = snapshot.library.documents.find(d => d.id === 'travel')
const compare = current && { id: current.id, expectedRevision: current.revision }
const bytes = await readFile('./travel.docx')
const draft = await instance.inspect(admin, {
  type: 'extract', version: snapshot.version,
  filename: 'travel.docx', base64: bytes.toString('base64'), compare,
})
console.log(draft.passages.length, draft.delta)
```

管理端 HTTP 接口为 `POST /api/library/import`，发送 JSON，携带管理员会话 `Authorization: Bearer <session>` 及匹配的 `X-Console-Tenant`。请求体对应上例的第二个参数。

| 字段 | 约束 |
| --- | --- |
| `type`、`version` | `extract` 和当前控制台快照版本 |
| `filename` | 至多 255 个 UTF-16 代码单元的文件名，含扩展名。禁止路径分隔符和控制字符 |
| `base64` | 整份文件的标准 Base64，保留填充。不要添加 data URI 前缀、换行或空格。解码后 1 字节至 2 MiB，JSON 总量最多 3 MiB |
| `compare` | 更新时传 `{id, expectedRevision}`，检查当前文档版本并计算差异。创建时省略 |

返回 `{ version, markdown, passages, delta? }`。原文件和草稿不会写入控制台存储。分段预览 ID 以 `preview#p` 开头。已有 Markdown 时可用 `POST /api/library/inspect`，发送 `{type:'preview', version, markdown, compare}`，返回预览和差异，不回传整篇正文。

`delta` 按含标题的段落全文匹配，字段为 `unchanged`、`added`、`removed`。移动段落可以保持匹配，重复段落按出现次数匹配。更改标题会改变其下所有带该标题的段落。

## instance.apply

让管理员先查看提取内容并确认授权，再提交审核过的 Markdown。已有文档沿用现有读者，创建时默认只授权操作人。示例假设原文包含检索词且当前管理员也在读者范围中。

```js
const version = await instance.apply(admin, {
  type: 'saveDocument', version: draft.version, expectedRevision: current?.revision ?? null,
  id: 'travel', title: current?.title ?? 'Travel',
  markdown: draft.markdown, readers: current ? current.readers : [admin.user],
})
const result = await instance.inspect(admin, {
  type: 'search', version, query: '差旅', mode: 'hybrid', rerank: true,
})
console.log(result.passages.map(p => [p.id, p.revision]))
```

- 管理端使用 `POST /api/action` 和 `saveDocument` 保存，仍受 64 KiB JSON 限制。更新需要原 ID 和当前文档版本。新建或改名时，名称经 NFKC 规范化、清除首尾空白并转为小写后不得与其他文档重名。
- 标题、正文和读者集合完全相同的重复保存保留文档和知识库版本，控制台仍会记录本次操作并推进快照版本。仅调整读者也会更新知识库版本。检索先检查权限，再使用向量。
- 增量复用发生在下次向量或混合检索时，仅对同一租户、同一文档、同一适配器实例中仍在缓存的相同段落生效。引用始终返回当前版本和当前段落编号。段落差异统计不代表实际的向量调用次数。大规模同步和持久化向量索引请使用[宿主知识源](rag.md)。

## 运维与排障

每个服务进程允许两个并发解析，同一租户最多一个，单次解析超时 30 秒。解析线程隔离耗时工作，仍需只接收可信文件。对不可信材料，请在单独的受限服务中完成安全检查和提取。限制代理请求大小并关闭请求、响应正文日志。

| 错误 | 处理办法 |
| --- | --- |
| `NOT_CONFIGURED` | 核对解析器与运行平台的依赖 |
| `INVALID_INPUT` | 核对格式、编码、正文和分段。拒绝宏文件、空文件、无法提取文字的文件，以及含标题超过 4000 个 UTF-16 代码单元的单段 |
| `QUOTA_EXCEEDED` | 拆分文件。正文最多 32 KiB、128 段，展开后的段落合计最多 64 KiB。企业库最多 32 篇、正文共 256 KiB |
| `REVISION_CONFLICT` | 重新读取控制台，检查版本、名称和 ID，重新比较后再确认保存 |
| `TENANT_BUSY`、`ABORTED` | 等待在途解析结束，检查超时或连接中断。解析失败不会覆盖已保存版本 |
