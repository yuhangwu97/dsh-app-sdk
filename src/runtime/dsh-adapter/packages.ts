/**
 * Upstream DeepSeek Harness package identities used outside of imports.
 *
 * Only modules in this directory (plus the `native` root entrypoint) may name
 * `@deepseek-ai/*` packages. Keep shared constants here so the import boundary
 * enforced by scripts/check-layers.mjs stays a single, auditable list.
 */

/** Profile bundle every DSH profile starts from. */
export const SDK_MINIMAL_BUNDLE = '@deepseek-ai/dsh-sdk-minimal'

/** Tool-authoring package that generated local plugins depend on. */
export const DSH_TOOLS_PACKAGE = '@deepseek-ai/dsh-tools'
