/**
 * Programmatic API for @yuhangwu97/dsh-app-plugin-kit.
 *
 * `runTests`/`makeReport` execute DSH plugin probes through the core SDK and
 * return a schemaVersion 1 compatibility report (the same shape used by
 * `dsh-plugin test|report`). `renderBadgeSvg` and `renderMatrixHtml` are pure,
 * deterministic renderers over those reports.
 */
import {
  pluginEnvironment,
  pluginReport,
  resolvePluginReportInput,
  type PluginEnvironment,
  type PluginReport,
} from '@yuhangwu97/dsh-app-sdk/tooling'

export type {
  PluginCheck,
  PluginCheckRow,
  PluginEnvironment,
  PluginReport,
  PluginReportRow,
  PluginVerifyResult,
} from '@yuhangwu97/dsh-app-sdk/tooling'
export {
  parsePluginReport,
  pluginEnvironment,
  pluginReport,
  pluginReportMarkdown,
  readPluginReport,
  verifyPluginEntries,
  verifyPluginManifest,
} from '@yuhangwu97/dsh-app-sdk/tooling'
export { renderBadgeSvg, type BadgeOptions } from './badge.js'
export { renderMatrixHtml, type MatrixOptions } from './matrix.js'

/** Manifest file, profile directory, or an explicit `{ manifest }` / `{ profile }` source. */
export type PluginSource = string | URL | { manifest?: string | URL; profile?: string | URL }

export interface RunTestsOptions {
  /** Override the recorded environment (defaults to the installed DSH/SDK versions). */
  environment?: PluginEnvironment
}

/**
 * Validate the manifest (or sdk-minimal profile), load the plugins in a local
 * DSH runtime, run every declared probe and return the compatibility report.
 * Third-party plugin code executes in the DSH child process.
 */
export async function runTests(source: PluginSource, options: RunTestsOptions = {}): Promise<PluginReport> {
  const input = typeof source === 'string' || source instanceof URL ? { manifest: source } : source
  const { file, data } = await resolvePluginReportInput(input)
  return pluginReport(file, data, options.environment ?? pluginEnvironment())
}

/** Alias of {@link runTests}, matching the CLI `report` vocabulary. */
export { runTests as makeReport }
