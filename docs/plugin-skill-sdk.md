# Plugin and Skill SDK: definitions, registries, compatibility and self-tests

Author-defined Skills and plugins as versioned, bounded, secret-screened definitions with registries, compatibility checks and host-driven self-tests. **Status (Unreleased on `main`):** library in tree, `/runtime` exports; root exports stay 18; **hot reload is NOT implemented**; 0.13.0 release-candidate branch predates this batch.

## 1. API (`@yuhangwu97/dsh-app-sdk/runtime`)

- **Skills:** `defineSkill` (name/description/instructions/allowedTools/version/license/compatibility/metadata/resources/scripts/permissions/tags; secret-screened; frozen + registered for `createAgent`); literal `renderSkill`/`skillInstructions` (no templating); `skillFromMarkdown` (SKILL.md subset; no version/resources/etc.); `markSkill`; `evaluateSkill`/`runSkillEval` (declared allowed-tools vs actual calls, expected tools declared+called, bounds, no model/network).
- **Registries:** `createSkillRegistry`/`createPluginRegistry` (versions/CAS `REVISION_CONFLICT`, stable/rollback pointer, tenant fallback, list/remove, atomic 0600 JSON file; single-process, no cross-process lock; no canary).
- **Plugins:** `definePlugin` (id/entry/bundle/tools/contextIncludes/config secret-screened JSON/permissions descriptive/dependencies/compat/skills; structural — **no module import or sandbox**); `pluginDescriptor` (config omitted); `checkPluginCompatibility`/`assertPluginCompatibility`/`satisfiesVersionRange` (range subset; env map; `NOT_CONFIGURED` on mismatch); `validatePlugin`/`runPluginSelfTest`/`createPluginTestHarness` (host probe/fake tools; no import/network).
- **Hot reload:** not implemented — host/CLI re-parses/re-defines → publish new version → resolve/rollback; module loading uses existing `loadPlugins`/`loadDshPlugin`.

## 2. Limitations

- Permissions/allowed-tools are descriptive only; host retains authorization; no sandbox/isolation; plugin `entry` is not imported by the SDK.
- Registries are single-process JSON files (no cross-process lock, no canary); no distributed/remote registry.
- Hot reload is not implemented (re-parse/re-define + publish new version + resolve/rollback); existing plugin loading stays `loadPlugins`/`loadDshPlugin`.
- Skill templates are literal (`{{var}}` templating not applied here; use prompt definitions for templating); `skillFromMarkdown` supports a SKILL.md subset only.
- No plugin marketplace/dependency installer; compatibility is a version-range subset, not runtime proof.
- Tests: `test/plugin-skill-sdk.test.mjs` (10). See also [Plugin development](plugin-development.md) · [DSH plugins](dsh.md) · [Definitions](definitions.md).
