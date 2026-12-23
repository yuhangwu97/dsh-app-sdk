# Plugin kit: test, report, badge and matrix

[Plugin compatibility reports](plugin-compatibility.md) · [Plugin API](plugin-api.md) · [Build a plugin](plugin-development.md) · [Examples index](../examples/README.md) · 中文说明: [plugin-kit.zh-CN.md](plugin-kit.zh-CN.md)

`@yuhangwu97/dsh-app-plugin-kit` (`0.12.0`, available from GitHub Release while first npm publication is pending) is the plugin-author and CI companion package for DSH plugins on `@yuhangwu97/dsh-app-sdk`. It ships the `dsh-plugin` CLI and a small programmatic API:

- **`dsh-plugin test`** validates a plugin manifest (or an installed `sdk-minimal` profile), loads each plugin in a local DSH child process, runs every declared probe and checks the combined set. It exits `1` unless everything passes.
- **`dsh-plugin report`** prints the same engine's `schemaVersion: 1` compatibility report as JSON or Markdown.
- **`dsh-plugin badge`** renders a deterministic shields-style SVG badge from a report.
- **`dsh-plugin matrix`** combines one or more reports into a self-contained static HTML compatibility matrix (plugin × DSH version × SDK version).

Verification uses the same engine as the core [`dsh-app plugins verify|report`](plugin-compatibility.md) commands, which stay in `@yuhangwu97/dsh-app-sdk`; plugin-kit adds report files, badges and the matrix. `@yuhangwu97/dsh-app-sdk/tooling` also exports the verification/report helpers so applications can build their own checks.

## Install and requirements

Install the plugin kit alongside the core SDK at the same exact version:

```sh
# Install the 0.12.0 GitHub Release archive
npm install --save-dev --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-plugin-kit-0.12.0.tgz
npx --no-install dsh-plugin --help
```

The package declares `@yuhangwu97/dsh-app-sdk` as an exact `0.12.0` dependency, so it installs the core SDK transitively. Its tarball ships `dist`, `README.md` and `LICENSE`; it exports the package root (`.`) and `./package.json`, and installs the `dsh-plugin` binary.

From this repository's checkout (`main` or a release tag), `npm ci --ignore-scripts && npm run build` builds core, Studio, plugin-kit (`npm run build:plugin-kit`) and the employee workbench; run the CLI directly with `node plugin-kit/dist/cli.js ...`, or use `npx --no-install dsh-plugin` once the local dependency is linked. On a fresh checkout, `node_modules/.bin/dsh-plugin` appears only when `npm install` runs after `plugin-kit/dist/cli.js` exists: if `npx --no-install dsh-plugin` reports a missing executable, run `npm install --ignore-scripts` once after the first build or replace it with `node plugin-kit/dist/cli.js`.

**Node.js requirements:** badge and matrix only read JSON reports and work on **Node.js 22+**. `test` and `report` run the DSH-backed verification runtime (DSH child, plugins and probes), which requires **Node.js `^24.22.3 || >=26.13.1`** and the optional `@deepseek-ai/dsh-*` packages installed with the SDK. On Node.js versions outside the DSH 0.3 engine range (Node 22, Node 24 below 24.22.3, Node 25), npm skips the optional DSH packages with `EBADENGINE`, and verification cannot start; core/host-only SDK use still supports Node.js 22+. `test --json` prints the compact report JSON (the `--report` file is pretty-printed JSON); `report` prints pretty JSON by default and compact JSON with `--json`. Both return the same full `schemaVersion: 1` report for one or more plugins.

## Commands

```text
dsh-plugin test <manifest.json | --profile <dir>> [--json] [--report <file>]
dsh-plugin report <manifest.json | --profile <dir>> [--json | --markdown] [--output <file>]
dsh-plugin badge <report.json> [--label <text>] [--output <file>]
dsh-plugin matrix <report.json... | --dir <dir>> [--output <file>]
dsh-plugin --help
```

