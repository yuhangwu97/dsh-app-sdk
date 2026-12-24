# Agent, prompt and workflow definitions + registry

Declarative prompts, agents and workflows plus a versioned registry with canary and rollback. **Status (Unreleased on `main`; no version bump):** library in tree, `/runtime` exports; root exports stay 18; the 0.13.0 release-candidate branch predates this batch.

## 1. Prompts (`definePrompt`/`renderPrompt`/`renderPromptMessages`)

- Template syntax is **`{{var}}` and `{{>partial}}` only** — no JS, conditionals or loops. Declared variables; missing/unknown variable or partial → `INVALID_INPUT`.
- Bounds: template 32 KiB, output 64 KiB, partial depth 8; default version `1.0.0`.
- `renderPrompt` joins messages with blank lines; `renderPromptMessages` returns `{role, content}[]`.
- Loaders: `loadPromptFile` / `loadDefinitionFile` (YAML/JSON ≤256 KiB; `yaml` dep; aliases disabled; no symlinks/`..`/absolute; unknown keys/secrets → `INVALID_INPUT`).

## 2. Agents (`defineAgent`/`createAgentFromDefinition`)

- Exactly one of `instructions` / `instructionsPath` / `prompt` (prompt object or name reference). `model` is a string or **HostModel only** — no API keys/providers/secrets in definitions.
- `tools` are name references; `approvals` is descriptor metadata (host metadata; no approval semantics); tenant regex; bounded metadata JSON with secret-key rejection.
- `createAgentFromDefinition(definition, { model?, tools?, tenant?, instructions?, prompt?, prompts?, variables? })` → `AgentOptions` (+ name/version/tenant/approvals/metadata extras) for `createAgent`; fails closed on missing model, missing/unknown tool refs, unresolved prompt/prompt name, unresolved `instructionsPath` (host must pass `instructions`; only `loadDefinitionFile` resolves relative `instructionsPath`), tenant mismatch. No fs/DSH/network; it does not call `createAgent` itself.
- Loaders: `loadAgentFile` / `loadDefinitionFile` (relative `instructionsPath` ≤64 KiB inside the definition dir; no symlinks/`..`/absolute).

## 3. Workflows (`defineWorkflow`/`workflowDescriptor`)

- Structural steps `{ id, agent | prompt | tool (exactly one), input?, output? }`; `workflowDescriptor` returns a clone; **no execution** (a descriptor only).

## 4. Registry (`createDefinitionRegistry`/`createAgentRegistry`/`createPromptRegistry`, `resolveAgent`)

- Unified registry: `publish(definition, { version?, expectedRevision?, stable?, canary?, percent?, tenant? })` / `register`; `get(name, version?, { tenant? })` (stable default); `list({ tenant? })`; `rollback(name, version, { tenant? })`; `remove`; `setCanary(name, { canary, percent?, byTenant?, tenant? })`; `canaryFor(name, { tenant?, key? })` → `{ name, version, definition, canary, stable, canaryVersion? }`; `state()`; standalone `resolveAgent(registry, name, { tenant, version?, key? })`.
- Version/CAS: per-version revision starts at 1; updating an existing version requires matching `expectedRevision` else `REVISION_CONFLICT` (missing/stale; nonzero expected for a new version conflicts; 0 allowed to create); first version is stable; `stable: true` promotes; `canary: true` sets canary (percent default 100); rollback sets stable + clears canary.
- Canary: deterministic `sha256(name, tenant, key)` bucket `< percent`; percent 0 = stable / 100 = canary; `byTenant(tenant)` overrides percent (**memory-only**; file registry rejects functions and persists percent only); `resolveAgent` uses canary when version is omitted.
- Multi-tenant: keyed by name+tenant; tenant-specific get/canary/resolve only for the matching tenant, fallback global; `list({tenant})` = global + that tenant (excludes other tenants); `list()` = all; publish `tenant` must match agent tenant; prompt/workflow tenant stored on the entry.
- File registry: JSON, regular non-symlink, strict mode 0600, ≤1 MiB; corrupt/unknown state → `INVALID_INPUT`; atomic temp `wx` 0600 + rename; definitions must be JSON-serializable (HostModel functions rejected); no cross-process lock/last-writer-wins; `state()` is a sync snapshot (loaded after the first async op).

## 5. Limitations

- Prompts have no control flow (no JS/conditionals/loops); `{{var}}`/`{{>partial}}` only.
- Agent definitions support string or HostModel models only (no API keys/providers/secrets); `approvals` is descriptor metadata and does not implement approval policy/state (host wires `createToolApprovals`).
- `createAgentFromDefinition` does not call `createAgent`; hosts call it and pass the result; `instructionsPath` is resolved only by `loadDefinitionFile`.
- Workflows are structural descriptors only — no execution engine, no durable/saga execution here.
- Registry file is single-writer (no cross-process lock; last-writer-wins on file writes); `byTenant` canary is memory-only; no distributed registry/remote publishing.
- Secrets are rejected in definitions/metadata; definitions are host-authored YAML/JSON — review before loading.
- Tests: `test/definitions.test.mjs` (11 tests). See also [Agent API](agent-api.md) · [Middleware](middleware.md) · [Eval](eval.md).
