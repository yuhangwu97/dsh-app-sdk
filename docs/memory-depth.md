# Memory depth: PostgreSQL, semantic/hybrid retrieval and compression

Extends the native memory pack with shared PostgreSQL storage, opt-in semantic/hybrid search and bounded depth controls. **Status (Unreleased on `main`):** library in tree; `docs/memory.md` / `capabilities` memory pack unchanged defaults; 0.13.0 release-candidate branch predates this batch.

## 1. API (`@yuhangwu97/dsh-app-sdk/capabilities`)

- `createPostgresCapabilityMemoryStore(pool, { schema?, table?, lockTimeoutMs? })` + `postgresCapabilityMemoryStoreSchema` — structural Postgres pool (no `pg` dependency), tenant/user scope table, CAS, list/pending, errors (`TENANT_BUSY`/`RUNTIME_FAILED`); raw memory content is never echoed in errors. No raw args/secrets stored; host owns retention/PII.
- `createSemanticMemoryStore(store, { embed, rerank?, ... })` — injectable `embed`/`rerank`; hybrid opt-in cosine + lexical normalization; vectors are not exposed; fail-closed on missing/invalid embedding/rerank. No built-in embedding model/network.
- `createMemoryDepthStore(...)` / `createCompressedMemory(...)` — TTL/prune/maxRecords/authorize ACL/compress; clock alignment; host hooks own PII/retention. Compress is host-injected (no built-in summarizer model).
- **DSH write-plugin gap:** `dshPluginProvider` does **not** set intrinsic `requiresApproval`; hosts must add policy approval + reviewer for write plugins (see [Capabilities](capabilities.md)); offline fake-plugin test only.

## 2. Limitations

- No Postgres `pg` dependency; structural pool passed by host; no migrations beyond the exported schema; no cross-process memory compression lock.
- Semantic search requires a host `embed`; no built-in embedding/rerank model or network call; cosine/hybrid are host-driven and opt-in; lexical fallback available.
- ACL/authorize/compress/TTL/prune are host hooks; no PII/secret guarantees; file/memory stores remain process-local.
- DSH write-plugin intrinsic approval is not set by `dshPluginProvider` — hosts must classify via policy approval + `approval.reviewer`.
- Tests: `test/capability-memory-depth.test.mjs` (10). See also [Capabilities](capabilities.md) · [Memory](memory.md) · [PostgreSQL](postgres.md).
