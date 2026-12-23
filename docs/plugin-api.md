# DSH plugin API

To call an installed tool, select its approved package with [loadApprovedPlugins](#loadapprovedplugins) and pass the result to [callPluginTool](#callplugintool). To find a new plugin, start with [searchPluginDirectory](#searchplugindirectory), review the code and pin the source before installing.

Use Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+) and SDK 0.12.0. Follow the [community plugin guide](community.md) to prepare both npm dependencies and `plugins.json`. Put this import at the top of an adjacent `.mjs` file. Examples using `approved` share the value from the second section.

```js
import * as sdk from '@yuhangwu97/dsh-app-sdk'
import * as runtime from '@yuhangwu97/dsh-app-sdk/runtime'
import * as tooling from '@yuhangwu97/dsh-app-sdk/tooling'
```

**Execution boundary** — Searches and local resolution do not run plugins. Inspection, tool discovery, calls and trusted installs execute third-party code. `trust: true` records the host's review. Restrict the process's file, network and secret access separately, and authorize the tenant and user before each business operation. Handle `sdk.AppError` by `error.code` and rethrow unknown errors.

## loadPlugins

`loadPlugins(file: string | URL): Promise<Plugin[]>`

Resolve every entry in a local manifest. Pass a path relative to the working directory, an absolute path or a `file:` URL. The nonempty array specifies a unique `id`, `package`, exact `version` and `tools` per entry. Optional fields include `config`, `contextIncludes` and `probe`.

Regular dependencies resolve relative to the manifest. Rows with `community` use the project's `.dsh-plugins/` only. Each `Plugin` has `id`, `entry`, `tools` and optional `bundle`, `config` and `contextIncludes`. This step skips installation and probes. Check `INVALID_INPUT` for a malformed manifest and `PLUGIN_CAPABILITY_MISSING` for missing packages or version mismatches.

```js
const plugins = await runtime.loadPlugins(new URL('./plugins.json', import.meta.url))
console.log(plugins.map(p => p.id))
```

## loadApprovedPlugins

`loadApprovedPlugins(file: string | URL, options: ApprovedPluginOptions): Promise<Plugin[]>`

Validate the entire manifest and resolve only installed tool plugins in `allow`. Require `trust: true` and a nonempty map from `package@exact-version` or `github:owner/repo[/dir]#commit` with a full 40-digit commit hash to each package's complete tool list in any order. Use `loadPlugins` separately for context-only plugins.

Missing packages or tools raise `PLUGIN_CAPABILITY_MISSING`, extra declared tools raise `UNEXPECTED_TOOL` and ambiguous pins raise `PLUGIN_CONFLICT`. Reconcile the manifest with the review record before changing a grant.

```js
const approved = await runtime.loadApprovedPlugins('./plugins.json', {
  trust: true,
  allow: { 'dsh-calc-tool@0.1.0': ['calc'] }
})
```

## loadDshPlugin

`loadDshPlugin(source: string | URL, options: DshPluginOptions & { tools: readonly string[] }): Promise<Plugin>`

Resolve one installed package name without a version, local package directory or `.js`, `.mjs` or `.cjs` entry. `from` anchors package resolution and defaults to the working directory. The mount, package or filename supplies the default `id`. Optional `version` checks an exact package version and cannot verify a standalone script. `config` overrides patch settings.

Supply the complete unique `tools` list. For context-only plugins use `tools: []` with an expected `contextIncludes` marker. The returned descriptor is verified on startup, for example at `agent.ready()`. Expect `PLUGIN_CAPABILITY_MISSING` on version mismatch and possible `INVALID_INPUT` for complex Cordis patches.

```js
const calculator = await sdk.loadDshPlugin('dsh-calc-tool', {
  from: import.meta.url, version: '0.1.0', tools: ['calc']
})
```

## inspectDshPlugin

`inspectDshPlugin(source: string | URL, options?: DshPluginOptions)`

Run the plugin in a real `sdk-minimal` child process and inspect registrations without a remote model. Use the source and options from `loadDshPlugin`, omitting `tools`. The timeout is fixed at 30 seconds.

The promise resolves to `profile`, `id`, `package`, `version`, `tools` and `contextChecked`. Standalone files have null package and version fields. A missing marker or zero tools without a requested marker raises `PLUGIN_CAPABILITY_MISSING`. Duplicate or invalid tool names raise `UNEXPECTED_TOOL`.

```js
const info = await runtime.inspectDshPlugin('dsh-calc-tool', { version: '0.1.0' })
console.log(info.profile, info.tools)
```

