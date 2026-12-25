# Edge/serverless handlers

Web Fetch `Request → Response` handlers for Edge/serverless runtimes (Vercel Edge, Cloudflare Workers, Deno, Bun, Next). **Status (Unreleased on `main`):** library in tree, `/gateway` exports; subset API; **no platform adapters/Durable Objects/KV/R2**; 0.13.0 release-candidate branch predates this batch.

## 1. API (`@yuhangwu97/dsh-app-sdk/gateway`)

- `createEdgeHandler`/`createFetchHandler`/`createServerlessHandler`/`createVercelEdgeHandler`/`createCloudflareWorker`/`createDenoHandler`/`createBunHandler`: `Request → Response` Web Fetch; routes `/v1/app`, `/v1/ask`, `/v1/chat`, `/v1/run` subset; JSON + SSE `ReadableStream` (status/progress/heartbeat/response/error events).
- Auth: Bearer/`apiKey`/`authenticate`/tenant; `allowAnonymous` opt-in; body limits; 404/405; 26-code error JSON; CORS.
- No Node-only imports in `edge.ts`; app/agent passed must be edge-compatible (no Node stores/pg/fs/DSH plugins).

## 2. Deploy notes

- Cloudflare Workers / Vercel Edge / Deno / Bun / Next: bundle the handler; set auth/tenant env/secret; bind an edge-compatible app/agent (in-memory/stateless or your own remote stores). No Durable Objects/KV/R2 bindings or platform adapters are provided.

## 3. Limitations

- Subset only: no sync/team/search/inbox/tasks/conversations/health, no OpenAI-compatible/A2A/MCP endpoints on edge handlers.
- App/agent must be edge-compatible: no Node stores/PostgreSQL/fs/DSH plugins; host owns persistence via remote calls.
- Auth is transport-level only (no OAuth/JWT verification flow, rate limit, audit, CSRF or request IDs built in).
- SSE has no event IDs/resume/compression; streaming is single response.
- No platform adapters/Durable Objects/KV/R2; no real platform deploy tests (offline structural tests only).
- Tests: `test/edge-serverless.test.mjs` (11). See also [HTTP](http.md) · [OpenAI-compatible endpoints](openai-compatible.md) · [A2A and MCP server modes](a2a-mcp-server.md).
