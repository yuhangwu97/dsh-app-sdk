# Core install size budget

Measured 2026-12-24 on Node.js 24.24.0 / npm 11.21.3 (macOS arm64). This is a
deliberate, reproducible budget for `@yuhangwu97/dsh-app-sdk` core installs, not a
claim that every feature can fit in a single-digit footprint.

## Decision

| Mode | Budget | Measured (2026-12-24) | Notes |
| --- | --- | --- | --- |
| Core-only (host/no-DSH) | **≤ 30 MiB** | **29.4 MiB / 30 packages** | Includes the installed SDK package itself (~4.0 MiB). |
| DSH mode (core + `@yuhangwu97/dsh-app-runtime-dsh`) | **≤ 750 MiB** | **748.5 MiB / 670 packages** | Opt-in runtime package; 390 `@deepseek-ai` package directories. |

The earlier **< 15 MiB** goal is **not adopted for the default core install**. It is
only reachable by removing default features from the core dependency set (see the cut
analysis below): moving the MCP client, `tar`, `ajv`/`ajv-formats` and `yaml` out of
the default install measures **13.05 MiB / 6 packages**, but that drops default MCP
tools, template/archive tooling, schema validation and YAML extension support from a
plain core install. With the proposed MCP adapter installed for feature parity the
footprint returns to about 21.6 MiB. If a < 15 MiB default is still required, the
next step is the `@yuhangwu97/dsh-app-mcp` adapter plus optional
`tar`/`ajv`/`yaml` packages; this is tracked for a later release, not this one.

Core installs no longer include any DeepSeek Harness dependency. DSH mode is the
explicit [`@yuhangwu97/dsh-app-runtime-dsh`](../dsh-runtime/README.md) package
(`0.13.0`, eight pinned `@deepseek-ai/*@0.3.0-rc.4` dependencies); host mode and
core-only installs need no DSH packages. The runtime package is opt-in and its
install is intentionally large (the DSH tree).

## Measured evidence

Measurement method: `npm install --ignore-scripts --no-audit --no-fund` of packed core
(or core + runtime) tarballs into an empty directory, then `du -sk node_modules`
(1 MiB = 1024 × 1024 bytes). Counts are npm's installed packages; the `@deepseek-ai`
count is the number of package directories under `node_modules/@deepseek-ai`.

| Install | Size | Packages | Notes |
| --- | --- | --- | --- |
| Core-only (core tgz, no flags) | 29.4 MiB | 30 | 0 `@deepseek-ai` directories; same with `--omit=dev --omit=optional`. |
| Core + runtime-dsh | 748.5 MiB | 670 | 390 `@deepseek-ai` directories; DSH mode is opt-in. |
| `@modelcontextprotocol/client@2.2.0` alone | 17.0 MiB | 13 | Includes zod (8.1 MiB) and jose (0.42 MiB) shared with core. |
| MCP client exclusive share | 8.5 MiB | 11 | 17.0 − zod 8.06 − jose 0.41; `@modelcontextprotocol/core`, eventsource*, cross-spawn, pkce-challenge, etc. |
| Core minus MCP client + tar + ajv + ajv-formats + yaml | 13.05 MiB | 6 | Cut experiment: only zod, jose, oauth4webapi, semver, resolve.exports and the SDK remain. |

Direct package directory sizes in the installed core tree:

| Dependency | Pin | Directory size | Role |
| --- | --- | --- | --- |
| `@modelcontextprotocol/client` | 2.2.0 | 6.7 MiB | MCP client transport and tool calls (`mcpTool`, MCP extensions, MCP approval). |
| `zod` | 4.6.6 | 8.1 MiB | Public `z` API and every input/output/contract schema. |
| `tar` | 7.5.24 | 2.9 MiB (3.7 MiB closure) | Template/archive and generated-package handling. |
| `ajv` + `ajv-formats` | 8.20.0 / 3.0.1 | 2.3 + 0.1 MiB (2.8 MiB closure) | JSON Schema validation for tool/structured schemas. |
| `yaml` | 2.9.1 | 1.25 MiB | YAML extension and skill configuration. |
| `jose` | 6.3.1 | 0.42 MiB | JWT/JWKS verification for OIDC SSO. |
| `oauth4webapi` | 3.8.9 | 0.33 MiB | OAuth client flow for OIDC SSO. |
| `semver` | 7.8.6 | 0.29 MiB | Version and range checks. |
| `resolve.exports` | 2.0.4 | 0.04 MiB | Package exports resolution. |

Core-only totals include the installed SDK package itself (~4.0 MiB): the
dependency tree alone is ~25.4 MiB. Sizes vary with filesystem block size and
platform; record the measurement date and method when comparing.

## Why the dependencies are in core

- `@modelcontextprotocol/client` makes MCP tools work by default (`mcpTool` and MCP
  extension configs). It is the largest removable piece (~8.5 MiB exclusive).
- `zod` is the public typed API and schema engine; every provider, tool, workflow and
  structured-output contract depends on it. It cannot be removed without breaking the
  SDK surface; externalizing it as a peer would still leave users installing it.
- `tar` supports template/archive creation and inspection. Removing it requires an
  alternative archive path and breaks init/pack features.
- `ajv` + `ajv-formats` validate JSON Schema inputs/outputs and structured data.
- `yaml` reads YAML extension/skill configuration.
- `jose` + `oauth4webapi` implement OIDC SSO; their combined size is small (~0.75
  MiB) and both are security-sensitive, so they stay.
