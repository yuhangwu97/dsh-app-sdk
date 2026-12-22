# File import and incremental updates

Replace an existing policy while retaining its document ID and reader scope. Review extracted text and changed passages before saving. Authorized searches can reuse cached vectors for unchanged passages while returning current citations.

## Update a policy in Studio

1. Open the [enterprise library](library.md) as a tenant administrator. Click 新增文档, choose a trusted `travel.docx` and confirm the upload. Check the extracted text and passages. Set the ID to `travel`, select readers and save.
2. Search for a phrase from the document in 检索调试 using your own reader access. Enable [local reranking](vectors.md) to compare initial and final positions.
3. Click 编辑 on the original document and select a newer file. Review the unchanged, added and removed counts. You can also edit the text and click 预览分段. Changing one of three paragraphs usually produces two unchanged passages, one addition and one removal.
4. Verify the readers and text, then click 保存文档. Repeat the search and check the new revision and citation. Closing the editor discards the draft.

![Inspect the extracted text and passages](assets/studio-import.png)

| Format | Imported content | Considerations |
| --- | --- | --- |
| PDF | Text by page, with page numbers | Requires a text layer. Run OCR separately for scans. Check reading order on multi-column pages |
| DOCX | Main paragraphs including table-cell text | Skips images, layout, headers and footers |
| XLSX | Sheet names, row numbers, cell references and visible values | Skips hidden sheets and rows, formula cells and cached formula results, and errors. Dates may appear as serials |
| Markdown, TXT | UTF-8 text read in the browser | Preview and save send text to the console. Maximum 32 KiB per document |

## Install parsers

The current [enterprise workspace](studio-deploy.md) includes parser dependencies. For a custom service, install the required peers alongside the SDK. Keep optional native dependencies for the PDF deployment platform. Preserve the relative path of `@yuhangwu97/dsh-app-studio`'s `dist/console/imports.js` and its dependencies in server bundles.

```sh
npm install --save-exact pdfjs-dist@6.5.438
npm install --save-exact fflate@0.8.4 saxes@6.0.0
```

## instance.inspect

Use a provisioned [createEnterpriseConsole](studio.md#createenterpriseconsole) instance. Obtain `admin` from a verified server session. The host selects the trusted file to read. The SDK uses `filename` only to select the parser. It never opens a path or URL from the request.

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

Send the second argument as JSON to `POST /api/library/import` on the console origin. Include an administrator session in `Authorization: Bearer <session>` and the matching `X-Console-Tenant`.

| Field | Contract |
| --- | --- |
| `type`, `version` | `extract` and the current console version |
| `filename` | Basename with extension up to 255 UTF-16 code units. No path separators or control characters |
| `base64` | Standard padded Base64 without a data URI prefix, whitespace or line breaks. File size 1 byte to 2 MiB, JSON up to 3 MiB |
| `compare` | On replacement, pass `{id, expectedRevision}` to verify the current document revision and calculate changes. Omit on creation |

The reply contains `{ version, markdown, passages, delta? }`. The console stores neither the raw upload nor the draft. Passage preview IDs start with `preview#p`. For existing Markdown send `{type:'preview', version, markdown, compare}` to `POST /api/library/inspect`. This returns the preview and changes without echoing the entire input document.

The `delta` object counts `unchanged`, `added` and `removed` passages by exact text including headings. Moving a paragraph preserves a match. Duplicate paragraphs are counted by occurrence. Changing a heading alters all passages that include it.

## instance.apply

Show the administrator the draft and reader scope before saving the reviewed text. The example retains prior readers or restricts a new document to the administrator. It assumes the administrator can read the file and the text contains the query.

```js
const version = await instance.apply(admin, {
  type: 'saveDocument', version: draft.version, expectedRevision: current?.revision ?? null,
  id: 'travel', title: current?.title ?? 'Travel',
  markdown: draft.markdown, readers: current ? current.readers : [admin.user],
})
const result = await instance.inspect(admin, {
  type: 'search', version, query: 'travel', mode: 'hybrid', rerank: true,
})
console.log(result.passages.map(p => [p.id, p.revision]))
```

- Save with `POST /api/action` and `saveDocument` under the existing 64 KiB JSON limit. Replace using the original ID and current revision. A new or renamed title must be unique after NFKC normalization, trimming and conversion to lowercase.
- An identical title, text and reader set retain the document and library revisions. The console still audits the save and advances its snapshot version. Changing reader access alone advances the library revision. Permissions are checked before vector lookup.
- Incremental reuse occurs on subsequent vector or hybrid searches, for identical cached passages within the same tenant, document and adapter instance. Citations use the current revision and position. Change counts do not predict embedding calls. Use [host adapters](rag.md) for bulk synchronization or persistent indexes.

## Operations and errors

Each server process accepts two concurrent extractions and at most one per tenant. Each extraction has a 30-second deadline. Parser threads keep CPU work off the request loop. Accept trusted documents only. For untrusted files, isolate scanning and extraction in a restricted service. Limit proxy request sizes and disable request and response body logging.

| Error | Action |
| --- | --- |
| `NOT_CONFIGURED` | Check the parser and platform dependencies |
| `INVALID_INPUT` | Check format, encoding, text and passage sizes. Avoid macro-enabled files, empty files, missing text layers and passages over 4,000 UTF-16 code units including headings |
| `QUOTA_EXCEEDED` | Split the file. Each document supports up to 32 KiB of UTF-8 text and 128 passages, totaling at most 64 KiB after heading expansion. Tenant limits are 32 documents and 256 KiB of text |
| `REVISION_CONFLICT` | Reload the console, check version, title and ID, then recompute changes before approving |
| `TENANT_BUSY`, `ABORTED` | Wait for active parsers, check connectivity and investigate timeouts. A failed extraction preserves the saved version |
