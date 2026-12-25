# Client/UI SDK: approval cards, streaming chat and Next/RSC helpers

Structural UI helpers and streaming chat state for React/Vue/Next clients. **Status (Unreleased on `main`):** library in tree, `/gateway`/`/client` exports; root exports stay 18; **no real React/Vue/Next runtimes in tests — structural fakes only**; 0.13.0 release-candidate branch predates this batch.

## 1. API (`@yuhangwu97/dsh-app-sdk/gateway` / `/client`)

- **Cards** (`ui-kit.ts`): `renderApprovalCard`/`ApprovalCard`, `renderToolCall`/`ToolCallCard`, `renderCitations`/`Citations`, `renderArtifact`/`Artifact`/`renderArtifacts`, `summarizeToolInput`; markdown rendered as plain text (no HTML); safe `http(s)` links only; redaction is best-effort (not DLP).
- **Streaming chat** (`ui-stream.ts`): `createStreamingChat` (deltas, tool events, cancel, error; opt-in reconnect with `Last-Event-ID`), `parseUiSse`/`parseUiNdjson`, `createReactStreamingChat`/`createVueStreamingChat`; `useDshStreamingChat` in React/Vue bindings.
- **Next/RSC** (`next.ts`): `createNextProxyHandler` (App Router SSE proxy forwarding Bearer/`Last-Event-ID`; does not forward cookies; copies limited headers), `createReactServerUi` (RSC-safe display-only).
- React/Vue bindings (`react.ts`/`vue.ts`) return `ApprovalCard`/`ToolCallCard`/`Citations`/`Artifacts`/`useDshStreamingChat`.

## 2. Limitations

- No real React/Vue/Next runtimes in tests (structural fakes); host must verify in its own app/framework versions.
- Markdown is plain text (no HTML rendering); redaction is best-effort secret-key/pattern based, not a DLP or PII guarantee; only safe `http(s)` links are emitted.
- Reconnect is opt-in and host-controlled; no automatic retry/reconnect guarantees; Next proxy does not forward cookies and copies limited headers; RSC UI is display-only (no interactive client state).
- No built-in design system/CSS/assets; no server-side session store.
- Tests: `test/client-ui-sdk.test.mjs` (10). See also [HTTP](http.md) · [Gateway API](gateway-api.md) · [OpenAI-compatible endpoints](openai-compatible.md).