- `semver` and `resolve.exports` are tiny (<0.35 MiB combined) helpers used by
  version and package resolution.

## Cut analysis (what a < 15 MiB default would cost)

| Cut | Savings (measured) | Core-only after | What breaks / risk |
| --- | --- | --- | --- |
| Move MCP client to a new `@yuhangwu97/dsh-app-mcp` package | 8.5 MiB exclusive (20.9 MiB core) | 20.9 MiB | Default MCP tools disappear unless the adapter is installed; MCP features fail closed with `NOT_CONFIGURED`; MCP becomes opt-in like DSH. |
| Move `tar` to optional/system tar | 3.7 MiB closure | 17.2 MiB | Template/archive APIs and init/pack need a fallback; risk of platform `tar` differences. |
| Move `ajv`/`ajv-formats` to optional | 2.8 MiB closure | 14.4 MiB | Schema validation degrades; JSON Schema validation should fail closed when absent. |
| Move `yaml` to optional | 1.25 MiB | 13.2 MiB | YAML extension/skill configs need a fallback or fail closed. |
| Move `jose`/`oauth4webapi` | 0.75 MiB | 12.4 MiB | SSO/OIDC loses JWT verification or needs a replacement; not worth it for <1 MiB. |
| Externalize `zod` as a peer | 0 (peer still installed) | ~12–13 MiB | Breaking public API/type compatibility; users still install zod. Not recommended. |

Measured cut experiment: removing MCP client, `tar`, `ajv`, `ajv-formats` and `yaml`
from default dependencies yields **13.05 MiB / 6 packages** (zod, jose,
oauth4webapi, semver, resolve.exports and the SDK). That is below 15 MiB, but only
by dropping the default MCP, template, schema-validation and YAML features above.
Installing the MCP adapter to restore MCP tools adds ~8.5 MiB and returns the
footprint to about 21.6 MiB. This corrects the earlier rough estimate of ~18–20
MiB for the four-way cut (the estimate counted direct directories rather than the
MCP client's exclusive closure); the conclusion is unchanged: **< 15 MiB is not a
default-core goal while keeping current features.**

## Gates

`node scripts/core-size.mjs --json` is offline and reports the current core
dependencies, the DSH runtime package pins, the guardrails package pins, the budgets
and the recorded baseline. It exits non-zero if a structural check fails or, with
`--measure`, if the measured install exceeds the core-only budget.

`node --test test/core-size.test.mjs` asserts this decision:

- core `dependencies` and `optionalDependencies` contain no `@deepseek-ai/*` package;
- the eight DSH pins stay in `devDependencies` for repository development/CI;
- the DSH runtime package carries all eight pins and is opt-in;
- the budget table above matches the script's recorded evidence and baseline;
- the core-only baseline stays within the ≤ 30 MiB budget and DSH mode within
  ≤ 750 MiB.

Release checks should run the script with `--measure` against a freshly installed
core-only `node_modules` before publishing and record the measurement date, platform,
Node/npm versions and both package counts. DSH mode is measured separately by
installing core and `@yuhangwu97/dsh-app-runtime-dsh`.

## How to measure

```sh
# Core-only (from the repository root; add --omit=dev --omit=optional if needed)
npm pack --ignore-scripts --pack-destination /tmp/core-size
mkdir -p /tmp/core-size-install && cd /tmp/core-size-install
npm init -y
npm install --ignore-scripts --no-audit --no-fund /tmp/core-size/yuhangwu97-dsh-app-sdk-0.12.0.tgz
du -sh node_modules                  # e.g. 29M
node /path/to/repo/scripts/core-size.mjs --measure node_modules --json

# DSH mode
cd /path/to/repo && (cd dsh-runtime && npm pack --ignore-scripts --pack-destination /tmp/core-size)
cd /tmp/core-size-install
npm install --ignore-scripts --no-audit --no-fund \
  /tmp/core-size/yuhangwu97-dsh-app-sdk-0.12.0.tgz \
  /tmp/core-size/yuhangwu97-dsh-app-runtime-dsh-0.13.0.tgz
du -sh node_modules                  # e.g. 748M
```

`--measure` uses `du -sk` (matching the baseline) with a recursive byte-walk
fallback. Sizes are filesystem-dependent; compare measurements taken the same way.

## Next steps

1. Keep the reviewed ≤ 30 MiB core-only / ≤ 750 MiB DSH-mode budgets for this
   release; report measured values before publishing.
2. If a < 15 MiB default is still required, split default MCP tools into a new
   `@yuhangwu97/dsh-app-mcp` adapter package (the MCP client and its exclusive
   `@modelcontextprotocol/core`/transport dependencies, ~8.5 MiB), and make `tar`,
   `ajv`/`ajv-formats` and `yaml` optional packages with fail-closed fallbacks.
   Measured default would be ~13.05 MiB; installing the MCP adapter for parity
   returns ~21.6 MiB.
3. Do not externalize `zod`: it is the public typed API and schema engine; a peer
   would still be installed and would break imports and types.
4. Any new split package needs release/CI integration (archive, publish order,
   `check-release.py`/`publish.yml` matrix, template dependencies and docs). The
   current `dsh-runtime` split already removed the DSH tree from core installs.

## Related

- [DSH runtime package](../dsh-runtime/README.md) (opt-in DSH mode dependencies)
- [Distribution](distribution.md) and [PostgreSQL HA](postgres-ha.zh-CN.md) (shared
  gateway deployments)
