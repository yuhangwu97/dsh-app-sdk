A support rep asks how many days remain to return order A42. Dify holds the policy and the order service holds the delivery date. What happens if the rep loses access to the policy while waiting for the answer? Follow one request through retrieval, authorization and citation checks.

## Separate the search term from the question

The [returns integration](../../examples/integrations.mjs) verifies the session and selects the knowledge base for that tenant. A single call carries two different inputs.

```js
const result = await gateway.ask(
  session,
  'returns',
  'How many days remain for order A42?',
)
```

The retrieval service receives just `returns`. The model sees the specific question and permitted passages. A separately authorized order tool reports that delivery took place three days ago. Its output schema keeps the address out of the model request. A calculator plugin subtracts three from the seven-day window, leaving four days.

The existing platform continues to ingest, split and rank documents. The SDK reads its index through an adapter. Go and Python services can use their application sessions to call the same gateway.

## Connect an existing dataset

Run this function in the Node.js host. Supply trusted configuration and an `acl` object that checks current permissions. Use the returned adapter as the tenant's `knowledge` setting. Each instance binds one tenant to one dataset.

```js
import { difyKnowledge, ragflowKnowledge } from '@yuhangwu97/dsh-app-sdk/knowledge'

function connectPolicy(config, acl) {
  const { provider, tenant, baseURL, apiKey, datasetId } = config
  if (provider !== 'dify' && provider !== 'ragflow') {
    throw new Error('Unsupported provider')
  }
  const connect = provider === 'dify' ? difyKnowledge : ragflowKnowledge
  return connect({
    tenant, baseURL, apiKey, datasetId,
    authorize: who => acl.canSearch(who, datasetId),
    allowDocument: (who, id) => acl.canRead(who, datasetId, id),
  })
}
```

The host selects the URL, credential and dataset. Set `baseURL` to the service root, including any proxy prefix. The SDK appends the API path.

| Setting | Dify internal knowledge base | RAGFlow |
| --- | --- | --- |
| Path | `/v1/datasets/{datasetId}/retrieve` | `/api/v1/retrieval` |
| Candidates | Saved retrieval settings | First page of one dataset, with `page_size` set to the requested limit |
| Text | `segment.content` plus a nonblank `answer` on a new line | Matching dataset's `chunk.content`, ignoring highlights |

The adapter calls `authorize` before querying and again before returning results. In between, `allowDocument` checks each raw document ID once per search, even if several chunks come from that document. Omit it only if every authorized reader may see the entire dataset.

**Why did a limit of five yield one passage?** Suppose the provider returned five candidates and four belonged to restricted documents. The adapter keeps the remaining one in rank order and fetches no additional page. The host receives candidates before filtering, so scope its upstream credentials to the datasets it needs.

## Trace a citation back to the text

In the [local scenario](../../test/integrations.test.mjs), the Dify fixture returns a staff-only document followed by a public return policy. The model receives just the latter, numbered `1` for this request. The host maps that number to a source.

```json
{
  "id": "dify:handbook:returns#window",
  "revision": "sha256:8be12113c6872165cd0cfbd6dcd2e399301262db6de748d0aa0319f976fbd2f6"
}
```

Here `handbook` is the dataset, `returns` the document and `window` the passage. Both adapters hash the final passage text with SHA-256. Changing only the similarity score leaves `revision` unchanged. Editing the policy from seven to ten days changes the hash even if the passage ID stays the same. Use `ragDocumentId(id)` to decode the upstream document ID and check access again before opening the original.

The [answer code](../../src/knowledge/answer.ts) rechecks **every passage the model received**, since even uncited text can influence the draft. If any original passage lacks a current match on all three fields, `id`, `revision` and `text`, the SDK raises `INSUFFICIENT_EVIDENCE`. In the example, revoking document access during the order lookup also stops the next model turn. Prior disclosures to the model cannot be undone.

### Reduce repeat searches in an internal service

For an in-house index, implement the [Knowledge interface](../../src/contracts/knowledge.ts). Return authorized `{ id, revision, text }` rows from `search(query, who, limit)`. Use stable passage IDs and update the revision whenever the text changes.

Ranking changes can push an unchanged source out of the result set. Implement `reload(ids, who)` to look up those exact passages and check current permissions. Without it, the SDK repeats the query. Both built-in remote adapters repeat retrieval, so include verification requests in latency and quota estimates.

## Reproduce the checks locally

From the repository root, use Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+) and run the following without model credentials or customer data.

```sh
npm ci --ignore-scripts
npm run build
node --test test/rag.test.mjs test/integrations.test.mjs
```

Look for three outcomes. The normal path returns four days and a citation. A dataset denial yields `DENIED` before the provider receives a request. Changing or withdrawing the policy during generation prevents delivery of a stale draft.

These checks use local HTTP fixtures. The combined scenario runs DSH, an in-memory MCP connection, a calculator plugin and a scripted model. Separate contract tests cover RAGFlow.

To check your own service, follow the [deployment guide](../../docs/rag.md) to set `DSH_RAG_*` on the server. Supply an approved query and the expected **raw document ID**, then run `npm run test:rag:live`. This checks one retrieval with a synthetic identity. Before enabling answers, repeat the allowed, denied, revoked and edited cases with real application sessions.
