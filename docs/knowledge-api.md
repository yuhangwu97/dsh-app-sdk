# Knowledge API

After [installing the Node.js SDK](node-api.md), copy the first six sections’ code into one `policy.mjs` file in order. Run `node policy.mjs`. The example uses memory and a fixed answer, so no model key is needed. For HTTP, see [check search access with two accounts](service.md).

## markdownKnowledge

`markdownKnowledge() → MarkdownKnowledge` creates an empty in-memory index. Instances are independent and data is lost at process exit. Use [PostgreSQL](postgres.md) for persistence.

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

**Access control**　Construct the `Principal` on the server from a verified session. The SDK checks that `tenant` and `user` are nonblank strings and raises `DENIED` if either is missing. Write and delete methods take no reader identity. Keep them in a trusted service that verifies write access first.

## knowledge.upsert

`knowledge.upsert(document, expectedRevision?) → void` synchronously creates or replaces a whole document. It parses the content before writing and indexes each paragraph with its headings.

| Parameter | Rule |
| --- | --- |
| `document.tenant`, `document.id` | Required strings that identify the document together |
| `document.markdown` | Required. Include at least one body paragraph. Headings alone fail |
| `document.revision` | Required new revision string. Assign a fresh value on each update |
| `document.readers` | Optional user ID array. Omit to allow the entire tenant on creation or retain current grants on update. An empty array denies all readers |
| `expectedRevision` | Omit on creation. Pass the current revision on update. Even a reader-only change needs both old and new revisions |

```js
const doc = {
  tenant: 'shop', id: 'returns', revision: 'r1',
  markdown: '# Returns\nReturn within 7 days.', readers: ['lin']
}
knowledge.upsert(doc)
knowledge.upsert({ ...doc, revision: 'r2', markdown: 'Return within 14 days.' }, 'r1')
```

The in-memory index reports both malformed input and revision conflicts as `INVALID_INPUT`. Check the fields and read the current revision from a trusted source before reconciling changes.

## knowledge.search

`await knowledge.search(query, who, limit?) → Passage[]` returns passages visible to this user in the current tenant. Supply at least one searchable term in `query`. The integer `limit` defaults to 5 and ranges from 1 to 50. Invalid terms or limits raise `INVALID_INPUT`.

```js
const hits = await knowledge.search('return', who, 3)
console.log(hits[0])
// { id: 'returns#p1', revision: 'r2', text: 'Return within 14 days.' }
console.log(await knowledge.search('return', { ...who, user: 'kai' })) // []
```

No match and no visible match both yield an empty array. Keep the passage `id` and `revision` together for citations. A paragraph number can point to different text in a new revision.

## knowledge.reload

`await knowledge.reload(ids, who) → Passage[]` reloads currently visible passages by ID. The Markdown index accepts up to 50 IDs such as `returns#p1`. Malformed IDs raise `INVALID_INPUT`. Missing and revoked passages are omitted. Match results by ID, since array positions can shift.

```js
if (knowledge.reload) {
  const current = await knowledge.reload(['returns#p1'], who)
  console.log(current[0]?.revision) // r2
}
```

`reload` is optional on `Knowledge`. Implement the same authorization as search in custom adapters. Without it, `askKnowledge` repeats the search.

## askKnowledge

`await askKnowledge(options, who) → { answer, citations }` searches first and passes the passages to an agent. This fixed reply illustrates how the agent’s output becomes a citation.

```js
const result = await askKnowledge({
  knowledge, query: 'return', question: 'How long do I have?',
  agent: { async run() { return { text: '{"answer":"14 days","citations":[1]}' } } }
}, who)
console.log(result)
// { answer: '14 days', citations: [{ id: 'returns#p1', revision: 'r2' }] }
```

- Supply `knowledge` and `agent`. A real agent’s `run(input, who, signal?)` must return JSON in `text`, with one-based source numbers. Invalid JSON raises `INVALID_OUTPUT`.
- Use `query` for retrieval and `question` for the full question. Pass `signal` to cancel. An optional `validateAnswer(candidate)` receives the answer and cited text and must explicitly return `true`. See [expense validation](answer-validation.md).
- The SDK rechecks every passage shown to the model. No visible evidence, out-of-range citations, changed sources or failed validation raise `INSUFFICIENT_EVIDENCE`. Withhold the answer and offer review.

## knowledge.remove

`knowledge.remove(tenant, id, expectedRevision) → boolean` deletes a whole document by document ID and current revision. Returns `true` on deletion or `false` if already absent. The in-memory index raises `INVALID_INPUT` on a stale revision.

```js
console.log(knowledge.remove('shop', 'returns', 'r2')) // true
```

## textKnowledge

`textKnowledge(docs) → Knowledge` provides search over pre-split passages. Supply `tenant`, passage `id`, `revision` and `text` for each entry. Optionally restrict visibility with `readers`. It splits queries at whitespace and matches case-insensitive substrings. The adapter retains the array, so use trusted, stable data.

```js
const faq = textKnowledge([{
  tenant: 'shop', id: 'hours', revision: 'v1', text: 'Open at 9.', readers: ['lin']
}])
console.log(await faq.search('open', who))
```

## syncKnowledge

`await syncKnowledge(index, options, checkWrite?) → SyncReport` reconciles repeated imports from a stable source. Reuse the imports above with a separate index.

```js
const synced = markdownKnowledge()
const batch = {
  tenant: 'shop', source: 'wiki',
  changes: [{ op: 'upsert', id: 'hours', markdown: 'Open at 9.', readers: ['lin'] }]
}
const preview = await syncKnowledge(synced, { ...batch, dryRun: true })
console.log(preview.created) // 1
```

- Use a built-in sync-capable index. The host sets `tenant` and a stable `source` (default `default`). Each batch accepts up to 100 changes with unique IDs. Taking over another source’s document or a manually created revision raises `DENIED`.
- `dryRun` defaults to `false`. Omit the preview flag after review to write. The SDK issues revisions and returns counts for `created`, `updated`, `unchanged`, `removed` plus per-item `results`. Only unchanged items have revisions in a preview. Pass the last saved revision as `expectedRevision` for changes or removals.
- Each document commits separately. An optional async `checkWrite` can throw to revoke permission. With `reportPartial` off by default, revision conflicts raise `INVALID_INPUT`. Enable it for `REVISION_CONFLICT` and a `completed` prefix on a write race. Preflight conflicts have no prefix. See [incremental sync](sync.md).

## documentToMarkdown

`await documentToMarkdown({ filename, data }) → string` extracts text without writing. For these last two sections, [install the parser dependencies](documents.md) and prepare a trusted `policy.docx`.

```js
import { readFile } from 'node:fs/promises'
const file = { filename: 'policy.docx', data: await readFile('./policy.docx') }
const markdown = await documentToMarkdown(file)
```

`filename` only selects the PDF, DOCX or XLSX parser. Supply the bytes as a `Uint8Array` of up to 10 MiB. Missing parser dependencies raise `NOT_CONFIGURED`. Empty, unsupported or oversized inputs raise `INVALID_INPUT`. PDFs need a text layer. Isolate and limit resources for external uploads.

## importDocument

`await importDocument(knowledge, file, expectedRevision?) → void` calls `upsert` once after extraction, using the store’s revision and reader rules. Include a trusted tenant, document ID and new revision alongside `filename` and `data`.

```js
await importDocument(knowledge, {
  ...file, tenant: 'shop', id: 'policy', revision: 'r1', readers: ['lin']
})
```

Use direct import for trusted files. When prior review is required, pass the approved `markdown` from the previous section to `knowledge.upsert` to avoid parsing the file twice.
