# Studio package: `@yuhangwu97/dsh-app-studio`

中文说明: [studio-package.zh-CN.md](studio-package.zh-CN.md)

Starting with `0.12.0`, the Studio console and enterprise verification code live in a separate npm package, [`@yuhangwu97/dsh-app-studio`](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-studio-0.12.0.tgz). The core SDK (`@yuhangwu97/dsh-app-sdk`) stays a small runtime library; Studio adds the admin console, tenant and publishing services, model gateway and ledger helpers, queues/schedules/webhooks, and the enterprise/production verifiers.

Plugin authoring and CI verification live in a separate package, [`@yuhangwu97/dsh-app-plugin-kit`](plugin-kit.md) (`dsh-plugin` CLI); it is not part of Studio.

The core SDK and Studio share version `0.12.0`. The core is published on npm; Studio is temporarily available from the matching GitHub Release archive while first npm publication is pending. In `0.11.0` Studio code shipped inside `@yuhangwu97/dsh-app-sdk`. Install exact matching versions, or build both packages from a source checkout (see below).

## Which package ships what

| Package | Ships | Use it for |
| --- | --- | --- |
| `@yuhangwu97/dsh-app-sdk` (core) | `dist`, `examples/templates`, `examples/plugins.json`, `examples/community-plugins.json`, `examples/dsh-plugins.json`, `examples/course.mjs`, `skills/dsh-app-sdk/SKILL.md`, `README.md`, `LICENSE` and `llms.txt` | Agents, tools, composed apps, knowledge, approvals, gateway APIs, plugin catalog/install/call, pilots, local debugger, migration and test CLIs |
| `@yuhangwu97/dsh-app-studio` (Studio) | `dist`, `console`, `enterprise-web` (including `NOTICE.txt` and `THIRD_PARTY_NOTICES.md`), `README.md`, `LICENSE` | Admin console (`createEnterpriseConsole`, `createConsoleHandler`, `createMultiTenantConsoleHandler`, `createPublishedAppHandler`, `startConsoleDemo`), connector design/releases, model gateway and ledgers, queues/schedules/webhooks, onboarding/SSO, enterprise/production verifiers |

