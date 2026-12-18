Two tenants store internal handbooks under the same document ID, `manual`, inside a shared PostgreSQL instance. One worker serves a hybrid search for a support rep while another embeds a revised policy. A single omitted `WHERE tenant = $1` or a miswired connection pool is enough to leak another tenant's paragraph into a model prompt. Rather than hoping every query remembers the predicate, `dsh-app-sdk` enforces tenant and purpose boundaries inside PostgreSQL itself.

## Why application-layer `WHERE tenant_id = $1` eventually fails

Application-level tenant filtering rarely breaks on the happy path. It breaks during routine evolution: an ORM refactor, an ad-hoc diagnostic query, a shared read pool reused across tenants, or `SET ROLE` multiplexing that leaks state when a connection returns to the pool.

Standard `ENABLE ROW LEVEL SECURITY` is not enough on its own. By default, PostgreSQL lets the **table owner** bypass RLS policies, and any role with `SUPERUSER` or `BYPASSRLS` skips policies altogether. If an application boots with the schema-owner credentials, row security silently does nothing.

The [PostgreSQL schema](../../src/knowledge/adapters/postgres-schema.ts) closes those gaps with three layers:

1. **Private schema and binding table**: All tables live under `dsh_app` with `REVOKE ALL ON SCHEMA dsh_app FROM PUBLIC`. `dsh_app.bindings` maps each database `login` to one `tenant` and one `purpose` (`'read'`, `'ingest'`, or `'workflow'`). Its `own_binding` policy requires `login = session_user AND session_user = current_user`, ruling out single-login `SET ROLE` pooling.
2. **Forced row-level security**: Both `dsh_app.passages` and `dsh_app.checkpoints` enable **and** force RLS (`FORCE ROW LEVEL SECURITY`), so even the table owner cannot silently bypass policies.
3. **Purpose-split unprivileged logins**: Each tenant gets three dedicated logins (`school_read`, `school_ingest`, `school_workflow`) with minimal table grants (`SELECT` for reads, `SELECT/INSERT/DELETE` for ingestion, `SELECT/INSERT/UPDATE` for workflow checkpoints).

```sql
ALTER TABLE dsh_app.passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE dsh_app.passages FORCE ROW LEVEL SECURITY;

CREATE POLICY read_passages ON dsh_app.passages FOR SELECT USING (
  tenant = (SELECT tenant FROM dsh_app.bindings
            WHERE login = session_user AND purpose = 'read')
  AND nullif(current_setting('dsh_app.reader', true), '') IS NOT NULL
  AND (readers IS NULL OR current_setting('dsh_app.reader', true) = ANY(readers))
);

CREATE POLICY ingest_passages ON dsh_app.passages FOR ALL USING (
  tenant = (SELECT tenant FROM dsh_app.bindings
            WHERE login = session_user AND purpose = 'ingest')
) WITH CHECK (
  tenant = (SELECT tenant FROM dsh_app.bindings
            WHERE login = session_user AND purpose = 'ingest')
);
```

Before running a search, the [PostgreSQL adapter](../../src/knowledge/adapters/postgres.ts) sets the reader identity with `set_config('dsh_app.reader', $1, true)` inside a `BEGIN READ ONLY` transaction. Passing `true` scopes the setting to that transaction only: when the connection returns to the pool, the previous reader disappears automatically. If raw SQL forgets to set `dsh_app.reader`, `nullif(...) IS NOT NULL` evaluates to false and returns zero rows.

### Runtime role verification on every transaction

Table policies cannot stop a misconfigured deployment that hands a `SUPERUSER` or `BYPASSRLS` connection string to the application. To catch that at runtime, `transaction()` verifies the connected role against `pg_catalog.pg_roles` at the start of every transaction:

```sql
SELECT 1
FROM dsh_app.bindings b
JOIN pg_catalog.pg_roles r ON r.rolname = b.login
WHERE b.login = session_user
  AND current_user = session_user
  AND NOT r.rolsuper
  AND NOT r.rolbypassrls
  AND b.tenant = $1
  AND b.purpose = $2
```

If this query does not return exactly one row—whether due to a privileged role, a foreign tenant's pool, or passing an `ingest` pool into `reader`—the adapter throws `DENIED` and rolls back before running SQL or sending text to an embedding provider.

Know the exact trust boundary: **the database login isolates tenants and purposes, while the host authenticates readers within a tenant**. Anyone holding a tenant's `read` credentials can choose any `dsh_app.reader` inside that tenant, so keep database credentials and raw SQL strictly server-side and out of user or model inputs. See the [PostgreSQL integration suite](../../test/integration/postgres.test.mjs) for tests covering reused pools, raw SQL attempts, and misconfigured roles.