## describePluginTools

`describePluginTools(plugins: readonly Plugin[], options?: PluginCallOptions): Promise<PluginToolInfo[]>`

Start every supplied plugin, checking tools and context without requesting a tool call. Returns an array of `{ name, description, inputSchema }` sorted by name. Pass an optional `signal: AbortSignal` to cancel. `timeoutMs` defaults to 30,000 and accepts integers from 1 to 2,147,483,647. Cancellation raises `ABORTED`. If registrations differ from the manifest, inspect the changed package separately.

```js
const tools = await tooling.describePluginTools(approved, { timeoutMs: 30000 })
console.log(tools.find(t => t.name === 'calc')?.inputSchema)
```

## callPluginTool

`callPluginTool(plugins: readonly Plugin[], name: string, args: Record<string, unknown>, options?: PluginCallOptions): Promise<{ tool: string, text: string }>`

Invoke one declared tool with a local scripted model. Supply the tool `name` and a schema-valid JSON object in `args`, up to 64,000 serialized bytes. Timeout and cancellation follow `describePluginTools`. **Every supplied plugin starts**, so pass only the packages needed. The result contains the tool name and its matching text receipt.

```js
const receipt = await tooling.callPluginTool(approved, 'calc', {
  expression: '1280 * 0.85'
})
console.log(receipt.text) // 1280 * 0.85 = 1088
```

| Code | Recovery |
| --- | --- |
| `DENIED` | Check that a selected plugin declares the tool. |
| `INVALID_INPUT` | Compare keys, types and size against `inputSchema`. |
| `INVALID_OUTPUT` | Check schema support and require text-only results. |
| `TOOL_FAILED` | Investigate the tool failure and redact sensitive logs. |
| `MISSING_RECEIPT` | No unique matching receipt arrived. Reconcile writes before retrying, including after cancellation. |

## loadProfilePlugins

`loadProfilePlugins(directory: string | URL): Promise<Plugin[]>`

Pass a local DSH profile directory or its `file:` URL. Returns plugin descriptors with bundle defaults. In `package.json`, `dsh.profile.bundles` must start with `@deepseek-ai/dsh-sdk-minimal` followed by at least one [supported package](../examples/plugins.json). Pin its exact dependency version and install directly under that directory's `node_modules`.

Both `cordis.yml` and `cordis.patch.yml` must contain `[]` after comments are removed. On `INVALID_INPUT` check dependencies and patches. Review custom settings and load those plugins explicitly.

```js
const profilePlugins = await tooling.loadProfilePlugins('./my-dsh-profile')
```

## searchPlugins

`searchPlugins(query?: string)`

Search the built-in catalog synchronously and offline. An empty query, the default, returns all entries. Matching is case-insensitive by substring across ID, package, summary and tools. Each result has `{ id, package, version, tools, summary, profile }` with profile `sdk-minimal`. An empty array means no match. Try the community directory for broader coverage.

```js
console.log(tooling.searchPlugins('calc'))
```

## searchPluginDirectory

`searchPluginDirectory(query?: string, options?: PluginDirectoryOptions)`

Read the public format-1 market and GitHub feeds by default and match locally. Setting `index` or `githubIndex` restricts reads to the explicitly supplied sources. Use local files, HTTPS or loopback HTTP.

This method and the next two searches share pagination. `query` defaults to empty and allows up to 512 characters. `limit` defaults to 20 within 1–100, `offset` to 0, and `timeoutMs` to 20,000 per feed. Pass `signal` to cancel.

The promise returns `indexed` (index size), `total` (matching count), `offset`, `matches` (page) and `unavailable` (failed feeds). Two failed feeds raise `RUNTIME_FAILED`. A single requested feed propagates its own error. Entries with null `selector` are for browsing only.

```js
const page = await tooling.searchPluginDirectory('calc', { index: './index.json', limit: 5 })
console.log(page.total, page.unavailable, page.matches)
```

Pass `{ index: tooling.dshWorksIndex }` alone for the [DSH Works registry](ecosystem.md). This source defaults to 60 seconds and a 64 MiB decoded limit. Exact package matches come first, then results by optional repository `stars` descending. Stars never grant access.

## searchCommunityPlugins

`searchCommunityPlugins(query?: string, options?: CommunitySearchOptions)`

Search only the format-1 market. `index` defaults to `tooling.defaultCommunityIndex`. Use the paging and timeouts from `searchPluginDirectory`. `exact` defaults to false and requires a nonempty package name when enabled. Set `version` for an exact release or omit it to prefer stable versions.

