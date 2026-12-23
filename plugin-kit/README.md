# @yuhangwu97/dsh-app-plugin-kit

Test, report, badge and matrix tooling for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugins, built on [`@yuhangwu97/dsh-app-sdk`](https://github.com/yuhangwu97/dsh-app-sdk). It ships the `dsh-plugin` CLI and a small programmatic API.

## Install

Install the 0.12.0 GitHub Release archive while first npm publication is pending. It depends on the exact matching core SDK from npm.

```sh
npm install --save-dev --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-plugin-kit-0.12.0.tgz
```

Verification loads each plugin in a local DSH child process, so remaking reports requires Node.js `^24.22.3 || >=26.13.1` (the DSH 0.3 engine range; Node 25 is unsupported) and the optional `@deepseek-ai/dsh-*` packages installed with the SDK. Badge and matrix rendering only read JSON reports and work on Node.js >= 22.

## CLI

```sh
dsh-plugin test <manifest.json | --profile <dir>> [--json] [--report <file>]
dsh-plugin report <manifest.json | --profile <dir>> [--json | --markdown] [--output <file>]
dsh-plugin badge <report.json> [--label <text>] [--output <file>]
dsh-plugin matrix <report.json... | --dir <dir>> [--output <file>]
dsh-plugin --help
```

- `test` validates the manifest, loads each plugin, runs every declared probe and checks the combined set. It prints a `PASS`/`FAIL` summary (or the report JSON with `--json`), writes the report JSON with `--report`, and exits `1` when the report is not ok.
- `report` prints the schemaVersion 1 report: pretty JSON by default, compact JSON with `--json`, or markdown with `--markdown`. `--output` writes the text atomically instead of printing. Exits `1` when the report is not ok.
- `badge` renders a deterministic shields-style SVG. The left side is `--label` (default `dsh-app-sdk`), the right side is `verified` on green when `report.ok` is true, otherwise `not verified` on red. Text is XML-escaped.
- `matrix` renders a self-contained static HTML matrix (plugin × DSH version × SDK version) from one or more reports. Rows are `package@version` + plugin id, columns are `SDK <sdk> · DSH <client>[/<runtime>]`, cells show `PASS`/`FAIL`, the failure code and verified-tool/context counts. Inline CSS only, no scripts, links or external resources; all text is HTML-escaped and output is deterministic. With `--dir`, every `*.json` file that is a schemaVersion 1 report is included and other JSON files are skipped.
- `--output`/`--report` write through a temporary file + rename (atomic, mode `0644`); parent directories are created. `badge`/`matrix` print to stdout without `--output`; `report` prints unless `--output` is given; `test` always prints its summary/JSON and additionally writes `--report`.
- Exit codes: `0` success, `1` report not ok or invalid input. Errors are printed to stderr as `{"ok":false,"code":"...","message":"..."}`.

Manifest entries and probes follow the SDK plugin manifest format (`id`, `package`, `version`, `tools`, optional `contextIncludes`, `probe`). See the [SDK plugin docs](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-api.md) and `examples/plugin-kit/` in the repository for ready-to-run manifests and generated reports, badges and matrix.

### Trust and safety

`dsh-plugin test`/`report` execute third-party plugin code inside the DSH child process, under the same credential-isolation model as the SDK: model keys and host secrets stay in the host, and only declared plugin probes are run against a scripted local model. The manifest is reviewed before plugins load; a plugin that declares a tool or capability it does not register fails closed. Reports contain only declared identifiers, tool names, fixed error codes and environment versions — never prompts, tool arguments or outputs. Only run manifests you trust and review reports before publishing them.

## Report schema

```jsonc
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
    { "index": 0, "id": "calculator", "package": "dsh-plugin-calculator", "version": "0.2.1",
      "ok": true, "code": "PASS", "toolCount": 4,
      "verifiedTools": ["evaluate_expression"], "contextChecks": 0 }
  ],
  "combined": { "ok": true, "code": "PASS", "toolCount": 4,
    "verifiedTools": ["evaluate_expression"], "contextChecks": 0 }
}
```

A malformed manifest entry becomes `{ "index": n, "ok": false, "code": "INVALID_MANIFEST" }`; the combined check is then `SKIPPED_INVALID_MANIFEST`.

## Programmatic API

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

Re-exported helpers from the SDK (`pluginEnvironment`, `pluginReport`, `pluginReportMarkdown`, `parsePluginReport`, `readPluginReport`, `verifyPluginManifest`, `verifyPluginEntries`) are documented in the [SDK docs](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-kit.md).

## License

MIT
