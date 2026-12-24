When a TypeScript SDK grows from a single `createAgent` wrapper to 203 core modules spanning child-process bridges, RAG pipelines, PostgreSQL row-level security, enterprise connectors, multi-tenant gateways, and CLI tooling, a flat `src/` folder almost inevitably turns into a web of circular imports. The TypeScript compiler allows import cycles by default, so the debt stays invisible until bundlers break, runtime initialization fails in surprising order, or a security review cannot prove that low-level code never pulls in HTTP handlers or test helpers.

This note documents how `dsh-app-sdk` reorganized all 203 core source files into five strict unidirectional layers (with the new L3c `capabilities` sublayer) and locked **0 cycles and 0 layer violations** in CI using a zero-dependency static guard. In `0.12.0` the admin console and enterprise verifiers moved to the sibling `studio/` package (`@yuhangwu97/dsh-app-studio`), which consumes core through an explicit whitelist of 44 sibling-only `@yuhangwu97/dsh-app-sdk/internal/<path>.js` entries (no wildcard) and stays outside this `src/` guard; the plugin-author/CI package `plugin-kit/` (`@yuhangwu97/dsh-app-plugin-kit`, 4 source files) is a second sibling outside the guard that uses only core's public root and `/tooling` helpers. See the full [architecture and decision records](../../docs/architecture.md) for the broader system design.

## Three real dependency smells that grew in a flat `src/`

Before the refactor, the codebase was not merely untidy—three concrete structural inversions had already taken root:

1. **A 9-file runtime strongly connected component (SCC):** Plugin resolution, runtime probing, and agent execution formed one tangled cycle (`agent -> runtime -> dsh-plugin -> plugins -> community-module -> ...`). `inspectDshPlugin` had to launch a minimal child process to discover a plugin's tool inventory, probing went through `agent`, and manifest/community loaders imported path-resolution helpers back from `dsh-plugin`.
2. **Mutual coupling between `audit` and `tenant`:** The audit journal imported `GatewayEvent` and `GatewayOperation` from `tenant.ts`, while `tenant.ts` imported `createAuditJournal` and its write hook from `audit.ts`. Even switching one direction to `import type` still left a cycle in the type graph.
3. **Production code importing `src/testing.ts`:** Runtime execution code imported the `Script` model type and SSE frame generator `frames()` directly from the root `testing.ts` entrypoint. A test-only surface had leaked into the production build graph, violating the invariant that root entrypoints are outbound-only.

Code-review conventions alone cannot hold these boundaries. Under deadline pressure, a single convenient relative import silently welds a broken cycle shut again.

## Five unidirectional layers and four root entrypoints

We partitioned `src/` into **five layers (9 top-level directories) plus 4 root entrypoints**. Dependencies flow strictly downward, no internal module may import any root entrypoint, and loose unclassified files under `src/` are rejected outright.

```text
Root Entrypoints (never imported internally): src/index.ts | src/testing.ts | src/native.ts | src/cli.ts
  └──▶ studio/**  (@yuhangwu97/dsh-app-studio: console, enterprise verifiers, workbench; sibling package, from 0.12.0)
  └──▶ L4  src/tooling/**       (30 files: CLI, pilots, plugin manager, templates, migration, debugger, plugin verification/report)
  └──▶ L3b src/gateway/**       ( 36 files: tenant gateway, HTTP/SSE handler, OAuth introspection)
  └──▶ L3c src/capabilities/**  ( 17 files: native web/notify/memory packs, approval/policy store/quota/audit, DSH plugin adoption)
  └──▶ L3a src/governance/**    ( 17 files: audit, quota, cost, budget, memory, org, OTel)
                ├──▶ L2a src/orchestration/** ( 7 files: workflow/durable builder, DAG, approvals)
                ├──▶ L2b src/knowledge/**     (16 files: retrieval / Q&A / sync / adapters)
                └──▶ L2c src/connectors/**    ( 19 files: OpenAPI / Feishu / Gitea / PG view / web+notify packs)
                       │  (zero cross-pillar imports across L2)
                       ▼
                     L1  src/runtime/**       (40 files: DSH child bridge, plugin worker, Zod tools, model, plugins, cassettes)
                       ▼
                     L0  src/contracts/**     (15 files: pure types, AppError, principal, interfaces)
```

Every one of the 203 core modules belongs to an explicit zone (`4 + 15 + 40 + 7 + 16 + 19 + 17 + 17 + 36 + 32 = 203`):

