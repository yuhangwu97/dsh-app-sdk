# DSH plugin compatibility reports

[Plugin kit](plugin-kit.md) covers the standalone `dsh-plugin` CLI for plugin authors and CI (`test`, `report`, `badge`, `matrix`).

Run a standalone check for every entry in a manifest, then check the whole set in one DSH runtime. This helps detect duplicate tool names, missing dependencies, missing context markers and probes that return unexpected results. Reports record the resolved DSH `client`/`runtime` versions; the SDK currently pins the optional DSH packages at `0.3.0-rc.4` (npm `latest`/`next` at the time of this upgrade). The catalog verification record in [plugin-catalog](plugin-catalog.md) lists the four plugins verified on DSH `0.3.0-rc.4`, `noatmark` (direct verify passes, bundle install fails discovery) and `decimal` (fails `RUNTIME_FAILED`); the last full six-plugin verification was on `0.2.2-rc.5`.

For package installation and native profile reuse, see [the plugin catalog](plugin-catalog.md).

## Reuse installed npm plugins

With `@yuhangwu97/dsh-app-sdk@0.14.0` installed in your project, you can keep plugins in your application lockfile. For example, [dsh-calc-tool](https://registry.npmjs.org/dsh-calc-tool/0.1.0) and [dsh-text-count](https://registry.npmjs.org/dsh-text-count/1.0.1) export their ESM entries without exporting `./package.json`. The SDK reads the package root relative to the manifest, checks its name, exact version, DSH requirements and bundle platform, then resolves the JavaScript entry. It prefers the import condition for packages with separate ESM and CommonJS entries.

In a fresh project with the SDK installed, review the packages and [example manifest](../examples/installed-plugins.json) first. Skip the install if both versions are already present. Merge entries into any existing manifest and keep each tool name unique.

```sh
npm install --save-exact --ignore-scripts dsh-calc-tool@0.1.0 dsh-text-count@1.0.1
cp -n node_modules/@yuhangwu97/dsh-app-sdk/examples/installed-plugins.json plugins.json
npx --no-install dsh-app plugins list --json
```

`resolved: true` means the local metadata and entry resolved. Listing never starts a plugin. Use [an explicit package and tool allowlist](community.md#limit-a-shared-manifest-to-approved-plugins) to select reviewed packages at startup. Calling `agent.ready()` runs plugin code and checks the registered tools.

After reviewing the code, you can call each tool with synthetic input in an isolated worker. These calls execute third-party JavaScript. Give the worker no secrets or access to private files. In particular, `count_text` can also accept a filesystem path. Do not expose it to arbitrary model input without a filesystem sandbox.

```sh
npx --no-install dsh-app plugins call calc '{"expression":"1280 * 0.85"}' --manifest plugins.json
npx --no-install dsh-app plugins call count_text '{"text":"企业应用 DeepSeek Harness"}' --manifest plugins.json
```

For these pins, the expected results are `1088` and `wordCount=6` (four Chinese characters and two English words).

Leave `community` unset for application dependencies. An entry with a `community` selector uses the isolated store only. Application dependencies can declare a single Cordis patch (a path or a one-item array) inserting just the package itself. Manifest config overrides patch defaults by key. For bundles with multiple patches, mounts or service changes, use [the isolated installer](community.md) without configuration overrides or [the native client](dsh.md).

## Run the sample

From the source checkout, install the locked dependencies and build once. The included probes use synthetic inputs and a local scripted model.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node dist/cli.js plugins report examples/plugins.json --markdown
node dist/cli.js plugins report examples/plugins.json --json
```

In a project that has the SDK installed, use `npx --no-install dsh-app plugins report ./plugins.json --json`. Run `plugins verify` for the original single combined check.

The report goes to stdout even when a plugin fails. Exit code 0 means all standalone checks and the combined check passed. Exit code 1 means at least one check failed or the command could not start. Invalid JSON, an empty list, an unreadable manifest and DSH version mismatches are startup errors reported on stderr. Manifest and report reads accept regular files up to 4 MiB only and never follow symlinks: a symlink, directory, missing or oversized file fails with a fixed `INVALID_INPUT` (label without path), while malformed JSON in the CLI still returns `INVALID_MANIFEST`; `readPluginReport` reports `INVALID_INPUT` (`Invalid plugin report`).

## Reuse the manifest in your application

Save this module alongside the same `plugins.json` you verified in the CLI. Callers may also pass an absolute path or a path relative to the working directory. The manifest location determines package resolution.

```js
import { createAgent } from '@yuhangwu97/dsh-app-sdk'
import { loadPlugins } from '@yuhangwu97/dsh-app-sdk/runtime'

const plugins = await loadPlugins(new URL('./plugins.json', import.meta.url))
const agent = createAgent({ plugins })
console.log(await agent.ready())
```

The loader reads local metadata and checks exact package versions. It never installs dependencies, imports plugin code or runs the manifest's probes. It returns runtime descriptors containing only the ID, resolved entry URL, tool names and optional context marker and config. The SDK uses the same resolution rules as the CLI. Calling `ready()` starts DSH and loads the selected plugin code.

Use a trusted deployment file. Do not accept manifest paths or plugin configuration from model outputs or end users. A malformed manifest, duplicate names or an invalid probe fails with `INVALID_INPUT`. An unavailable entry or mismatched version fails with `PLUGIN_CAPABILITY_MISSING`. Correct the manifest before retrying. No partial plugin set is returned.

## Add your plugin

1. Install an exact version of a trusted plugin and copy [the sample manifest](../examples/plugins.json) into your project. Package resolution starts at the manifest's directory. The package must expose a compiled JavaScript entry. Its metadata, patch and entry must stay within the package directory.
2. Set a unique `id`, the package name and its exact installed version. The SDK reserves `business-tools` and `app-llm-pi-ai`. List all tool names. A context-only plugin uses an empty tool list and a distinctive `contextIncludes` marker.
3. For an active check, supply a `probe` containing a declared `tool`, synthetic `args` and exact `expectedText`. The runner matches the actual tool result by call ID. Each entry supports one probe. A declared tool without a probe is checked for registration only.
4. Run the report with the plugins you expect to use together. A standalone pass followed by a combined failure indicates that the requested set needs investigation. The combined check uses the entire manifest in order. It does not try every subset.

**Only use harmless, repeatable probes.** Each plugin can be started multiple times. An enabled probe can run once in the standalone check and again in the combined check. Plugins execute code in the DSH subprocess and can make their own network requests. Review both the plugin and the manifest before running the command. This report does not certify a plugin as safe.

## Interpret and share results

JSON schema version 1 records the SDK, client, runtime, profile, Node version, platform and architecture. The `plugins` array follows manifest order with a zero-based `index`. Package versions in the rows are the requested versions. A pass requires an exact match. Each passing row includes `toolCount`, `verifiedTools` and `contextChecks`. The `combined` object describes the group result.

| Code | What to inspect |
| --- | --- |
| `INVALID_MANIFEST` | Fix the row at the given index. Valid entries are still checked. |
| `SKIPPED_INVALID_MANIFEST` | A malformed entry prevented testing the full group. |
| `INVALID_INPUT` | Check duplicate IDs, duplicate tool names and undeclared probe tools. |
| `PLUGIN_CAPABILITY_MISSING` | Check package installation, exact version, exported entry, expected tools and context marker. |
| `UNEXPECTED_TOOL` | Compare tool declarations with the actual plugin registration. |
| `MISSING_RECEIPT` | Check the exact expected text against the plugin's output for the given input. |

The report omits configuration values, probe arguments, expected and actual text, file paths and raw error messages. Package names, plugin IDs and verified tool names are visible in JSON. Review identifiers before sharing reports outside your team. A check applies only to the recorded environment and the tested capabilities.
