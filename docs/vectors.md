# Vector and hybrid retrieval

Use keywords for exact policy codes and product names. For paraphrases, evaluate a semantic embedding model on questions from your own users. Hybrid retrieval combines the two rankings.

## Try it offline

Save a document in the [enterprise library](library.md) and grant access to the current administrator and an employee. Under 检索调试, run the same question using 关键词, 向量 and 混合. Compare the source IDs, revisions, term matches and similarities of the first three passages. Switching modes here affects only the debug query.

Save this example as `search.mjs` and run `node search.mjs` after installing the SDK. It uses in-memory storage and makes no external calls.

```js
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import { createEnterpriseConsole } from '@yuhangwu97/dsh-app-sdk/tooling'

const tenant = 'east'
const admin = { tenant, user: 'lin' }
const instance = createEnterpriseConsole({
  tenant, store: memoryCheckpointStore(),
  vectors: { provider: 'local', mode: 'hybrid' },
})
await instance.bootstrap({
  members: [{ id: admin.user, name: 'Lin', department: 'IT', role: 'admin', active: true }],
  apps: [],
})
const version = await instance.apply(admin, {
  type: 'saveDocument', version: (await instance.view(admin)).version,
  id: 'travel', title: 'Travel', expectedRevision: null, readers: [admin.user],
  markdown: '# Travel\n\nFile each expense within 30 days of returning.\n\nAttach a receipt for lodging.',
})
for (const mode of ['keyword', 'vector', 'hybrid']) {
  const result = await instance.inspect(admin, { type: 'search', version, query: 'expense', mode })
  console.log(mode, result.scores)
}
```

The offline `term-hash-v1` adapter hashes normalized words, individual Han characters and adjacent Han pairs into 1,024 dimensions. It demonstrates cosine similarity and hybrid ranking. Results reflect term overlap and can include hash collisions. Evaluate semantic recall with a trained model.

## Debug and live behavior

| Entry point | Behavior |
| --- | --- |
| Admin `POST /api/library/inspect` or `instance.inspect` | An explicit search `mode` or `rerank: true` returns `{version, passages, mode, scores}`. Omit it for keyword search and the original `{version, passages}` result |
| Canvas and document previews | Canvas library nodes always use keywords. Passage previews only parse text |
| Published apps | A `retrieve` step with `source: 'library'` uses the server's `vectors.mode`. Omit the source to use `studio.knowledge` |
| Admin `GET /api/state` | `library.vectors` includes the provider, model, dimensions, threshold and live mode. The key and endpoint stay on the server |

The order of `scores` matches `passages`. Each `id` identifies a passage. The `matches` count measures distinct query terms found. Vector mode also reports that count for comparison and initially ranks by cosine `similarity` alone. Keyword mode returns a null similarity.

Hybrid retrieval ranks passages with at least one keyword match and passages meeting `minSimilarity` separately. Ranks start at 1. The reciprocal rank fusion (RRF) `score` sums `1 / (60 + rank)` for each list containing the passage. Use the score to compare results within one query. It does not measure confidence in an answer. Before raising the threshold, check the top three results for questions with known sources. Keyword hits can still qualify independently in hybrid mode.

## Local reranking

Enable 本地重排序 in the search panel or call `instance.inspect` with `{ type: 'search', version, query: 'travel expense', mode: 'hybrid', rerank: true }`. Compare `scores[].originalRank` with each final position. Reranking uses the first 20 readable candidates already eligible under the initial retrieval policy.

Three terms determine `rerankScore`. Initial position contributes `0.45 / (1 + (originalRank - 1) / 5)`, starting at rank 1. The fraction of distinct query terms matched contributes up to 0.35. A full phrase match adds 0.2 after NFKC normalization, lowercasing and whitespace normalization. Use this score for ordering only. The calculation runs locally without additional model calls.

The checkbox affects the current query. Configure `vectors: { provider: 'local', mode: 'hybrid', rerank: true }` for published apps. Canvas previews still use keyword search. For custom scoring models use [rerankKnowledge](retrieval.md) with a host adapter.

## LibraryVectorOptions

Create one console per tenant and pass `vectors` at the top level of `createEnterpriseConsole`. Omitting the entire object selects the local adapter and keyword mode for published runs. For a [production deployment](studio-deploy.md) using the scaffold, add a top-level `vectors` object to the protected `.studio/sessions.json`, preserve the existing identity and authorization configuration and redeploy.