| Layer / Zone | Directory / Files | Count | Permitted internal targets |
| --- | --- | ---: | --- |
| Root entrypoints | `src/index.ts`, `testing.ts`, `native.ts`, `cli.ts` | 4 | `index` -> curated 18-value 1.0 surface only (includes `DshError`; no `tooling/**` or PostgreSQL adapters); `testing` -> L0–L1; `cli` -> L4 (plus dynamic import of the sibling Studio package for `console`, `verify --enterprise|--production`, `diagnose` and `init enterprise`); `native` -> external only |
| L0 `contracts` | [`src/contracts/`](../../src/contracts/index.ts) | 15 | `contracts` only |
| L1 `runtime` | `src/runtime/**` (incl. `dsh-adapter/`, `plugin-worker*.ts` and `cassette.ts`) | 40 | `contracts`, `runtime` |
| L2a `orchestration` | `src/orchestration/**` | 7 | `contracts`, `runtime`, `orchestration` |
| L2b `knowledge` | `src/knowledge/**` (incl. `adapters/`) | 16 | `contracts`, `runtime`, `knowledge` |
| L2c `connectors` | `src/connectors/**` (incl. `web.ts` and `notify.ts`) | 19 | `contracts`, `runtime`, `connectors` |
| L3a `governance` | `src/governance/**` | 17 | L0–L2, `governance` (never `gateway`) |
| L3c `capabilities` | `src/capabilities/**` | 17 | `contracts`, `runtime`, `connectors`, `capabilities` (never `gateway`/`tooling`) |
| L3b `gateway` | `src/gateway/**` | 36 | L0–L2, `governance`, `gateway` |
| L4 `tooling` | `src/tooling/**` (incl. `plugins/verify.ts`, `plugins/registry.ts`, `connectors-catalog.ts`) | 32 | All production layers L0–L4 |
| Sibling `studio/` (outside guard) | `studio/**` (70 source files, separate package) | 70 | Core through the 44 whitelisted `@yuhangwu97/dsh-app-sdk/internal/<path>.js` entries; core `src/` never statically imports `studio/**` |
| Sibling `plugin-kit/` (outside guard) | `plugin-kit/**` (4 source files, separate package) | 4 | Core through public root + `/tooling` plugin verification/report helpers; core `src/` never imports `plugin-kit/**` |

Beyond the inter-layer matrix, the guard enforces two **intra-layer isolation rules** plus two **boundary rules**:

1. **`runner-isolation`:** [`src/runtime/runner.ts`](../../src/runtime/runner.ts) must never import `dsh-plugin.ts`, `agent.ts`, or `plugin-loader.ts`, keeping the low-level child-process bridge isolated from plugin resolution.
2. **`knowledge-sync-no-adapters`:** [`src/knowledge/sync.ts`](../../src/knowledge/sync.ts), `ingestion.ts`, and `sync-batch.ts` must never import `knowledge/adapters/**`, keeping incremental sync and batch recovery storage-agnostic.
3. **`root-entry-no-tooling-or-postgres`:** [`src/index.ts`](../../src/index.ts) must not import `tooling/**` or `knowledge/adapters/postgres*`; CLI, console, plugin-market and PostgreSQL helpers are exported from the `./tooling` and `./postgres` subpaths instead.
4. **`deepseek-ai-import-boundary`:** `@deepseek-ai/*` bare imports are allowed only from [`src/runtime/dsh-adapter/**`](../../src/runtime/dsh-adapter/index.ts) and `src/native.ts`. The adapter wraps runtime, boot, plugin-market, tools, web and credentials resolution.

## Five surgical patterns that broke every cycle

Eliminating every cycle did not require a rewrite. Five small, repeatable patterns severed every upward or lateral edge cleanly.

### 1. Lift shared contracts into L0 and detach `testing.ts`

We consolidated `AppError`, `Principal`, `Model`/`Script`, `Passage`/`Knowledge`, and `GatewayOperation`/`GatewayEvent` into [`src/contracts/index.ts`](../../src/contracts/index.ts) and [`src/contracts/gateway.ts`](../../src/contracts/gateway.ts). [`src/governance/audit.ts`](../../src/governance/audit.ts) now imports its event shapes strictly from L0 instead of reaching sideways into `gateway/tenant.ts`.

Likewise, moving the scripted SSE frame builder into [`src/runtime/script-frames.ts`](../../src/runtime/script-frames.ts) reduced [`src/testing.ts`](../../src/testing.ts) to an 8-line outbound entrypoint that only re-exports downward from L0 and L1. Production code no longer references `testing.ts` anywhere.

### 2. Extract `probe.ts` and `plugin-source.ts` to shatter the 9-file SCC

