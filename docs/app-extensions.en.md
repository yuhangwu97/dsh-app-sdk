# Load DSH extensions once

## loadExtensions

Prepare extensions at startup and spread the returned `skills`, `plugins` and `tools` into [createApp](composed-app.en.md#createapp). Existing applications can still supply these fields individually. A later field with the same name replaces the whole array.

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
const app = createApp({ tenant, authenticate, model, ...extensions })
```

Supply the tenant, authentication, model and a host-authorized `lookupOrder` tool. Each extension group is optional.

| Field | What to supply |
| --- | --- |
| `skills` | Up to eight distinct local Skill files. Instructions grant no permissions. |
| `plugins` | Reviewed installed packages or package directories. Require `trust: true`, an exact version and the full tool inventory. Context-only plugins use `tools: []` and `contextIncludes`. |
| `manifests` | Entries with `file`, `trust: true` and an `allow` map of exact pins to complete tool inventories. Unapproved rows are skipped. |
| `tools` | Values returned by `tool`, `mcpTool` or [openapi](openapi-tools.en.md). The host owns MCP connections and permissions. Configure [approvals](tool-approval.en.md) for protected writes. |

Resolution rejects duplicate plugin IDs, Skill names and tool names. The loader does no marketplace discovery or installation. The runtime checks actual plugin registration. Native plugins execute third-party code. Review packages, dependencies and configuration before enabling them. Keep paths and trust policy outside requests. Use host-managed tools for writes requiring approval. Native plugins have no automatic approval gate.

After installing development dependencies and building the checkout, review [the manifest](../examples/plugins.json) and calculator dependencies. Run `node examples/app-extensions.mjs --trust` only after review. The [offline example](../examples/app-extensions.mjs) loads a returns Skill, selects the calculator and queries a local MCP stand-in. Look for four days remaining, revision 7 and a `lookup_order` receipt.
