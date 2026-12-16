# 知识库验收台 · Knowledge Check

[English](#english) · [DSH App SDK](../../README.zh-CN.md) · [v0.1.0-dev.11 下载页](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11)

用一组真实提问检查企业知识库。哪份资料应该排在前几位？没有答案时是否返回了无关内容？客户能否检索到只供员工查看的文档？

[DSH App SDK](../../README.zh-CN.md) 的这个参考应用提供两种检查方式。浏览器直接调用 SDK 的 Markdown 关键词检索，也可以导入其他检索系统的排名，按同一组问题验收。两种方式均可离线运行，无需模型密钥。

![知识库验收台。八道售后问题中七道通过，第二题未命中预期的退款时效说明。](screen.png)

## 从一个未命中的问题开始

在 [GitHub 预览版](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11) 下载 `knowledge-check.html`，保存到本机后用现代浏览器打开。文件已包含演示数据和检索引擎。命令行工具 `check.mjs`、项目 `sample.json` 和脱敏排名 `sample-trace.json` 随同一版本分发。

1. 打开后，示例项目有 **7/8 通过**。第 2 题问「钱什么时候到账？」，文档只写了「原路返还」。
2. 在用例详情选择「编辑文档」，把「原路返还」改为「原路返还并到账」，点击「保存并验收」。结果变为 **8/8 通过**。点击「保存项目」下载修改后的 JSON，之后可用「打开项目」恢复。
3. 点击「载入示例」恢复初始数据，选择「导入检索日志 → 查看越权示例」。外部检索结果命中了退款文档，但第 5 题的客户搜到了仅员工可见的补偿规范。此时也有 **7/8 通过**，失败原因是越权。点击「导出报告」保存 CSV。

以上是合成数据。增加一个词可以修复演示中的一次漏召回。上线前还需用独立问题集评估常见说法、歧义、无答案和权限边界。

## 接入自己的知识库

- **准备资料**　新建项目，在「知识文档」导入 UTF-8 的 `.md`、`.markdown` 或 `.txt`，也可以手动新增。导入的文件默认仅员工可见。标题用于展示，检索只使用正文和其中的 Markdown 标题。
- **定义验收问题**　指定问题、身份和预期文档，或选择「应无结果」。批量添加支持从表格复制三列，以制表符分隔，身份填写「客户」或「员工」。在「检索调试」中可以切换身份查看具体片段。
- **检查真实排名**　使用「导入检索日志 → 下载完整模板」，按问题 ID 填入检索系统实际返回的文档 ID，保留排名。每题恰好一条，`hits` 最多 K 项。同一文档的多个片段可重复填写。项目变更后请重新生成并导入日志。
- **保护数据**　项目保存在页面内存中，关闭前请确认项目文件已下载。项目 JSON 含原文、问题和可见范围。日志仅需要 ID，仍请先脱敏。CSV 仅含来源模式、K 值、题号、身份、结果、首次命中排名和返回数量。请按企业要求保管所有文件。

身份只有客户和员工两种。客户只能检索 `all`，员工可检索 `all` 与 `staff`。这是本地规则模拟，能打开项目的人可以查看全部文档和切换身份。外部日志只检查所提供的排名，不回填正文。工具无法证明在线服务已正确实施权限隔离，也不评价生成答案或模型效果。

## 文件格式与命令行

参见 [示例项目](sample.json) 和 [示例检索日志](sample-trace.json)。以下是一组最小输入。日志故意包含一次越权。

```json
{
  "version": 1,
  "name": "售后服务",
  "k": 3,
  "documents": [
    { "id": "policy", "title": "补偿规则", "access": "staff", "markdown": "补偿需主管审批。" }
  ],
  "cases": [
    { "id": "q1", "role": "customer", "query": "补偿由谁审批？", "expected": null }
  ]
}
```

```json
{ "version": 1, "k": 3, "rows": [{ "id": "q1", "hits": ["policy"] }] }
```

Top K 为 1 至 10，按片段排名。命中同一文档的多个片段取首次排名。预期文档未进入前 K 个片段记为 `miss`，预期为空却有命中记为 `unexpected`。任何越权命中均优先记为 `leak`，每题只计一次。其他情况记为 `pass`。

使用 Node.js 22 及以上版本，在下载目录执行以下命令。独立的 `check.mjs` 无需安装依赖。两份示例都故意保留一道失败题，退出码为 1。

```sh
node check.mjs sample.json
node check.mjs --json --trace sample-trace.json sample.json
```

命令行只显示汇总和失败题号、状态。题号从 1 开始，按项目中的原始顺序计算。退出码 0 表示全部通过或查看帮助，1 表示有失败题，2 表示参数、文件或数据无效，或没有用例。无效的外部日志会报错，不会退回本地检索。

项目最多 100 篇文档、200 道问题、2,000 个段落。正文单篇最多 32,000 个字符，合计 300,000 个字符，展开段落标题后合计最多 600,000 个字符。名称、标题、问题和 ID 上限分别为 80、120、200 和 64 个 UTF-16 代码单元。ID 可用字母、数字、点、下划线和连字符，不可使用对象保留名。命令行每个 JSON 文件最多 4 MiB，浏览器每批导入合计最多 4 MiB。

## English

[Download the v0.1.0-dev.11 preview](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11) and open `knowledge-check.html` locally in a modern browser. This offline [DSH App SDK](../../README.md) example uses the SDK's Markdown keyword search. You can also score rankings from an existing retrieval service. The browser interface is in Chinese. Both modes work without a server, model or API key.

### Try the sample

1. The bundled support project passes **7 of 8** checks. Question 2 asks when the refund reaches the customer's account. The policy uses different wording.
2. Choose **编辑文档** (edit document) in the details panel. Replace **原路返还** with **原路返还并到账**. Click **保存并验收** (save and check). All eight cases now pass. Download the updated workspace with **保存项目** and reopen it with **打开项目**.
3. Restore the original with **载入示例**. Choose **导入检索日志 → 查看越权示例** to inspect an external ranking. It passes seven checks too, but this time case 5 reveals a customer receiving a staff-only document. Use **导出报告** to download the CSV.

### Test your own data

Use [sample.json](sample.json) for the workspace and [sample-trace.json](sample-trace.json) for external rankings. The browser also imports UTF-8 Markdown and TXT documents. Newly imported files default to staff access. Only Markdown body content, including headings, participates in local retrieval.

Use a document ID as `expected` or `null` to require an empty result. In a trace, match the workspace version and `k`. Include every case ID exactly once. Supply up to K document IDs in ranked order. Repeated document IDs represent distinct passages. An invisible hit always fails the case as `leak`, even when the expected document also appears. Otherwise, a missing expected document is a `miss` and any hit on a negative case is `unexpected`. Rank starts at one and uses the first matching passage.

The standalone `check.mjs` runs on Node.js 22+ without dependencies. Download it alongside both sample JSON files and run the two commands above. Exit code 0 means all cases passed or help was requested. Both sample runs intentionally exit 1 with one failure. Invalid input or an empty suite exits 2. The CLI reports totals and failing case numbers in workspace order. Invalid traces cannot silently fall back to local search.

**Privacy and scope.** A customer can retrieve public documents (`all`). Staff can also retrieve `staff` documents. The roles simulate visibility for testing. Anyone with the workspace can read every document. Use authorized, redacted data. Save before closing the page. The project JSON contains questions and source text. Imported rankings contain IDs only. CSV exports omit queries, IDs and source text. These checks cover retrieval on the supplied cases. Assess live authorization, tenant isolation and generated answers separately.

Use up to 100 documents, 200 cases, 2,000 passages and K from 1 to 10. Document bodies are limited to 32,000 UTF-16 code units each, 300,000 combined and 600,000 after repeating Markdown headings across passages. Each CLI input file and each browser import batch is limited to 4 MiB.

## 从源码构建 · Build from source

在 SDK 仓库根目录执行。应用直接打包仓库中的检索模块，构建后只分发所需的独立文件。

From the SDK repository root, run the following to bundle the shared retrieval code and run the tests. Open `dist/knowledge-check.html` or use `dist/check.mjs`.

```sh
cd apps/knowledge-check
npm ci --ignore-scripts
npm test
```
