# 知识库方法参考

已安装 [Node.js SDK](node-api.zh-CN.md) 后，可将前六节的代码按顺序保存到同一份 `policy.mjs`，运行 `node policy.mjs`。示例使用内存和固定回答，无需模型密钥。需要提供 HTTP 接口时，参看[用两个账号验证检索权限](service.zh-CN.md)。

## markdownKnowledge

`markdownKnowledge() → MarkdownKnowledge` 创建一个空的内存索引。不同实例不共享数据，进程退出后数据丢失。持久化可选 [PostgreSQL](postgres.md)。

```js
import { markdownKnowledge, askKnowledge, textKnowledge } from '@yuhangwu97/dsh-app-sdk'
import {
  syncKnowledge,
  documentToMarkdown,
  importDocument,
} from '@yuhangwu97/dsh-app-sdk/knowledge'

const knowledge = markdownKnowledge()
const who = { tenant: 'shop', user: 'lin' }
```

**授权边界**　读取时，业务后端从已验证的会话构造 `Principal`。SDK 只检查 `tenant` 和 `user` 是否为非空白字符串，缺失时抛出 `DENIED`。写入和删除方法不接收读者身份，宿主必须先核验写权限，只向受信服务提供这些方法。

## knowledge.upsert

`knowledge.upsert(document, expectedRevision?) → void` 同步创建或整体替换一篇文档。写入前会解析全文，按段落切分，标题随正文进入检索。

| 参数 | 规则 |
| --- | --- |
| `document.tenant`、`document.id` | 两个必填字符串共同定位文档 |
| `document.markdown` | 必填，至少一段正文，只有标题会失败 |
| `document.revision` | 必填的新版本字符串。每次更新分配新值，避免复用历史版本 |
| `document.readers` | 可选用户 ID 数组。创建时省略则租户内全部可读，更新时省略则保留原权限。`[]` 禁止所有人读取 |
| `expectedRevision` | 创建时省略，更新时传入当前版本。仅修改读者也需要新旧两个版本 |

```js
const doc = {
  tenant: 'shop', id: 'returns', revision: 'r1',
  markdown: '# Returns\nReturn within 7 days.', readers: ['lin']
}
knowledge.upsert(doc)
knowledge.upsert({ ...doc, revision: 'r2', markdown: 'Return within 14 days.' }, 'r1')
```

内存索引把无效输入和版本冲突都映射到 `INVALID_INPUT`。先核对字段，再从可信数据源读取最新版本。不要自动覆盖他人的修改。

## knowledge.search

`await knowledge.search(query, who, limit?) → Passage[]` 只返回当前租户内该用户可读的段落。`query` 至少包含一个可检索词，`limit` 默认 5，取 1 至 50 的整数。无效查询或条数会触发 `INVALID_INPUT`。

```js
const hits = await knowledge.search('return', who, 3)
console.log(hits[0])
// { id: 'returns#p1', revision: 'r2', text: 'Return within 14 days.' }
console.log(await knowledge.search('return', { ...who, user: 'kai' })) // []
```

未命中和没有可见结果都返回空数组。展示来源时同时保存段落 `id` 和 `revision`，同一段号在新版本中可能指向不同内容。

## knowledge.reload

`await knowledge.reload(ids, who) → Passage[]` 按段落 ID 重读当前可见的内容。内存索引每次最多接受 50 个形如 `returns#p1` 的 ID，错误格式触发 `INVALID_INPUT`。不存在或已撤权的段落会被跳过，按 ID 对照结果，避免依赖数组位置。

```js
if (knowledge.reload) {
  const current = await knowledge.reload(['returns#p1'], who)
  console.log(current[0]?.revision) // r2
}
```

`Knowledge` 接口将此方法标为可选。自定义适配器必须按与检索相同的规则验权。没有实现时，`askKnowledge` 会重新检索。

## askKnowledge

`await askKnowledge(options, who) → { answer, citations }` 先检索，再把段落交给 Agent。下面的固定回答展示 Agent 的返回格式和最终引用的区别。

```js
const result = await askKnowledge({
  knowledge, query: 'return', question: 'How long do I have?',
  agent: { async run() { return { text: '{"answer":"14 days","citations":[1]}' } } }
}, who)
console.log(result)
// { answer: '14 days', citations: [{ id: 'returns#p1', revision: 'r2' }] }
```

