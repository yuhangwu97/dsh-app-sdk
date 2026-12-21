# Import PDF, DOCX and XLSX

[中文指南](#中文指南) · [Offline example](../examples/documents.mjs) · [Integration tests](../test/documents.test.mjs) · [PostgreSQL](postgres.md)

Use this preview for **small, trusted documents** in an ingestion job. Install the optional peers for the formats you use. The SDK loads them only when parsing that format.

```sh
# PDF text extraction, including the Node platform dependencies of PDF.js
npm install --save-exact pdfjs-dist@6.5.438
# DOCX and XLSX
npm install --save-exact fflate@0.8.4 saxes@6.0.0
```

From the SDK checkout, run `npm ci` and `npm run build` once. Run `node examples/documents.mjs` for an in-memory Word sample, or `node examples/documents.mjs ./handbook.pdf enrollment` to search a local file you trust.

## Import and replace

The host reads the bytes and supplies trusted metadata. `filename` only selects the parser. `documentToMarkdown` returns text for inspection without writing. `importDocument` extracts the complete document before calling the store's `upsert` once. You can use `postgresKnowledge` with a tenant-bound writer in place of `markdownKnowledge`.

```js
import { readFile } from 'node:fs/promises'
import { markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { documentToMarkdown, importDocument } from '@yuhangwu97/dsh-app-sdk/knowledge'

const kb = markdownKnowledge()
const file = { filename: 'policy.docx', data: await readFile('./policy.docx') }
const key = { tenant: 'school', id: 'policy' }
await importDocument(kb, { ...key, ...file, revision: 'r1', readers: ['alice'] })
const hits = await kb.search('enrollment', { tenant: 'school', user: 'alice' })

// Inspect a replacement and write that exact text once approved.
const next = { filename: 'policy.pdf', data: await readFile('./policy.pdf') }
const markdown = await documentToMarkdown(next)
await kb.upsert({ ...key, markdown, revision: 'r2' }, 'r1')
```

For direct replacement use `await importDocument(kb, { ...key, ...next, revision: 'r2' }, 'r1')` instead of the last two lines. A stale revision fails. Omitting `readers` on update keeps the current ACL. Omitting it on creation grants tenant-wide read access. An empty array denies all readers. Only trusted ingestion code should have write access. A configured embedding provider can receive extracted text during ingestion.

## What gets indexed

| Input | Searchable passages | Limits of extraction |
| --- | --- | --- |
| PDF | Each nonempty page includes its page number. | Existing text layer only. No OCR. Reading order and glyph mapping depend on the PDF. |
| DOCX | Paragraph text from the main body, including paragraphs in table cells. | Formatting, table layout, headers, footers and images are omitted. |
| XLSX | One paragraph per populated row with sheet name and cell references when available. | Shared and inline strings, raw numbers, booleans and dates. No formatting. Date serials may remain numbers. Hidden sheets, hidden rows, errors, formulas and their cached values are skipped. |

The Office reader supports UTF-8 Open XML packages with standard part names and worksheet relationships. Legacy binary Office files, macro-enabled formats and password-protected files requiring credentials are unsupported. The reader never evaluates formulas, runs macros, follows external relationships or requests PDF actions. DTDs in parsed XML are rejected. Hidden columns or hidden Word text can still be indexed. Review and redact source data first. Treat extracted content as untrusted text when rendering or passing it to an agent.

Each call accepts at most 10 MiB of input, 200,000 UTF-16 code units of Markdown and 5,000 passages. PDF is limited to 200 pages. Office files are limited to 2,048 ZIP entries and 24 MiB of declared uncompressed data across selected XML parts. XLSX allows 32 visible sheets and 100,000 cells in visible rows. Empty, unsupported and over-limit inputs raise `INVALID_INPUT`. Missing parser dependencies raise `NOT_CONFIGURED`. Store errors propagate.

These checks do not bound parser memory or CPU. Process external uploads in a separate restricted worker with resource limits, a timeout and no network access. Apply upload limits before buffering bytes. Use a separate authorized process to write reviewed text to a knowledge store.

## 中文指南

此预览功能适用于**来源可信的小文件**。按上方命令安装需要的可选依赖即可。PDF 使用 PDF.js，DOCX、XLSX 共用 fflate 和 saxes。项目构建后，可用 `node examples/documents.mjs` 离线试跑，或用 `node examples/documents.mjs ./课程表.xlsx 实验报告` 检索本地文件。

宿主服务负责读取文件并确定租户、文档 ID、版本与读者名单。`filename` 仅用于识别文件格式。`documentToMarkdown` 可在入库前预览、脱敏，审核后用 `upsert` 写入。`importDocument` 完成提取后只写一次，兼容内存知识库和绑定租户写入连接的 PostgreSQL 知识库。若启用向量模型，写入时会向配置的模型服务发送提取文本。

新建时省略 `readers` 表示租户内所有用户可读，空数组表示无人可读。更新时省略该字段会保留原权限。替换文档时第三个参数要传当前版本号，版本冲突会拒绝写入。

- PDF 按有文字的页面分段并保留页码。未提供 OCR，多栏顺序或特殊字形可能有偏差。
- DOCX 读取正文和表格内的段落，忽略版式、页眉页脚和图片。
- XLSX 按行保留工作表名、单元格坐标和原始值。跳过隐藏表、隐藏行、错误值、公式及缓存结果。日期可能保留数字序号。
- Office 仅支持常规部件路径的 UTF-8 Open XML 文件。旧版二进制格式、启用宏的格式、需要密码的文件不在支持范围内。提取过程不运行宏、不计算公式、不访问外部链接、不执行 PDF 动作。隐藏列和 Word 隐藏文字仍可能进入知识库，请先审核并脱敏。

单个文件最多 10 MiB，输出上限为 20 万个 UTF-16 代码单元、5,000 个段落。PDF 最多 200 页。Office 最多 2,048 个 ZIP 条目，所选 XML 声明的解压总量最多 24 MiB。XLSX 最多 32 张可见表、10 万个可见行内的单元格。空白、格式不支持或超限会返回 `INVALID_INPUT`，缺少解析依赖会返回 `NOT_CONFIGURED`，知识库写入错误原样传递。

上述限制无法约束解析库的全部内存和 CPU 消耗。接收外部上传时，先限制请求体大小，再在禁网、有资源和超时限制的独立进程中提取。审核后由有权限的服务写入知识库。页面展示前要转义文本，传给模型的文档内容也应作为外部数据处理。