The core npm tarball no longer includes `docs/`, `apps/`, most `examples/` or `skills/`. Documentation and examples remain in the [GitHub repository](https://github.com/yuhangwu97/dsh-app-sdk) and on the [documentation site](https://yuhangwu97.github.io/dsh-app-sdk/en/); links in the published README and `llms.txt` point to GitHub so they work from npm.

## Install

Node.js 22+ is required for the core SDK and Studio package installation/build; the DSH-backed runtime used by Studio demos and scripted/DeepSeek models requires Node.js `^24.22.3 || >=26.13.1` (recommended). Install Studio in the same project as the core SDK and use the same exact version:

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.12.0 https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-studio-0.12.0.tgz
```

Studio declares `@yuhangwu97/dsh-app-sdk` as an exact `0.12.0` dependency. To build and link both packages from a source checkout instead:

```sh
npm ci --ignore-scripts
npm run build
```

`npm run build` runs `build:core`, `build:studio` and `build:web`; the root devDependency `@yuhangwu97/dsh-app-studio: file:./studio` links the local package into `node_modules`, so `import '@yuhangwu97/dsh-app-studio'` and the CLI's dynamic Studio loading resolve to `studio/`. See [Install and distribute](distribution.md) for release archives and rollout guidance.

## CLI commands that require Studio

The `dsh-app` binary stays in the core package, but these commands dynamically load `@yuhangwu97/dsh-app-studio` and need it installed in the same project (or resolved from the workspace during development):

| Command | Purpose | Without Studio installed |
| --- | --- | --- |
| `dsh-app console --demo` / `--studio` | Loopback admin console and Studio workspace | `NOT_CONFIGURED`: `console requires @yuhangwu97/dsh-app-studio. Install the Studio package: npm install @yuhangwu97/dsh-app-studio` |
| `dsh-app verify --enterprise` | Offline enterprise verification report | Same `NOT_CONFIGURED` install hint (`verify --enterprise requires @yuhangwu97/dsh-app-studio. ...`) |
| `dsh-app verify --production` | Production checks report (local + target) | Same install hint (`verify --production requires ...`) |
| `dsh-app diagnose knowledge` / `diagnose knowledge-access` | Knowledge provider / access diagnostics | Same install hint |
| `dsh-app init enterprise <dir>` | Enterprise workbench scaffold using Studio `enterprise-web` assets | Same install hint; also requires a complete installation with `enterprise-web` assets and version `0.12.0` or newer |

### Enterprise workbench and third-party notices

The `enterprise-web/` workbench no longer deep-imports DSH client UI package sources at build time. Instead it vendors small, locally adapted MIT pieces (`AppFrame.tsx`, `DocumentTitle.tsx`, `columns.ts`, `AppFrame.module.css`, `HeroShell.module.css`, `control-row-layout.ts`, `message-clock.ts`; `frame-types.ts` is a hand-written local projection) from DeepSeek Harness 0.2.2-rc.5 client UI packages (vendored from that DSH version; the SDK's pinned optional DSH packages are `0.3.0-rc.4`). Each adapted file carries a header naming its upstream source and license; the full attribution and MIT text are in `studio/enterprise-web/THIRD_PARTY_NOTICES.md`, and React/React DOM/Scheduler remain covered by `NOTICE.txt`. The workbench UI links `/NOTICE.txt`, and the `enterprise-web` directory (including both notice files) ships in the Studio tarball. The workbench build depends only on esbuild, React and React DOM.

These commands stay in the core CLI and need no Studio package:

```sh
dsh-app doctor
dsh-app dev [./debug.mjs]
dsh-app test [pattern] [--json]
dsh-app migrate [dir] [--write] [--await]
dsh-app add plugin|skill|mcp ...
dsh-app plugins search|install|inspect|tools|call|batch|restore ...
dsh-app pilot [industry] [--json]
dsh-app init chat|office|hr|finance|inventory|procurement|sales|service|replenishment|general|knowledge|support|approval|returns|web|pilot-<industry> <dir>
```

When Studio is missing, install it with the exact version matching the core SDK (`npm install --save-exact https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-studio-0.12.0.tgz` for `0.12.0`) and re-run the command. If Studio resolves but lacks a required function or asset, the CLI reports `NOT_CONFIGURED` with `requires @yuhangwu97/dsh-app-studio@0.12.0 or newer` or `requires a complete @yuhangwu97/dsh-app-studio installation`. A project generated by `dsh-app init enterprise` pins Studio through a local archive (`file:./dsh-app-studio-0.12.0.tgz`) and includes `npm run studio`; keep that archive with the generated project. The [console guide](console.md), [Studio canvas guide](studio.md), [Docker deployment](studio-deploy.md), [enterprise verification](verification.md) and [production checks](production.md) were updated for the split.

## Imports: before and after

Console and enterprise APIs previously came from `@yuhangwu97/dsh-app-sdk/tooling`. They now come from the Studio package root; core `/tooling` keeps plugin catalog/search/install/call, pilots, the local debugger, `add`/`migrate`/`test` helpers and other core tooling.

```js
// 0.11.0 (and before the 0.12.0 split)
import { createEnterpriseConsole, createConsoleHandler, verifyEnterprise } from '@yuhangwu97/dsh-app-sdk/tooling'

// 0.12.0
import { createEnterpriseConsole, createConsoleHandler, verifyEnterprise } from '@yuhangwu97/dsh-app-studio'
```

Core imports stay the same:

```js
import { createAgent, createApp, tool, z } from '@yuhangwu97/dsh-app-sdk' // 18 root runtime exports
import { searchPlugins, callPluginTool, installCommunityPlugin } from '@yuhangwu97/dsh-app-sdk/tooling'
import { postgresKnowledge } from '@yuhangwu97/dsh-app-sdk/postgres'
```

The authoritative export list is `studio/src/index.ts` (the Studio package root). The full symbol-by-symbol mapping for the 0.12.0 split is in the [migration guide](migration-0.12-to-1.0.md#studio-package-migration). `dsh-app migrate` rewrites 0.12 root imports for the 1.0 layout **and** repoints core `/tooling` imports of Studio symbols to `@yuhangwu97/dsh-app-studio`; mixed imports are split so core `/tooling` symbols stay on `@yuhangwu97/dsh-app-sdk/tooling` and Studio symbols move to `@yuhangwu97/dsh-app-studio`. Core root and core subpath imports are otherwise unchanged. Review generated imports after running it.

### Package subpaths and internal bridge

- Core `@yuhangwu97/dsh-app-sdk` keeps its documented subpaths (`/app`, `/client`, `/runtime`, `/gateway`, `/tooling`, `/postgres`, `/capabilities`, ...) and also exports `./package.json` and an **explicit whitelist of 44 `./internal/<path>.js` entries** (61 `exports` entries total: root + 15 subpaths + `./package.json` + 44 internal) used by Studio's compiled imports. Studio's read-only **Capabilities** admin page and notification test endpoints use the public `/capabilities` subpath (see [Capabilities](capabilities.md)). There is no `./internal/*` wildcard: only the enumerated paths resolve. **The internal bridge is not public API and may change without notice.** Do not import `@yuhangwu97/dsh-app-sdk/internal/...` from applications; a new Studio internal import requires adding its path to the root `package.json` whitelist.
- Studio exposes only its package root (`.` → `dist/index.js`) and `./package.json`. Everything applications need is exported from `@yuhangwu97/dsh-app-studio`.
- Studio depends on `@yuhangwu97/dsh-app-sdk@0.12.0`; the core SDK does not depend on Studio at runtime (only the CLI dynamically loads Studio for the commands above, and the root development workspace links `studio/`).

## Related guides

- [Studio canvas and console API](studio.md) · [Console guide](console.md) · [Docker deployment](studio-deploy.md) · [Publishing](publishing.md)
- [Enterprise verification](verification.md) · [Production checks](production.md) · [Model gateway](model-gateway.md) · [Queues](queue.md) · [Schedules](schedules.md) · [Webhooks](webhooks.md)
- [Migration 0.12 → 1.0](migration-0.12-to-1.0.md) · [Install and distribute](distribution.md) · [Architecture](architecture.md)
