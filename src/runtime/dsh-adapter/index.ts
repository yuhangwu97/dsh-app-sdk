/**
 * The only production directory allowed to name `@deepseek-ai/*` packages.
 *
 * Runtime and tooling code import these wrappers instead of the optional DSH
 * packages directly, so upstream coupling stays visible and mechanically
 * checked (scripts/check-layers.mjs, rule `deepseek-ai-import-boundary`).
 */
export * from './packages.js'
export * from './dependencies.js'
export * from './boot.js'
export * from './runtime.js'
export * from './versions.js'
export * from './market.js'
export * from './tools.js'
export * from './web.js'
export * from './credentials.js'
