# A2A and MCP server modes

Serve agents/apps to other agents over structural A2A and MCP protocols. **Status (Unreleased on `main`; no version bump):** library in tree, `/gateway` exports; structural protocol shapes — **not full A2A spec compliance and not tested against real A2A/MCP clients**; no DSH runtime/network required.

## 1. A2A server (`createA2AServer`)

- Agent Card at `/.well-known/agent-card.json` (name/version/skills/capabilities; structural).
- `POST /a2a` JSON-RPC: `message/send`, `message/stream` (SSE events: status-update/artifact-update), `tasks/get`, `tasks/cancel`.
- Structural push-notification config; tasks are owner-scoped and tenant-scoped; auth via host `authenticate`/Bearer; injectable `run`/`createAgent`/HostModel.
- Limitations: A2A-shaped structural only — not full spec compliance, no real client interop tests, no push delivery/retries, no DSH runtime/network; auth/tenant/owner checks are structural host hooks.

## 2. MCP server mode (`createMcpServer`)

- JSON-RPC: `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`; HTTP handler + optional stdio (`listen`).
- Exposes SDK `tools` (schemas from compiled parameter maps) and optional `agents` as tools (`{ input: string }`).
- Auth/tenant/authorize/approve host hooks; approval-gated writes are **never bypassed** — a missing approval returns MCP `isError: true` with `NOT_CONFIGURED` (never executes).
- Tools only: no resources, prompts, sampling or roots; no new dependencies and no `@modelcontextprotocol/server` runtime dependency; structural protocol shape.

## 3. Limitations

- Structural A2A/MCP protocol shapes; not full A2A spec compliance; not verified against real A2A/MCP clients or SDKs.
- No persistent task store/queue, no push notification delivery, no multi-agent federation; auth/tenant/owner/approve are host hooks.
- No DSH runtime and no network calls in server mode by default; stdio is optional.
- Tests: `test/a2a-mcp-server.test.mjs` (10 tests). See also [HTTP](http.md) · [Gateway API](gateway-api.md) · [MCP tools](mcp.md).