- `knowledge` 和 `agent` 必填。接入实际 Agent 时，`run(input, who, signal?)` 返回的 `text` 必须是 JSON 字符串，引用编号从 1 开始。无法解析时抛出 `INVALID_OUTPUT`。
- `query` 是检索词，`question` 是完整问题。可传 `signal` 取消请求。可选的 `validateAnswer(candidate)` 能读取答案和所引原文，必须明确返回 `true` 才能放行。参见[核对报销金额](answer-validation.md)。
- SDK 会复核提交给模型的全部段落。无可见材料、引用越界、材料变化、校验失败等情况会触发 `INSUFFICIENT_EVIDENCE`。此时应提示缺少依据或转人工。

## knowledge.remove

`knowledge.remove(tenant, id, expectedRevision) → boolean` 用文档 ID 和当前版本删除整篇文档。删除成功返回 `true`，文档已不存在返回 `false`。版本不符时内存索引抛出 `INVALID_INPUT`。

```js
console.log(knowledge.remove('shop', 'returns', 'r2')) // true
```

## textKnowledge

`textKnowledge(docs) → Knowledge` 适合已有分段的静态数据。每项提供 `tenant`、段落 `id`、`revision`、`text`，可加 `readers` 限制读者。仅提供检索，按空格等空白字符拆词，匹配时忽略大小写并查找子串。保留传入数组，只应传入可信、稳定的数据。

```js
const faq = textKnowledge([{
  tenant: 'shop', id: 'hours', revision: 'v1', text: 'Open at 9.', readers: ['lin']
}])
console.log(await faq.search('open', who))
```

## syncKnowledge

`await syncKnowledge(index, options, checkWrite?) → SyncReport` 用于从同一数据源反复同步资料。示例复用开头的导入，创建独立索引。

```js
const synced = markdownKnowledge()
const batch = {
  tenant: 'shop', source: 'wiki',
  changes: [{ op: 'upsert', id: 'hours', markdown: 'Open at 9.', readers: ['lin'] }]
}
const preview = await syncKnowledge(synced, { ...batch, dryRun: true })
console.log(preview.created) // 1
```

- 使用支持同步的内置索引。宿主指定 `tenant` 和稳定的 `source`，来源默认 `default`。每批 `changes` 最多 100 项，ID 不能重复。接管其他来源或手工写入的同名文档会触发 `DENIED`。
- `dryRun` 默认 `false`。审核后去掉预览选项即可写入。SDK 生成版本号，返回 `created`、`updated`、`unchanged`、`removed` 计数和逐项 `results`。预览时仅未变化项带版本。实际修改或删除需提交上次保存的 `expectedRevision`。
- 每篇单独提交。可传异步 `checkWrite`，授权失效时抛错。`reportPartial` 默认 `false`，版本冲突报 `INVALID_INPUT`。开启后报 `REVISION_CONFLICT`，写入期间冲突可从 `completed` 查看已处理项，预检查冲突时没有该字段。参见[增量同步](sync.md)。

## documentToMarkdown

`await documentToMarkdown({ filename, data }) → string` 提取文本而不写入。以下两节需要先[安装解析依赖](documents.md)，并准备一份可信的 `policy.docx`。

```js
import { readFile } from 'node:fs/promises'
const file = { filename: 'policy.docx', data: await readFile('./policy.docx') }
const markdown = await documentToMarkdown(file)
```

`filename` 只用于识别 PDF、DOCX 或 XLSX，调用方提供 `Uint8Array` 字节。输入上限 10 MiB。缺少解析依赖报 `NOT_CONFIGURED`，空文件、格式不支持或超限报 `INVALID_INPUT`。PDF 需要文本层。外部上传应隔离解析并限制资源。

## importDocument

`await importDocument(knowledge, file, expectedRevision?) → void` 提取完成后调用一次 `upsert`，沿用存储的版本和读者规则。文件参数除 `filename` 和 `data` 外，还需可信的租户、文档 ID 和新版本。

```js
await importDocument(knowledge, {
  ...file, tenant: 'shop', id: 'policy', revision: 'r1', readers: ['lin']
})
```

可直接导入可信文件。如果必须先审核提取结果，审核通过后将上节的 `markdown` 交给 `knowledge.upsert`，避免重复解析同一文件。
