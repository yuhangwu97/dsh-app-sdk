# Enterprise knowledge library

Use a tenant's console store for short handbooks, FAQs and operating procedures. Employee apps retrieve passages using the current caller's access. Updates affect published apps as soon as the new document is saved.

## From a file to an employee answer

1. Start the [app studio](studio.md). As an administrator, open 企业知识库 and click 新增文档.
2. [Import a trusted PDF, DOCX or XLSX](library-import.md), choose a UTF-8 `.md`, `.markdown` or `.txt` file, or paste the sample below. Use Travel as the display title and `travel` as the document ID.
3. Click 预览分段. Both passages include the Travel heading. New documents initially select only the administrator. Add the demo employee under 允许检索, or choose 企业全员 for material everyone in the tenant may read.
4. Save the document and search for `expense` under 检索调试. Look for `travel#p1`, its revision and text. Keyword search uses only saved text. Compare it with [vector and hybrid retrieval](vectors.md) to see scores and tune the server configuration.
5. Install 制度问答, select the 检索制度 step and set 检索来源 to 企业知识库. A blank instruction uses the preceding input. Preview `expense` and [publish the app](publishing.md). Open the employee page as an authorized reader and submit the same query.
6. Change 30 days to 20 days. Subsequent calls see the new revision. Removing a reader or document makes that document ineligible for the reader's next search. Paused tenants can remove material but cannot save or inspect it.

```md
# Travel

File each expense within 30 days of returning.

Attach a receipt for lodging.
```

![Enterprise library and retrieval](assets/studio-library.png)

## instance.inspect

Use a [createEnterpriseConsole](studio.md#createenterpriseconsole) instance and a verified administrator principal. The console rechecks permissions and version before returning `{ version, passages }`. Search returns at most three passages allowed for the administrator's own reader identity. There is no parameter for impersonating another member. The example below uses a fresh document ID.

```js
const markdown = '# Travel\n\nFile each expense within 30 days of returning.\n\nAttach a receipt for lodging.'
const { version } = await instance.view(admin)

const preview = await instance.inspect(admin, { type: 'preview', version, markdown })
console.log(preview.passages.map(p => p.id))

const saved = await instance.apply(admin, {
  type: 'saveDocument', version, id: 'travel', expectedRevision: null,
  title: 'Travel', markdown, readers: [admin.user],
})
const hits = await instance.inspect(admin, {
  type: 'search', version: saved, query: 'expense',
})
console.log(hits.passages.map(({ id, revision }) => ({ id, revision })))
```

| Operation | Console API | Input or result |
| --- | --- | --- |
| Read documents | `GET /api/state` | Only admin snapshots include `library.revision`, `library.documents` and `library.vectors` |
| Import a file | [POST /api/library/import](library-import.md#instanceinspect) | `{type: 'extract', version, filename, base64, compare?}` extracts text for review |
| Preview text | `POST /api/library/inspect` | `{ type: 'preview', version, markdown, compare? }` returns temporary passages with IDs starting with `preview#p` |
| Search | `POST /api/library/inspect` | `{ type: 'search', version, query, mode?, rerank? }` accepts 1–600 characters with at least one searchable word, Han character or number. Explicit `keyword`, `vector` or `hybrid` modes add `mode` and `scores` to the response |
| Create or replace | `POST /api/action` | `{ type: 'saveDocument', version, id, expectedRevision, title, markdown, readers }` |
| Remove | `POST /api/action` | `{ type: 'removeDocument', version, id, expectedRevision }` requires the current document revision |

Use an administrator Bearer session. Send JSON for POST requests with `X-Console-Tenant` matching the session. The HTTP write returns a fresh snapshot. SDK `instance.apply` returns the new console version. Audit events contain the actor, action, timestamp and document ID. Keep confidential data out of IDs.

## Edit or withdraw a document

Use the console snapshot's `version` plus the document's numeric revision as `expectedRevision`. Pass `null` on create. On `REVISION_CONFLICT`, reload and compare before writing. Rolling back a workflow does not restore previous document revisions.

```js
const current = await instance.view(admin)
const doc = current.library?.documents.find(item => item.id === 'travel')
if (doc) {
  await instance.apply(admin, {
    type: 'saveDocument', version: current.version, id: doc.id,
    expectedRevision: doc.revision, title: doc.title, readers: doc.readers,
    markdown: doc.markdown.replace('30 days', '20 days'),
  })
}
```

- Send `readers` explicitly. Use `null` for all tenant members or a nonempty array of unique active member IDs. Administrators can manage every document. Debug search and canvas previews honor their own reader permissions.
- A retrieval step with `source: 'library'` searches only the current tenant's library. An empty result in a live run takes the configured error path or raises `INSUFFICIENT_EVIDENCE`. Omitting `source` preserves host-provided preview material and live adapters. Shared templates include node configuration without documents or reader lists.
- Workflows using the library recheck its revision at access checkpoints and cannot commit stale runs after material changes. Review downstream permissions before publishing. Prior disclosures to models, plugins or external systems cannot be reversed.

## Storage and limits

Store up to 32 documents per tenant, 256 KiB of UTF-8 body text in total and 32 KiB of extracted text per document. Use 1–64 letters, digits, underscores or hyphens for IDs and up to 100 characters for display titles. Preview and save accept JSON up to 64 KiB. The browser decodes Markdown and TXT locally. The [file import endpoint](library-import.md) accepts trusted PDF and Office files up to 2 MiB before Base64 encoding.

The [Markdown search](knowledge-api.md) parser uses blank lines, headings and fenced code blocks. Include body text below headings. Each document may contain up to 128 passages of 4,000 UTF-16 code units each, including headings. Expanded passages must fit within 64 KiB in total. Break long paragraphs at blank lines or split the source into multiple documents.

The local demo discards state on shutdown. Configure [persistent tenant storage](onboarding.md) for production and protect console checkpoints and backups. Use [host knowledge adapters](rag.md) for larger collections, persistent vector indexes or external synchronization.
