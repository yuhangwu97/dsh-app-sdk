/**
 * Compatibility re-export. Upstream DSH package names now live only in
 * `runtime/dsh-adapter/**`; new callers should import from there directly.
 */
export { dshNotConfigured, isMissingDshDependency, requireDsh } from './dsh-adapter/dependencies.js'
