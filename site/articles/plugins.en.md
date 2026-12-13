A delivery system reports 2 kilometers, but a service ticket needs meters. Follow one DSH plugin from a repository search to a verified result of 2,000 meters.

## Download a starter from the directory

Starting from scratch? Choose an npm package or GitHub repository with an install source in the [plugin directory](https://yuhangwu97.github.io/dsh-app-sdk/preview/plugins/). Use the [setup guide](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/connect/) to generate and download a Node.js project. The page generates files. Third-party code runs locally. If you already have an SDK project, skip to the next section.

1. Unzip the project, open its directory and run `npm ci --ignore-scripts`. Check the source with `npm run preview`. Preview does not execute the plugin.
2. Review the code and dependencies before running `npm run setup -- --trust`. This step executes plugin code. For an unpinned GitHub source, include the full 40-character commit SHA in the setup command as shown by the preview.
3. Run `npm start` to inspect the registered tools and their inputs. Four tested plugins include sample calls. For other plugins, prepare `args.json` from the schema and replace `<tool>` in `npm run call -- <tool> args.json` with the registered name. For a missing tool, check its name and installed version. For input errors, check required fields and types.

## Identify the code that will run

Start in a project with [the SDK installed](../../docs/distribution.md). This example uses Node.js 24.9+ and a local scripted model. You can run it without a DeepSeek key.

```sh
npx --no-install dsh-app plugins search dsh-units --github --json
npx --no-install dsh-app plugins install github:TYEclipse/dsh-units --dry-run
```

The `selector` field holds the input for installation. A null value marks a listing as browse-only. Omit `--github` to search both the DSH market and the GitHub repository feed. The SDK downloads the indexes and matches keywords locally. Check `unavailable` in the response before concluding that a search covered both sources.

Preview resolves the default branch to a full commit SHA without writing to the project or executing the plugin. Branches move. We use [the tested commit](https://github.com/TYEclipse/dsh-units/tree/c2ddd12d56e3bc027eb72cb0e166f86e4417962b) below so you can inspect the exact code even if today's preview returns a different revision.

> **Review the code and its dependencies first.** Installation skips npm lifecycle scripts, but `--trust` starts DSH and runs plugin initialization. A plugin has the worker's access to files and the network. Use a restricted environment.

```sh
npx --no-install dsh-app plugins install github:TYEclipse/dsh-units#c2ddd12d56e3bc027eb72cb0e166f86e4417962b --trust
npx --no-install dsh-app plugins tools
npx --no-install dsh-app plugins call convert_unit '{"value":2,"from":"km","to":"m"}'
```

This revision registers four tools. The package name `dsh-units` identifies the plugin. Use the tool name `convert_unit` to request the conversion. Expect this CLI response.

```json
{
  "ok": true,
  "tool": "convert_unit",
  "text": "2 km = 2000 m (length, × 1000)"
}
```

## How the SDK discovers tools

The [installer](../../src/community-install.ts) stages dependencies in a separate directory and loads the plugin in the DSH `sdk-minimal` profile. It reads the registered tool names from a model request and checks for conflicts before updating `plugins.json`. The application keeps its original `package.json` and lockfile.

The manifest records the source, version and tool names. During a call, the SDK also reads the current parameter schema from the running plugin. Save this deployment check as `check-units.mjs` and run it with `node check-units.mjs`.

```js
import assert from 'node:assert/strict'
import { loadPlugins, callPluginTool } from '@yuhangwu97/dsh-app-sdk'

const plugins = await loadPlugins('./plugins.json')
const units = plugins.filter(p => p.id === 'dsh-units')
assert.equal(units.length, 1)

const result = await callPluginTool(units, 'convert_unit', {
  value: 2, from: 'km', to: 'm',
})
assert.equal(result.text, '2 km = 2000 m (length, × 1000)')
console.log(result)
```

A [direct call](../../src/plugin-call.ts) takes two turns in the same worker.

1. The first turn checks the registered tools against the manifest, validates the arguments against the target schema and requests one invocation.
2. The second pairs `tool_use` with `tool_result` by call ID. The SDK also checks that the execution log contains exactly one invocation of the requested tool before returning its text.

The assertion detects changes in output formatting. For billing, validate the numeric value, unit and precision in your business logic. Your service must still authorize access to the ticket. Fix the permitted tools in server code and keep arbitrary tool names and install sources out of public request parameters.

## Restrict discovery on a private network

For an npm plugin, preview an exact version. These commands assume that the team's DSH format-1 index, `approved-index.json`, contains the specified release.

```sh
npx --no-install dsh-app plugins search dsh-calc-tool --index ./approved-index.json
npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --index ./approved-index.json --dry-run
```

A custom index restricts search to that source. Pass `--index` to the install command as well to verify the listing. After reviewing the package, replace `--dry-run` with `--trust` to install it.

The index controls discovery. npm configuration determines where packages come from. An exact npm version without `--index` bypasses the directory check. Configure a registry mirror and egress controls for installations and restores on private networks.

## Verify a fresh deployment

Commit the reviewed `plugins.json` and `check-units.mjs` with the application. Check that the manifest contains no credentials. On the new machine, install application dependencies, preview the plan and restore the trusted plugins.

```sh
npx --no-install dsh-app plugins restore --dry-run
npx --no-install dsh-app plugins restore --trust
npx --no-install dsh-app plugins list --json
node check-units.mjs
```

Restore checks top-level versions or commits and tool names one entry at a time. Transitive dependencies may still change, which makes the behavioral check useful.

| Symptom | What to check |
| --- | --- |
| Partial restore | Look for `resolved: false` in `list --json`. With a valid manifest the CLI can still call a restored tool directly. Both `tools` and `loadPlugins` require every entry to resolve. |
| `PLUGIN_CAPABILITY_MISSING` | Check the entry point, platform and configuration. GitHub sources need a ready-to-run package. A context-only extension needs a `contextIncludes` marker. |
| `UNEXPECTED_TOOL` | Compare the manifest with the runtime tool names. Inspect dependency and configuration changes before approving more tools. |
| `MISSING_RECEIPT` or timeout | A write may have succeeded. Check the business record by transaction ID before deciding whether to retry. |

The [four-plugin example](../../examples/community.mjs) clears its private installation, restores the manifest and checks a real call for each plugin. See the [community guide](../../docs/community.md) for additional options.
