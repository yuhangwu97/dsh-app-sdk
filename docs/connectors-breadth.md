# Connector breadth: GraphQL, inbound webhooks, OAuth refresh, contract tests

Adds GraphQL→tools, inbound webhooks, OAuth token refresh, pagination/idempotency and connector contract tests/sandbox. **Status (Unreleased on `main`):** library in tree, `/connectors` exports; structural/offline — no real GraphQL/OAuth/webhook/ERP provider tests; 0.13.0 release-candidate branch predates this batch.

## 1. API (`@yuhangwu97/dsh-app-sdk/connectors`)

- **GraphQL → tools** (`createGraphQLTools`/`graphqlTools`): narrow profile; `query` read-only direct; `mutation` requires host reviewer/approval; `allowRemote` loopback default; injectable `fetch` (fake fetch tests); no GraphQL schema introspection/real endpoint.
- **Inbound webhooks** (`createInboundWebhook`/`createMemoryWebhookDedupeStore`): HMAC-SHA256 signature over `<ts>.<rawBody>`; timestamp tolerance + replay protection; dedupe store (memory; TTL/maxEntries); `onEvent` callback; **no automatic model call**.
- **OAuth refresh** (`createOAuthTokenProvider`/`createMemoryOAuthTokenStore`): refresh skew, single-flight, 401 retry, token store + `onToken`; tokens never in errors; no built-in OAuth server/IdP.
- **Pagination/idempotency** (`paginate`/`createPaginator`, `idempotencyKey`): page iteration + tenant/operation/business-key derivation in `contract.ts`.
- **Contract tests/sandbox** (`runConnectorContractTests`/`assertConnectorContract`/`createConnectorSandbox`): structural/mock only; no live ERP/GraphQL/webhook calls.

## 2. Limitations

- Structural/offline: fake `fetch`/fake server tests only; not verified against real GraphQL/OAuth/webhook/ERP providers or real clients.
- GraphQL is a narrow profile (no full schema/introspection/subscription); mutations rely on host reviewer/approval; `allowRemote` defaults to loopback only.
- Inbound webhooks: no automatic model invocation; memory dedupe store is process-local; no durable webhook queue/retry; HMAC secret/verification is host-owned.
- OAuth refresh: memory store by default; no IdP/refresh-token rotation server; tokens must be host-protected; no token logging.
- Contract tests/sandbox are structural; no network/live validation; no paging guarantees from upstream.
- Tests: `test/connectors-breadth.test.mjs` (10). See also [Connectors](connectors.md) · [Connector mapping](connector-mapping.md) · [OAuth refresh] (in this doc).