| Field | Values |
| --- | --- |
| `provider` | `local` or `openai`. Local accepts only `provider`, `mode`, `rerank` and `minSimilarity` |
| `mode` | `keyword` (default), `vector` or `hybrid` |
| `rerank` | Local reranking for published applications, default `false` |
| `minSimilarity` | −1 to 1. Defaults to 0.2 locally or 0.35 remotely |
| `baseURL` | Required remotely. Trusted HTTPS base, optionally including a version path. No credentials, query or fragment |
| `apiKey`, `model` | Required remotely. Server-side Bearer credential and exact model ID. Use 1–4096 and 1–128 visible ASCII characters respectively, excluding spaces |
| `dimensions` | Required remotely, 1–4096. Validates the native output size. It does not request dimensionality reduction |
| `timeoutMs` | Optional remotely, 100–60000 ms, default 10000. The whole search shares this budget. An earlier caller timeout or cancellation takes precedence |

```js
const vectors = {
  provider: 'openai', mode: 'hybrid',
  baseURL: 'https://embedding.example.org/v1',
  apiKey: process.env.EMBEDDING_API_KEY,
  model: 'your-embedding-model', dimensions: 1536,
  minSimilarity: 0.35, timeoutMs: 10000,
}
const instance = createEnterpriseConsole({ tenant, store, vectors })
```

This Node.js example uses the host tenant, store and environment. Replace the sample endpoint, model and dimensions. In JSON configuration use actual values. Environment variable expressions are not expanded. The server posts `{model, input: string[], encoding_format: 'float'}` to `baseURL + '/embeddings'` and rejects redirects. The service must return HTTP 200 with JSON containing the same `model` and `data: [{index, embedding}]`. The adapter reorders by unique zero-based index and rejects missing entries, out-of-range indexes, wrong dimensions, nonfinite values and zero vectors. Responses are limited to 4 MiB per batch.

## createLibraryVectors

Use this factory on the server. Its `info` object is safe to show administrators. Pass `embedding` directly to [postgresKnowledge](postgres.md). First provision the schema and tenant-specific pools in the PostgreSQL guide. Keep writer credentials in the ingestion service and pass a read-only adapter to the application.

```js
import { createLibraryVectors } from '@yuhangwu97/dsh-app-sdk/tooling'
import { postgresKnowledge } from '@yuhangwu97/dsh-app-sdk/postgres'

const { embedding } = createLibraryVectors(vectors)
const ingest = postgresKnowledge({ tenant, reader, writer, embedding })
await ingest.upsert({
  tenant, id: 'travel', revision: '1', readers: ['lin'],
  markdown: 'File each expense within 30 days of returning.',
})
const knowledge = postgresKnowledge({ tenant, reader, embedding })
const host = createEnterpriseConsole({ tenant, store, studio: { knowledge } })
```

This path serves the default host source. Hosts ingest and update their own documents. The console does not synchronize its library into pgvector. With an `embedding`, the PostgreSQL adapter applies its own hybrid policy independently of the console's `mode`. Reindex after changing the model, endpoint or dimensions. The factory's low-level `rank` method assumes preauthorized chunks. Keep it behind access checks.

## Costs, access and troubleshooting

- Before enabling a remote service, approve disclosure of queries and readable passages and configure provider quotas. Embeddings can incur separate charges outside the chat model gateway ledger. Explicit vector and hybrid debug queries can call the provider even when published apps use keywords.
- The console filters by tenant and reader before embedding. It sends batches of up to 32 uncached passages, then embeds the query separately. With no readable passages, it makes no request. It rechecks access around external calls. Revoked documents cannot be retrieved from the cache. Text already sent cannot be recalled.
- Each instance caches up to 4,096 passage vectors keyed by tenant, document ID and passage content digest. Identical passages within a [replaced document](library-import.md) can reuse cached vectors. Citations retain the current revision and position. Queries are never cached. [Resuming a workflow](recovery.md) can trigger another embedding call when it rechecks retrieval. Old vectors can remain until eviction or process exit. Restarts, replicas and concurrent cold starts can increase usage. Prefer a persistent index for large collections.
- For `INVALID_INPUT`, check configuration and query terms. `MODEL_LIMIT` indicates HTTP 429. For `MODEL_UNAVAILABLE`, verify the endpoint, credentials and service availability. For `INVALID_OUTPUT`, check the response contract and size. For `ABORTED`, check cancellation and deadlines. Provider errors stop retrieval without automatic retries or keyword fallback.
