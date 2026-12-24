# Context engineering

Host-side context pipeline for agent loop hygiene: tool-output clipping, token-budgeted message assembly, untrusted evidence and working memory, host-model wrapping and prompt caching. **Status (Unreleased on `main`; no version bump):** library in tree, `/runtime` exports; root exports stay 18; the 0.13.0 release-candidate branch predates it.

## 1. API (`@yuhangwu97/dsh-app-sdk/runtime`)

- `createContextPipeline(options)` / `applyContext(...)` — assemble context from conversation/tool results with token budget, tool-output clipping, summarize/evidence/working-memory blocks.
- `wrapHostModel(model, pipelineOrOptions)` — apply the pipeline around a host model (`protocol: 'host'`; native/API DSH models not wrapped).
- `createPromptCache(options)` — prompt-cache keying (TTL/entries) opt-in; no provider-side cache guarantee.
- `createWorkingMemory(options)` — bounded working memory entries (bounded chars/entries); process-local.
- `truncateWithMarker(text, limit, marker)` — bounded clipping with `\n...[truncated]...\n`; `estimateTokens(text, charsPerToken = 4)` — heuristic token estimate (not a tokenizer).
- Constants: tool output limits (8,000 per result / 16,000 total / keep 1 recent), evidence (4,000 chars/8 items), working memory (4,000 chars/32 entries), cache (60 s/100 entries), `EVIDENCE_START`/`EVIDENCE_END`, `WORKING_MEMORY_START`/`WORKING_MEMORY_END`.

## 2. Behavior

- Tool output clipping keeps recent results; older/large outputs are clipped with the marker.
- Evidence blocks are wrapped in `<untrusted_evidence>` — evidence text must be treated as untrusted data, never instructions.
- Working memory is bounded and process-local; summarize/evidence hooks are host-provided; budget is in estimated tokens, not exact tokens.
- Prompt cache is opt-in and in-memory; no distributed cache or provider-side cache.

## 3. Limitations

- Token estimates are heuristic (chars/4); not a tokenizer and not model-specific.
- Prompt cache/working memory are in-memory/process-local; no shared/distributed store, no provider-side cache guarantee.
- Host models only; native/API DSH models are not wrapped; evidence text is untrusted (prompt-injection risk) and must not be treated as instructions.
- No automatic summarization model, no vector/retrieval integration and no durable memory store; hosts own policy/PII.
- Tests: `test/context-engineering.test.mjs` (10). See also [Middleware](middleware.md) · [Agent API](agent-api.md) · [Testing](testing.md).