Resolves to `{ indexed, total, offset, matches: CommunityPluginMatch[] }`. `compatible` reflects only the listed DSH engine constraint. Check `unavailableReason` for a null `selector`. Invalid options raise `INVALID_INPUT`.

```js
const releases = await tooling.searchCommunityPlugins('dsh-calc-tool', {
  exact: true, version: '0.1.0'
})
console.log(releases.matches)
```

## searchGithubPlugins

`searchGithubPlugins(query?: string, options?: GithubSearchOptions)`

Search only the GitHub feed. Set `index` here, defaulting to `tooling.defaultGithubIndex`. Paging, timeout and cancellation follow `searchPluginDirectory`. Resolves to `{ indexed, total, offset, matches: GithubPluginMatch[] }`. Names can repeat, so verify `repository`. Skip null selectors. The listed `version` is moving `HEAD`. Preview and review the resolved commit before installing.

```js
const repos = await tooling.searchGithubPlugins('calendar', { limit: 5 })
console.log(repos.matches.map(m => [m.repository, m.selector]))
```

## searchPluginMarket

`searchPluginMarket(file: string | URL, query: string, limit?: number)`

Read a local format-1 file up to 32 MiB. Supply a nonblank `query`. All search terms must match. `limit` defaults to 20 within 1–100. Resolves to `{ indexed, total, matches: MarketMatch[] }`. A matching built-in pin supplies `catalogId`, otherwise it is null. For `INVALID_INPUT` check the file format, query and limit.

```js
const market = await tooling.searchPluginMarket('./index.json', 'calc', 5)
console.log(market.matches)
```

## installCommunityPlugin

`installCommunityPlugin(input: string, options?: CommunityInstallOptions)`

Supply an npm package name, exact npm release or GitHub selector. A bare name queries the market. An exact release skips it by default. `index` applies only to npm sources. `directory` defaults to the working directory. Optional settings include `id`, `config` and `contextIncludes`. Use a separate directory to avoid duplicate registrations with earlier project dependencies.

- `dryRun: true` may fetch metadata. It resolves to a plan with `selector`, `manifest` and `executesPlugin: false` without writing files or running the plugin.
- Actual installation requires `trust: true` or raises `DENIED`. It installs under `.dsh-plugins/`, runs discovery and updates `plugins.json`. The result includes `added`, `id`, `package`, `version`, `tools`, `contextChecked` and the pin. Check existing entries on `PLUGIN_CONFLICT`.

```js
const plan = await tooling.installCommunityPlugin('dsh-calc-tool@0.1.0', {
  directory: './plugin-demo', dryRun: true
})
console.log(plan.selector, plan.manifest)
```

## restoreCommunityPlugins

`restoreCommunityPlugins(options?: Pick<CommunityInstallOptions, 'directory' | 'trust' | 'dryRun'>)`

Read an existing `plugins.json` under `directory` (default working directory) and restore pinned `community` entries sequentially. Use your package manager for ordinary npm dependencies. Preview with `dryRun: true`, then run with `trust: true` after review. The promise resolves to `{ plugins }` with one installation result per item. Earlier successes persist on failure. Inspect the files and manifest before continuing.

```js
const restore = await tooling.restoreCommunityPlugins({
  directory: './plugin-demo', dryRun: true
})
console.log(restore.plugins)
```

## checkPluginBatch

`checkPluginBatch(input: readonly PluginBatchEntry[], options?: PluginBatchOptions)`

Supply 1–100 unique exact selectors in a batch up to 4 MiB. Each item accepts `config` and `contextIncludes`. Pair `tool` with `args` for a call and optionally add `expectedText` to compare the result. `concurrency` defaults to 2 and allows 1–4.

Both `trust` and `call` default to false, producing a `dsh-batch-plan/1` plan. Enable `trust` to install and discover in temporary projects. Also enable `call` to execute declared calls. Using `call` alone raises `INVALID_INPUT`. For `dsh-batch/1` execution reports check `ok`, `summary` and ordered `results`, including each item's `stages` and `errorCode`. Temporary directories do not restrict host access. See [plugin compatibility](plugin-compatibility.md).

```js
const batch = await tooling.checkPluginBatch([{
  selector: 'dsh-calc-tool@0.1.0',
  tool: 'calc',
  args: { expression: '1280 * 0.85' },
  expectedText: '1280 * 0.85 = 1088'
}])
console.log(batch.mode, batch.ok)
```