The old plugin module mixed two responsibilities: static package/manifest resolution and launching a child process to inspect registered tools. Splitting static resolution into [`src/runtime/plugin-source.ts`](../../src/runtime/plugin-source.ts) (`resolveSource`, `loadDshPlugin`) and probing into a 25-line [`src/runtime/probe.ts`](../../src/runtime/probe.ts) calling `runOnce` directly broke the entire 9-file SCC:

```ts
// src/runtime/probe.ts — depends only on contracts + runner.ts, never agent.ts
export async function probeRuntime(opts: RuntimeOptions, signal: AbortSignal) {
  let observed: string[] | undefined
  let messages = ''
  const script: Script = (request) => {
    observed = (request.tools ?? []).map((t) => t.name).sort()
    messages = JSON.stringify(request.messages)
    return 'ok'
  }
  await runOnce(
    { ...opts, model: { script } },
    'Check capability inventory.',
    { principal: { tenant: 'probe', user: 'probe' }, signal },
    true,
  )
  if (!observed) throw new AppError('RUNTIME_FAILED', 'No model request observed')
  return { observed, messages }
}
```

Both `agent.ts` and `dsh-plugin.ts` now point downward to `probe.ts`; `plugin-loader.ts` and `community-module.ts` point downward to `plugin-source.ts`; and `runner.ts` sits cleanly underneath. Not a single public API signature changed.

### 3. Private `WeakMap` sync registration for storage decoupling and ACL safety

[`src/knowledge/sync.ts`](../../src/knowledge/sync.ts) needs each document's stored `revision`, ACL `readers`, and embedding model dimensions—without importing `memory.ts` or `postgres.ts`, and without attaching internal metadata as enumerable properties on a public `Knowledge` instance where reader code or `{ ...index }` spreads could leak ACLs.

A module-private `WeakMap` in L0 [`src/contracts/knowledge.ts`](../../src/contracts/knowledge.ts) solves both constraints at once:

```ts
// src/contracts/knowledge.ts
const syncMetadata = new WeakMap<Knowledge, SyncMetadataReader>()

export function registerSyncMetadata(index: Knowledge, reader: SyncMetadataReader): void {
  syncMetadata.set(index, reader)
}

export function getSyncMetadata(index: Knowledge): SyncMetadataReader | undefined {
  return syncMetadata.get(index)
}
```

[`memory.ts`](../../src/knowledge/adapters/memory.ts) and `postgres.ts` register their metadata reader during construction, while `sync.ts` looks it up via `getSyncMetadata(index)`. Entries are garbage-collected with the index, `knowledge-sync-no-adapters` stays intact, and reader-facing surfaces never expose arbitrary document ACLs.

### 4. Isolate L2 pillars and enforce one-way `gateway -> governance`

`orchestration`, `knowledge`, and `connectors` share L0/L1 contracts and runtime primitives, yet never import each other. Cross-pillar composition happens strictly in L3 [`src/gateway/tenant.ts`](../../src/gateway/tenant.ts) or the host application. Within L3, [`src/governance/audit.ts`](../../src/governance/audit.ts) exposes its internal write hook via `Symbol('gateway audit')` (`openAudit`), keeping `gateway -> governance` strictly one-way.

### 5. Mirror the layers in modular `package.json` subpath exports

Once internal edges are acyclic, [`package.json`](../../package.json) can expose clean subpath exports so downstream services import only the slice they need without dragging CLI or admin-console code into their dependency graph. The root entrypoint keeps the curated 1.0 surface (18 runtime values, including `DshError`); every other core symbol lives on a subpath barrel. Core also exports `./package.json` and an explicit whitelist of 44 sibling-only `./internal/<path>.js` entries (61 `exports` entries total: root + 15 subpaths including `/capabilities` + `./package.json` + 44 internal; no wildcard; not public API); Studio is the separate `@yuhangwu97/dsh-app-studio` package with its own root export. The block below shows the 17 public entries plus one representative internal whitelist entry (the other 43 `./internal/<path>.js` entries follow the same shape; there is no `./internal/*` wildcard):