A manifest is the JSON array described in [Plugin compatibility](plugin-compatibility.md#add-your-plugin) (and [Plugin API](plugin-api.md)); `--profile <dir>` reads an installed `sdk-minimal` DSH profile instead (the calculator and clock bundles at pinned versions). `--profile` accepts no positional manifest. Manifest and report reads accept regular files up to 4 MiB only and never follow symlinks: a symlink, directory, missing or oversized file fails with a fixed `INVALID_INPUT`; malformed JSON in the CLI still returns `INVALID_MANIFEST`, and `readPluginReport` reports `INVALID_INPUT` (`Invalid plugin report`). `PLUGIN_FILE_MAX_BYTES` is exported as 4 MiB.

| Command | Output | Flags | Exit |
| --- | --- | --- | --- |
| `test <manifest \| --profile dir>` | Human summary by default (one `PASS`/`FAIL` line per plugin plus the combined line); compact report JSON with `--json`. Prints even when the report fails. | `--json`, `--report <file>` (atomically writes the pretty JSON report, mode `0644`), `--profile <dir>` | `0` when `report.ok` is true; `1` when any standalone or combined check fails or input is invalid. `--report` is written even on failure so CI can upload it. |
| `report <manifest \| --profile dir>` | Pretty JSON report by default; compact JSON with `--json`; Markdown table with `--markdown`. Prints to stdout unless `--output` is given. | `--json` or `--markdown` (mutually exclusive), `--output <file>` (atomic, `0644`), `--profile <dir>` | `0` when `report.ok` is true; `1` when not ok or input is invalid (`--output` is written before the exit code is set). |
| `badge <report.json>` | Deterministic shields-style SVG printed to stdout, or written with `--output` (atomic; no stdout in that case). Left text: `--label` (default `dsh-app-sdk`); right text: `verified` on green `#4c1` when `report.ok` is true, otherwise `not verified` on red `#e05d44` (no counts). Grey `#555` left; height `20`; text is XML-escaped and the SVG `<title>`/`aria-label` is `<label>: <verified\|not verified>`. Only the SVG namespace is a URL; colors are inline and there are no scripts. | `--label <text>`, `--output <file>` | `0` on render; `1` on an invalid or missing report. |
| `matrix <report.json... \| --dir dir>` | Self-contained static HTML printed to stdout, or written with `--output` (atomic; no stdout in that case). Rows: `package@version` and plugin `id`; columns: `SDK <sdk> · DSH <client>` (or `<client> / <runtime>` when they differ); cells: `PASS`/`FAIL`, the failure code when not `PASS`, and verified-tool / context counts. Missing plugin-in-report cells show `—`; a column whose report(s) for that environment have `ok: false` is marked `combined check failed` in the header. Malformed `INVALID_MANIFEST` entries are omitted from the matrix and counted in a footer note. Inline CSS only — no `<script>`, `<link>`, fonts, `http(s)://` URLs or other external resources; all dynamic text is HTML-escaped; output is deterministic and independent of input order (columns by SDK/client/runtime, rows by package/version/id). | `--dir <dir>` (reads sorted `*.json`, skips files that are not `schemaVersion: 1` report JSON, validates the rest; malformed report objects fail), `--output <file>` | `0` on render; `1` when no reports are found or a report is invalid. |

- `badge` and `matrix` are pure renderers: they validate the report against the schema below but never load plugins or execute plugin code.
- `matrix` accepts positional report files and/or `--dir`; at least one report is required (`INVALID_INPUT`: `No plugin reports found` when none are found).
- `--output` and `--report` create parent directories, write through a temporary file and rename the result (atomic, mode `0644`).
- `dsh-plugin --help` or `-h` (or no arguments) prints the usage above and exits `0`.
- Unknown commands, unknown/duplicate flags, missing flag values, `--json` together with `--markdown`, or a positional manifest together with `--profile` fail with `INVALID_INPUT`.
- Failures print one JSON object to stderr and exit `1`: `{"ok":false,"code":"...","message":"..."}`. Codes include `INVALID_INPUT` (usage, options, invalid report/no reports), `INVALID_MANIFEST` (unreadable or malformed manifest JSON/schema), `CHECK_FAILED` (fallback), and the check codes below. File-system failures surface the Node error code (for example `ENOENT`). Raw error details, prompts, tool arguments and outputs are not echoed.

## Report schema (`schemaVersion: 1`)

`dsh-plugin test --json`, `--report`, and `dsh-plugin report` return the same shape as `dsh-app plugins report`:

```json
{
  "schemaVersion": 1,
  "sdk": "0.12.0",
  "node": "v24.24.0",
  "platform": "darwin",
  "arch": "arm64",
  "client": "0.3.0-rc.4",
  "runtime": "0.3.0-rc.4",
  "nodeMinimum": ">=22",
  "dshNodeMinimum": "^24.22.3 || >=26.13.1",
  "nodeSupportsDsh": true,
  "profile": "sdk-minimal",
  "ok": true,
  "plugins": [
    {
      "index": 0,
      "id": "calculator",
      "package": "dsh-plugin-calculator",
      "version": "0.2.1",
      "ok": true,
      "code": "PASS",
      "toolCount": 4,
      "verifiedTools": ["evaluate_expression"],
      "contextChecks": 0
    }
  ],
  "combined": {
    "ok": true,
    "code": "PASS",
    "toolCount": 4,
    "verifiedTools": ["evaluate_expression"],
    "contextChecks": 0
  }
}
```

| Field | Meaning |
| --- | --- |
| `schemaVersion` | Always `1`. |
| `sdk` | Core `@yuhangwu97/dsh-app-sdk` version used for verification. |
| `node` | Node.js version (for example `v26.12.0`). |
| `platform`, `arch` | `process.platform` and `process.arch`. |
| `client`, `runtime` | Resolved optional DSH client and runtime versions (`@deepseek-ai/dsh-*`). They must match. |
| `nodeMinimum`, `dshNodeMinimum` | `">=22"` and `"^24.22.3 || >=26.13.1"`. |
| `nodeSupportsDsh` | Whether this Node version can run the DSH-backed runtime. |
| `warnings` | Optional array; present when `nodeSupportsDsh` is false (for example on Node.js 22 or Node 25), explaining that host/no-DSH mode works but DSH-backed commands need Node.js `^24.22.3 || >=26.13.1`. |
| `profile` | `"sdk-minimal"` — the verification runtime profile. |
| `ok` | `combined.ok` **and** every `plugins[]` row's `ok` is true. |
| `plugins[]` | Manifest order, zero-based `index`. A valid row has `id`, `package`, `version`, `ok`, `code`; on success it also has `toolCount`, `verifiedTools` (declared probe tools that produced the expected text) and `contextChecks` (declared `contextIncludes` markers that reached the model request). A failing check row carries only `ok: false` and `code` (no counts or tool lists). A malformed entry is reported as `{ "index": n, "ok": false, "code": "INVALID_MANIFEST" }`; valid rows are still checked, and the combined check becomes `SKIPPED_INVALID_MANIFEST`. |
| `combined` | The result of loading the full requested set together: `{ ok, code, toolCount?, verifiedTools?, contextChecks? }`. A duplicate tool name across plugins fails only here (`INVALID_INPUT`). |

Check/error `code` values:

| Code | Meaning |
| --- | --- |
| `PASS` | Standalone or combined check succeeded. |
| `INVALID_MANIFEST` | The row is malformed; fix the entry at the given index. In `combined`, a malformed manifest prevented testing the full set (`SKIPPED_INVALID_MANIFEST` in `combined.code`). |
| `INVALID_INPUT` | Duplicate IDs, duplicate tool names, undeclared probe tools, or a combined-set conflict. |
| `PLUGIN_CAPABILITY_MISSING` | Package not installed at the exact version, missing exported entry, missing expected tools or missing context marker. |
| `UNEXPECTED_TOOL` | Declared tools differ from the tools the plugin actually registers. |
| `MISSING_RECEIPT` | A probe ran but did not produce the exact `expectedText` for its declared tool. |
| `CHECK_FAILED` | Verification failed without a more specific SDK error. |

Reports contain only declared identifiers (`id`, `package`, `version`, verified tool names), fixed codes, counts and environment versions. They omit configuration values, probe arguments, expected/actual text, file paths and raw error messages. Review identifiers before sharing reports outside your team; a pass applies only to the recorded environment, manifest pins and tested probes.

## CI usage

A typical plugin-author or CI workflow (Node.js `^24.22.3 || >=26.13.1` runner with the optional DSH packages installed, so do not use `--omit=optional` or Node.js 22):

```yaml
- run: npm ci --ignore-scripts
- run: npm run build   # if the project builds the SDK/plugin from source

# 1. Verify the manifest (or --profile "$DSH_HOME/profiles/sdk-minimal") and keep the report.
- run: npx --no-install dsh-plugin test ./plugins.json --json --report reports/compat.json

# 2. Readable summary, badge and matrix artifacts.
- run: npx --no-install dsh-plugin report ./plugins.json --markdown --output reports/compat.md
- run: npx --no-install dsh-plugin badge reports/compat.json --label my-plugin --output reports/badge.svg
- run: npx --no-install dsh-plugin matrix --dir reports --output reports/matrix.html

- uses: actions/upload-artifact@v4
  with:
    name: plugin-compatibility
    path: reports/
```

- `dsh-plugin test` exits `1` when any standalone or combined check fails, failing the job by default; `--report` is still written so the report can be uploaded for triage. To keep a job green and inspect the report later, append `|| true` and check `ok` in the uploaded JSON.
- To compare several environments (for example per DSH version), write one report per environment into separate files (for example `reports/dsh-0.2.2.json`) and pass them all to `matrix --dir reports`; each report becomes a column labelled by its `sdk`, `client` and `runtime` versions.
- `--profile <dir>` reads a preinstalled `sdk-minimal` DSH profile instead of a manifest. In CI, create the profile with the DSH CLI and the pinned `dsh-plugin-calculator@0.2.1` / `dsh-message-datetime@0.1.3` bundles as shown in [Plugin catalog](plugin-catalog.md).
- `dsh-plugin test`/`report` execute plugin code; run them in a container or isolated CI job with no production secrets, and review plugin sources and manifests first (see [Trust and security](#trust-and-security)).

## Demos

[`examples/plugin-kit/`](../examples/plugin-kit/README.md) contains two community plugin demos and their generated artifacts:

| File | Contents |
| --- | --- |
| [`calculator.json`](../examples/plugin-kit/calculator.json) | Manifest entry for `dsh-plugin-calculator@0.2.1` (four tools; probe `evaluate_expression` with `17*23` expects `17*23 = 391`). |
| [`clock.json`](../examples/plugin-kit/clock.json) | Manifest entry for `dsh-message-datetime@0.1.3` (context-only plugin; `contextIncludes: "Current time:"`, `config.timeZone: "Asia/Singapore"`). |
| [`reports/calculator.json`](../examples/plugin-kit/reports/calculator.json), [`reports/clock.json`](../examples/plugin-kit/reports/clock.json) | Generated `schemaVersion: 1` reports (`ok: true`, `PASS`). |
| [`badges/calculator.svg`](../examples/plugin-kit/badges/calculator.svg), [`badges/clock.svg`](../examples/plugin-kit/badges/clock.svg) | Generated SVG badges (default `dsh-app-sdk` label, `verified`). |
| [`matrix.html`](../examples/plugin-kit/matrix.html) | Generated self-contained HTML matrix with both plugins for SDK `0.12.0` and DSH `0.3.0-rc.4`. |

Regenerate them from the repository root after `npm install --ignore-scripts && npm run build` (requires Node.js `^24.22.3 || >=26.13.1` and the installed DSH optional dependencies):

```sh
npx --no-install dsh-plugin test examples/plugin-kit/calculator.json
npx --no-install dsh-plugin test examples/plugin-kit/clock.json
npx --no-install dsh-plugin report examples/plugin-kit/calculator.json --output examples/plugin-kit/reports/calculator.json
npx --no-install dsh-plugin report examples/plugin-kit/clock.json --output examples/plugin-kit/reports/clock.json
npx --no-install dsh-plugin badge examples/plugin-kit/reports/calculator.json --output examples/plugin-kit/badges/calculator.svg
npx --no-install dsh-plugin badge examples/plugin-kit/reports/clock.json --output examples/plugin-kit/badges/clock.svg
npx --no-install dsh-plugin matrix --dir examples/plugin-kit/reports --output examples/plugin-kit/matrix.html
```

From a source checkout you can also call `node plugin-kit/dist/cli.js ...` directly. [`examples/plugin-kit/README.md`](../examples/plugin-kit/README.md) lists the same commands and interactive variants.

The reports embed the current environment (`node`, `platform`, `arch`, `client`, `runtime`), so regenerating on a different machine changes those fields (and the matrix column labels) even when the checks pass. Pass `--label` to `badge` to use a plugin-specific left label; the checked-in demo badges use the default `dsh-app-sdk` label.

## Programmatic API

Import from `@yuhangwu97/dsh-app-plugin-kit`:

```js
import {
  runTests, makeReport, renderBadgeSvg, renderMatrixHtml,
  readPluginReport, parsePluginReport, pluginReportMarkdown,
} from '@yuhangwu97/dsh-app-plugin-kit'

const report = await runTests('examples/plugin-kit/calculator.json')
const report2 = await makeReport({ profile: './some-sdk-minimal-profile' })
const svg = renderBadgeSvg(report, { label: 'dsh-plugin-calculator' })
const html = renderMatrixHtml([report, await readPluginReport('reports/clock.json')])
```

- `runTests(source, { environment? })` (alias `makeReport`): `source` is a manifest path/`URL`, `{ manifest }` or `{ profile }`; resolves the manifest or `sdk-minimal` profile, runs the probes through the core SDK and returns a `PluginReport`. `environment` overrides the recorded environment (defaults to the installed SDK/DSH versions). Third-party plugin code executes in the DSH child.
- `renderBadgeSvg(report, { label? })` and `renderMatrixHtml(reports, { title? })`: pure deterministic renderers; validate each report first and throw `INVALID_INPUT` for invalid input.
- Re-exported from core `/tooling`: `parsePluginReport`, `pluginEnvironment`, `pluginReport`, `pluginReportMarkdown`, `readPluginReport`, `verifyPluginEntries`, `verifyPluginManifest`, `PLUGIN_FILE_MAX_BYTES`, and the types `PluginCheck`, `PluginCheckRow`, `PluginEnvironment`, `PluginReport`, `PluginReportRow`, `PluginVerifyResult`.

Core `@yuhangwu97/dsh-app-sdk/tooling` exports the same verification/report helpers directly, so applications and custom CI scripts can skip plugin-kit when they only need `verifyPluginManifest`, `verifyPluginEntries`, `checkPluginEntries`, `pluginReport`, `pluginReportMarkdown`, `pluginEnvironment`, `nodeSupport`, `nodeSupportsDsh`, `resolvePluginManifestInput`, `resolvePluginReportInput`, `parsePluginReport`, `readPluginReport` or `PLUGIN_FILE_MAX_BYTES`.

## Differences from `dsh-app plugins verify|report`

| Need | Use |
| --- | --- |
| Verify plugins in an application project (no extra package) | `dsh-app plugins verify <manifest\|--profile dir>` and `dsh-app plugins report <manifest\|--profile dir> [--json\|--markdown]` from the core CLI. Existing output and the `schemaVersion: 1` report shape are unchanged; `dsh-app plugins verify` performs the single combined check and `dsh-app plugins report` adds per-plugin standalone rows. |
| Plugin authoring, CI artifacts, badges and matrices | `dsh-plugin test|report|badge|matrix` from `@yuhangwu97/dsh-app-plugin-kit`. |

- **Same engine, same schema:** plugin-kit reuses the core verification engine, `pluginReport` builder and Markdown formatter; `dsh-plugin test` corresponds to `dsh-app plugins verify` plus an optional JSON report file, and `dsh-plugin report` corresponds to `dsh-app plugins report` with `--output <file>`.
- **What plugin-kit adds:** atomic `--report`/`--output` files (mode `0644`, parent directories created), compact `--json` versus pretty JSON default, `badge` SVG and `matrix` HTML rendering, and the `runTests`/`makeReport`/`renderBadgeSvg`/`renderMatrixHtml` programmatic API.
- **Not in core `dsh-app`:** `badge` and `matrix`; core `dsh-app plugins verify|report` keep their existing commands and do not require plugin-kit. The core `/tooling` exports are available without installing plugin-kit; plugin-kit depends on the same exact core version so both always run the same engine.
- **Trust model:** identical — both execute third-party plugin code in the DSH child and are verification tools, not sandboxes.

## Trust and security

- **Verification runs third-party code.** `dsh-plugin test`/`report` start a local DSH child, load each declared plugin and run its probe (each plugin may start more than once, once standalone and once combined). Plugins run with the DSH child's OS privileges and can make their own network requests. Review the plugin source and manifest before running anything; run verification in a container or isolated CI job with no production secrets and restricted network egress. `--ignore-scripts` disables npm lifecycle scripts but does not sandbox plugin runtime code.
- **Credential isolation, not a sandbox.** The SDK withholds model keys and host credentials from the DSH child and uses a local scripted model for probes, but a malicious plugin can still reach files, sockets and OS resources available to its child process. `dsh-plugin` is a compatibility check for plugin authors and CI — it does not certify a plugin as safe and does not replace [deployment isolation](isolation-check.md).
- **Manifest and report hygiene.** Manifest entries are reviewed and parsed strictly before plugins load; a plugin that declares tools or a context marker it does not provide fails closed. Reports contain only declared identifiers, verified tool names, fixed codes, counts and environment versions — never prompts, probe arguments/outputs, paths or raw errors — but package names and IDs are visible; review reports before publishing them.
- **Badges and matrices are inert.** `badge` and `matrix` only read and validate report JSON; they never load or execute plugin code. Their output is deterministic, self-contained and escaped (XML for the SVG, HTML for the matrix) with no scripts, links or external resources.
- **What a pass means.** `ok: true` means every manifest entry and the combined set passed the declared probes/context markers in the recorded SDK, DSH and Node environment. It covers only the tested capabilities and pins; re-verify after changing a plugin version, DSH version or manifest.