## Atomic passage replacement without holding locks during inference

Splitting a Markdown document produces multiple `ordinal` rows in `dsh_app.passages`. Updating that document creates two conflicting constraints: readers must never observe a torn mix of old and new chunks, yet embedding those chunks over HTTP or local ONNX inference can take hundreds of milliseconds—far too long to hold an open database transaction or row locks.

`upsert()` in [`postgres.ts`](../../src/knowledge/adapters/postgres.ts) separates the write into three phases:

1. **Preflight check (when `embedding` is configured)**: Runs a short `ingest` transaction to verify the binding and confirm that `ordinal = 1` matches `expectedRevision`. A stale writer fails with `DocumentRevisionConflict` before private text ever leaves the host for an embedding service.
2. **Out-of-transaction inference**: Embeds each chunk outside any database transaction, calling `checkWrite()` before each chunk so a revoked session or grant aborts promptly.
3. **Advisory-locked atomic swap**: Opens the write transaction and acquires a transaction-scoped advisory lock keyed on tenant and document ID:

```sql
SELECT pg_advisory_xact_lock(hashtextextended($1, 0));
-- $1 = JSON.stringify([tenant, documentId])
```

An advisory lock solves a subtle race that `SELECT ... FOR UPDATE` misses: **on initial document creation, no row exists yet to lock**. Once locked, the transaction re-reads `ordinal = 1` to verify `expectedRevision`, deletes all existing passages for `(tenant, document)`, inserts the new chunks in order, and invokes `checkWrite()` once more before `COMMIT`.

The trade-off is deliberate: **discard completed embedding work on a write race rather than hold database locks across external network calls**. If two writers update the same document concurrently, the first wins and the second receives `DocumentRevisionConflict` on the locked recheck, leaving table state atomic.

## Han bigram tokenization, pgvector RRF hybrid search, and optional postings

Chinese lexical search often drags in external tokenizers or dictionary synchronization between app servers and database extensions. [Chunking and tokenization](../../src/knowledge/chunking.ts) uses a deterministic, dictionary-free approach: `keywords(text, indexing)` applies `NFKC` normalization and lowercasing, isolates contiguous Han runs (`\p{Script=Han}+`), and emits overlapping Han bigrams (`退货期限` becomes `退货`, `货期`, `期限`), plus single characters when indexing or handling explicit one-character queries.

When an `embedding` model is supplied, `search()` evaluates both lexical hits and exact pgvector cosine similarity over the RLS-visible rows, combining both rankings with Reciprocal Rank Fusion (`k = 60`):

```sql
WITH visible AS MATERIALIZED (
  SELECT document, ordinal, revision, body,
    (SELECT count(*) FROM unnest(terms) term WHERE term = ANY($2::text[])) AS hits,
    CASE WHEN model = $3 AND public.vector_dims(embedding) = $4
      THEN 1 - (embedding OPERATOR(public.<=>) $5::public.vector)
    END AS similarity
  FROM dsh_app.passages
  WHERE tenant = $1
), ranks AS (
  SELECT *,
    CASE WHEN hits > 0
      THEN row_number() OVER (ORDER BY hits DESC, document COLLATE "C", ordinal)
    END AS lexical,
    CASE WHEN similarity >= $6
      THEN row_number() OVER (ORDER BY similarity DESC NULLS LAST, document COLLATE "C", ordinal)
    END AS semantic
  FROM visible
)
SELECT document, ordinal, revision, body
FROM ranks
WHERE lexical IS NOT NULL OR semantic IS NOT NULL
ORDER BY coalesce(1.0 / (60 + lexical), 0) + coalesce(1.0 / (60 + semantic), 0) DESC,
         document COLLATE "C", ordinal
LIMIT $7;
```

Three engineering details keep ranking safe and predictable:

- **Strict embedding-space isolation**: `model = $3 AND public.vector_dims(embedding) = $4` ensures vectors from different model revisions, preprocessing recipes, or dimensions are never compared.
- **Deterministic tie-breaking**: Both intermediate ranks and final RRF scores break ties by `document COLLATE "C", ordinal`.
- **Post-rerank visibility recheck**: If a `rerank(query, candidates)` callback is configured, it scores at most `max(20, limit)` (capped at 50) visible candidates. Before returning the reranked list, the adapter calls `reload()` to verify each passage still matches its `id`, `revision`, and `text` under current permissions, dropping anything revoked while the reranker ran.

### Optional `passage_terms` hash index and the 128-row fallback

