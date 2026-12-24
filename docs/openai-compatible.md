# OpenAI-compatible endpoints and recoverable SSE

Expose an app to OpenAI-style chat/response clients and stream resumable SSE. **Status (Unreleased on `main`; no version bump):** library in tree, `/gateway` exports; **subset only — not OpenAI SDK tested, not exact OpenAI parity**; no DSH runtime/network required.

## 1. OpenAI-compatible handler (`createOpenAICompatibleHandler`)

- `POST /v1/chat/completions` — non-stream JSON and SSE (`data:` chunks + `[DONE]`); function tools loop/tool messages; usage; required auth (Bearer `apiKey` or host `authenticate`), tenant binding; OpenAI-shaped errors/validation/limits.
- `POST /v1/responses` — minimal non-stream and streaming events.
- Options: `model` (HostModel, e.g. `scripted`), `run` callback, `agent` text path (no tool loop), server-side `tools` handlers, `name`/`models`, `tenant`, `apiKey`/`authenticate`, body/message/round/keepalive limits, `now`.
- Supported subset: text-only messages, function tools, SSE deltas + `[DONE]`; no files/vision/audio/hosted tools/assistants/batch, no exact OpenAI parity; not tested against the OpenAI SDK or real providers.

## 2. Recoverable SSE (`createResumableSse`, `lastEventIdOf`, `formatResumableSseEvent`)

- Monotonic event ids per tenant/stream; `Last-Event-ID` replays missed events then continues live; unknown/expired ids reset with a flag; TTL/maxEvents bounds; tenant isolation; `retry:` hint.
- In-memory/process-local only; **not wired into `/v1/app`**; integration guide in source; multi-node needs an external shared store (not provided).

## 3. Limitations

- OpenAI-compatible endpoints are a subset (text + function tools); no files/vision/audio/hosted tools/assistants/batch; no exact parity; no OpenAI SDK/real-provider tests.
- Resumable SSE is in-memory/process-local, not wired into `/v1/app`; events are lost on restart.
- Host authentication/tenant binding are structural hooks; no OAuth/OIDC server, no TLS termination.
- Tests: `test/openai-compatible.test.mjs` (10), `test/resumable-sse.test.mjs` (5). See also [HTTP](http.md) · [Gateway API](gateway-api.md) · [A2A and MCP server modes](a2a-mcp-server.md).
