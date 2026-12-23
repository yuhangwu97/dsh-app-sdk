# Load DSH extensions once

## loadExtensions

Prepare extensions at startup and spread the returned `skills`, `plugins` and `tools` into [createApp](composed-app.en.md#createapp). Existing applications can still supply these fields individually. A later field with the same name replaces the whole array.

`loadExtensions` also accepts a `dsh.extensions.json` path or `file:` URL. `createAgent({ extensions })` and preset `createApp({ extensions })` load the same file lazily for you (see [dsh.extensions.json](#dshextensionsjson)).

```ts
import { createApp, loadExtensions } from '@yuhangwu97/dsh-app-sdk/app'

const extensions = await loadExtensions({
  skills: [new URL('./skills/returns/SKILL.md', import.meta.url)],
  plugins: [{
    source: 'dsh-plugin-calculator', version: '0.2.1', from: import.meta.url, trust: true,
    tools: ['basic_arithmetic', 'scientific_calculation', 'unit_conversion', 'evaluate_expression'],
  }],
  tools: [lookupOrder],
})
const app = await createApp({ tenant, authenticate, model, ...extensions })
```

Supply the tenant, authentication, model and a host-authorized `lookupOrder` tool. Each extension group is optional.

| Field | What to supply |
| --- | --- |
| `skills` | Up to eight distinct local Skill files. Instructions grant no permissions. |
| `plugins` | Reviewed installed packages or package directories. Require `trust: true`, an exact version and the full tool inventory. Context-only plugins use `tools: []` and `contextIncludes`. |
| `manifests` | Entries with `file`, `trust: true` and an `allow` map of exact pins to complete tool inventories. Unapproved rows are skipped. |
| `tools` | Values returned by `tool`, `mcpTool` or [openapi](openapi-tools.en.md). The host owns MCP connections and permissions. Configure [approvals](tool-approval.en.md) for protected writes. |
| `mcp` | Reviewed MCP servers with explicit `tools` and an `allow` tenant/user policy, loaded into host tools without host functions. Use programmatic `mcpTool` for custom grants. |

## dsh.extensions.json

`loadExtensions` accepts a path or `file:` URL to a local `dsh.extensions.json` file (JSON, at most 1 MiB; new in `0.12.0`). Relative skill, plugin, manifest paths and an MCP server's `cwd` resolve against the config file directory; package names stay bare. `tools` cannot be expressed in JSON and is rejected as an unknown key. Unknown keys and versions other than `1` fail with `INVALID_INPUT`. `createAgent({ extensions })` loads lazily and retries after a failed load or merge (success is cached for the agent lifetime). `createApp` non-preset composed configs accept the same `extensions` value (presets already support it; single-operation `mode` configs reject `extensions` as an unknown field). Extensions load before compose and merge like `createAgent`: tools are callable in `run`/`generate`/`stream` and may be listed in `requiredTools`; extension skills add prompt instructions (so `publicText` must stay off); duplicate tool/plugin/skill names and missing plugin capabilities fail with `INVALID_INPUT`; approval-capable extension tools still require `approvals`; an extension load failure rejects `createApp` before any runtime is built. A relative MCP `cwd` resolves against the config file directory (programmatic `mcp` entries keep their caller-provided `cwd`; absolute paths stay unchanged). MCP connections and tool calls honor `AbortSignal` (aborted operations fail with `ABORTED` and close transports); the MCP SDK loads lazily only when an MCP extension is used.

```json
{
  "version": 1,
  "skills": ["./skills/returns"],
  "manifests": [{
    "file": "./plugins.json",
    "trust": true,
    "allow": { "dsh-calc-tool@0.1.0": ["calc"] }
  }],
  "mcp": [{
    "id": "orders",
    "url": "https://mcp.example.com/mcp",
    "tools": [{ "name": "lookup_order", "remoteName": "orders.lookup" }],
    "allow": { "tenants": ["shop"], "users": ["lin"] }
  }]
}
```

Create and extend the file with the CLI:

```sh
npx --no-install dsh-app add skill ./skills/returns
npx --no-install dsh-app add mcp https://mcp.example.com/mcp --tools lookup_order --id orders
npx --no-install dsh-app add plugin dsh-calc-tool@0.1.0 --dry-run   # review, then --trust
```

`add mcp` connects to the server, probes its tools and records the entry with `allow: { tenants: ["local"] }`; `--tools` filters by remote tool name. `add plugin` writes the reviewed pin to `plugins.json`, which `dsh.extensions.json` references through `manifests`. JSON entries cannot express host functions or per-caller grants; use programmatic `loadExtensions`/`mcpTool` for custom authorization. CLI writes to `dsh.extensions.json` (`add skill`, `add mcp`, `add plugin --trust --config`) serialize on an exclusive `<config>.lock` file (`open` with `wx`, mode `0600`; 20 ms backoff; about 2 seconds wait timeout → fixed `INVALID_INPUT` with a retry hint; a lock older than 30 seconds or a non-regular lock is cleaned). Slow work (the new Skill load, MCP probe or plugin install) happens before the lock; inside the lock the CLI re-reads the latest config, validates duplicates and others' entries, and saves atomically, so concurrent additions no longer lose entries and plugin registration merges config changes made during install (duplicate IDs/source/tools still fail with `INVALID_INPUT`). Global `--json`/`--markdown` flags are stripped only before a literal `--`: `dsh-app add mcp <cmd> ... -- --json` passes `--json` to the MCP server args, while trailing global flags before `--` still work. The config-update helper and lock constants are exported from `src/tooling/extensions-file.ts` (used by the CLI); `/tooling` re-exports `PLUGIN_FILE_MAX_BYTES` and the other plugin verification helpers.

Load the file once and pass it to the runtime:

```js
import { createAgent, loadExtensions } from '@yuhangwu97/dsh-app-sdk'

const agent = createAgent({ extensions: './dsh.extensions.json', model: 'deepseek' })
const extensions = await loadExtensions('./dsh.extensions.json')
```

`createAgent` loads `extensions` lazily once before `ready()`, `run()`, `stream()` or `generate()`. Preset apps accept `extensions: './dsh.extensions.json'` in `createApp`. See [DSH plugins](dsh.md#one-config-for-skills-plugins-and-mcp), [MCP](mcp.md#add-an-mcp-server-from-the-cli) and [Migrating from 0.12 to 1.0](migration-0.12-to-1.0.md).

Resolution rejects duplicate plugin IDs, Skill names and tool names. The loader does no marketplace discovery or installation. The runtime checks actual plugin registration. Native plugins execute third-party code. Review packages, dependencies and configuration before enabling them. Keep paths and trust policy outside requests. Use host-managed tools for writes requiring approval. Native plugins have no automatic approval gate.

After installing development dependencies and building the checkout, review [the manifest](../examples/plugins.json) and calculator dependencies. Run `node examples/app-extensions.mjs --trust` only after review. The [offline example](../examples/app-extensions.mjs) loads a returns Skill, selects the calculator and queries a local MCP stand-in. Look for four days remaining, revision 7 and a `lookup_order` receipt.