For large tenants with selective keyword queries (course codes, ticket numbers, rare phrases), `postgresKeywordIndex` provides an opt-in offline migration documented in [keyword indexing](../../docs/knowledge-scale.md). Run inside a single administrator transaction, it takes `LOCK TABLE dsh_app.passages IN SHARE ROW EXCLUSIVE MODE`, asserts `NOT pg_catalog.row_security_active('dsh_app.passages'::regclass)` so backfill cannot miss filtered rows, and creates `dsh_app.passage_terms(tenant, term_hash uuid, document, ordinal)` keyed by `md5(term)::uuid`. Fixed-size UUID keys support arbitrarily long tokens, `FORCE ROW LEVEL SECURITY` protects the auxiliary table via per-key `EXISTS (... OFFSET 0)` checks against `passages`, and a `SECURITY INVOKER` trigger (`refresh_passage_terms`) maintains postings inside the write transaction.

With `keywordIndex: true`, the lexical query avoids the classic inverted-index trap on high-frequency terms. Inside `WITH hits AS MATERIALIZED`, it reads at most **129** visible postings:

- Up to 128 postings: fetches matching passages by primary key via `CROSS JOIN LATERAL (... OFFSET 0)`.
- On the 129th posting: switches to an exact scan of `dsh_app.passages` within the same statement snapshot—never truncating candidates.
- Final scoring always checks the original `terms && $2::text[]`, so a hash collision can only read an extra candidate row and can never fabricate a match or alter scores.

## Benchmark numbers and scaling boundaries: exact scan vs. ANN

The measurements below come from [load and recovery checks](../../docs/production-checks.md) and the [100k recovery measurements](../../docs/validation/2026-12-16-recovery.json), captured on a local containerized PostgreSQL 16.16 instance. Each scale point ran 150 serial paired queries (50 rare course codes, 50 shared reference codes, 50 common Chinese terms) plus a 16-prompt synthetic quality suite (12 positive, 4 negative). Both paths returned identical rankings at every scale, with 91.67% Recall@5, 100% empty accuracy on negatives, and 0 forbidden hits.

| Tenant passages | Extra `passage_terms` size | Rare P50 (scan → index) | Common P50 (scan → index) | Mixed P95 (scan → index) |
| --- | --- | --- | --- | --- |
| 10,000 | 51.3 MiB | 8.91 → 3.82 ms | 23.03 → 23.71 ms | 37.80 → 34.24 ms |
| 30,000 | 154.9 MiB | 17.02 → 2.67 ms | 51.39 → 52.17 ms | 53.97 → 55.22 ms |
| 100,000 | 518.7 MiB | 62.45 → 25.60 ms | 233.23 → 237.06 ms | 335.19 → 316.76 ms |

The numbers make the scaling trade-offs concrete:

- **Big win on selective lookups, slight tax on common terms**: At 100,000 passages (2,999,907 postings, ~33.7 s backfill), rare-code P50 drops by nearly 60%. Common terms pay the cost of reading 129 postings before falling back to a full scan, plus ~519 MiB of storage and write-time trigger overhead. Benchmark your own term distribution before enabling the flag.
- **Why no HNSW or IVFFlat ANN index by default**: Under per-document ACLs (`readers` arrays) and forced RLS, approximate nearest-neighbor indexes suffer severe post-filter recall loss whenever top global neighbors are unreadable by the caller. Scanning visible rows with exact cosine distance preserves deterministic recall and strict access control without tuning probe parameters.
- **Where the boundary sits**: `passage_terms` accelerates lexical-only search (`!embedding`). Hybrid vector search still scans visible rows for the tenant. Tens of thousands of passages per tenant fit comfortably when paired with sized connection pools and per-tenant concurrency limits (see [load checks](../../docs/production-checks.md) for pool-vs-429 behavior). Once a single tenant grows well past 100k passages under heavy concurrent hybrid search, plan for ACL-partitioned indexes or a dedicated search backend behind the `Knowledge` interface.

## Reproduce locally on a disposable instance

Point a disposable local PostgreSQL instance with pgvector (never an application database) at `DSH_TEST_POSTGRES_PORT` and `DSH_TEST_POSTGRES_PASSWORD` as described in [local evaluation](../../docs/postgres.md#local-evaluation), then run the integration tests and [knowledge benchmark](../../scripts/benchmark-knowledge.mjs):

```sh
npm run build
npm run test:postgres
node --test test/integration/scale-postgres.test.mjs
DSH_BENCH_PASSAGES=30000 node scripts/benchmark-knowledge.mjs
```

Beyond latency percentiles, inspect the `EXPLAIN (ANALYZE, FORMAT JSON)` plan summary captured under the restricted `read` role: confirm rare-code lookups hit `passage_terms_pkey` and `passages_pkey` with zero sequential scans of `passages`, then measure write overhead on a copy of your own corpus. Full role-provisioning SQL and pool setup live in the [PostgreSQL guide](../../docs/postgres.md).