```json
{
  "exports": {
    ".": { "types": "./dist/index.d.ts", "import": "./dist/index.js" },
    "./app": { "types": "./dist/gateway/app-entry.d.ts", "import": "./dist/gateway/app-entry.js" },
    "./client": { "types": "./dist/gateway/client.d.ts", "import": "./dist/gateway/client.js" },
    "./vercel": { "types": "./dist/gateway/vercel.d.ts", "import": "./dist/gateway/vercel.js" },
    "./testing": { "types": "./dist/testing.d.ts", "import": "./dist/testing.js" },
    "./native": { "types": "./dist/native.d.ts", "import": "./dist/native.js" },
    "./contracts": { "types": "./dist/contracts/index.d.ts", "import": "./dist/contracts/index.js" },
    "./runtime": { "types": "./dist/runtime/index.d.ts", "import": "./dist/runtime/index.js" },
    "./orchestration": { "types": "./dist/orchestration/index.d.ts", "import": "./dist/orchestration/index.js" },
    "./knowledge": { "types": "./dist/knowledge/index.d.ts", "import": "./dist/knowledge/index.js" },
    "./connectors": { "types": "./dist/connectors/index.d.ts", "import": "./dist/connectors/index.js" },
    "./capabilities": { "types": "./dist/capabilities/index.d.ts", "import": "./dist/capabilities/index.js" },
    "./governance": { "types": "./dist/governance/index.d.ts", "import": "./dist/governance/index.js" },
    "./gateway": { "types": "./dist/gateway/index.d.ts", "import": "./dist/gateway/index.js" },
    "./postgres": { "types": "./dist/knowledge/adapters/postgres.d.ts", "import": "./dist/knowledge/adapters/postgres.js" },
    "./tooling": { "types": "./dist/tooling/index.d.ts", "import": "./dist/tooling/index.js" },
    "./internal/contracts/errors.js": { "types": "./dist/contracts/errors.d.ts", "import": "./dist/contracts/errors.js" },
    "./package.json": "./package.json"
  }
}
```

## Inside the zero-dependency CI gate (`scripts/check-layers.mjs`)

Rather than pulling in a large AST linter stack, we wrote [`scripts/check-layers.mjs`](../../scripts/check-layers.mjs) in pure Node.js 24 ESM with zero external packages. It executes in sub-second time before `npm test` on every pull request in [`.github/workflows/sdk.yml`](../../.github/workflows/sdk.yml).

The analyzer runs four stages:

1. **Custom JS/TS tokenizer (`tokenize`):** Strips line/block comments, strings, and nested `${...}` template literals, and uses previous-token heuristics to distinguish regex literals from division so commented or stringified `import(...)` snippets never trigger false positives.
2. **Import classification (`parseImports`):** Extracts static `import`, `export ... from`, dynamic `import()`, and TypeScript type queries (`import type`, inline `{ type A }`, `import('...').Type`, `typeof import(...)`), while still recognizing runtime defaults like `import type from './mod.js'`.
3. **NodeNext resolution and zone checks:** Maps `.js` specifiers back to `.ts`/`.js`/`.mts`/`.mjs` sources, catches unresolved or escaping relative paths, and flags any unclassified file outside the declared layers or 4 root entrypoints.
4. **Tarjan SCC + canonical elementary cycles (`findCycles`):** Runs Tarjan's strongly connected components and Johnson-style canonical DFS over runtime edges (static + dynamic) first, then over all edges (including `import type`) with deduplication. Reports separate `runtimeCycles` and `typeCycles`, annotating every hop with its exact edge kinds (`runtime`, `dynamic`, `type`).
5. **Bare-specifier boundary check:** Records non-relative specifiers and rejects any `@deepseek-ai/*` import outside `src/runtime/dsh-adapter/**` and `src/native.ts`.

The guard itself is verified by [`test/layers.test.mjs`](../../test/layers.test.mjs), which spins up isolated temp-directory fixtures for lexer edge cases, self-loops, dynamic cycles, type-only cycles, upward/cross-pillar violations, entrypoint leaks, intra-layer rules, and CLI exit codes / `--json` output. Run both locally from the repo root:

```sh
npm run check:layers
node --test test/layers.test.mjs
```

A clean tree reports exact graph counts:

```text
PASS: Architecture layering check passed (203 files, 938 internal imports, 0 violations).
```

## Honest trade-offs

Enforcing strict mechanical layering comes with three real costs:

- **Slight upfront friction:** You cannot take shortcuts across L2 pillars or import a helper from a higher layer. Placing shared interfaces in `L0: src/contracts/` takes a few extra minutes during feature work, though it avoids multi-day untangling later.
- **Scope of a custom lexer:** `scripts/check-layers.mjs` targets standard TypeScript/ESM relative imports with literal specifiers. It does not evaluate dynamic `import(variable)` expressions or CommonJS `require()`. We trade dynamic indirection for zero supply-chain dependencies and sub-second CI execution.
- **Barrel discipline:** Exposing `./runtime`, `./gateway`, and `./postgres` means internal file shuffles must keep each layer's `index.ts` barrel stable for subpath consumers.

For an enterprise SDK that isolates model credentials, enforces multi-point TOCTOU authorization, and manages durable approvals, turning architecture rules into a fast, zero-dep CI gate is worth every bit of discipline: lower layers can never silently drag in gateway or CLI code, and every security audit stays bounded by layer.
