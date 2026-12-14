import { validSource } from './starter.js'

const record = (value) => value && typeof value === 'object' && !Array.isArray(value)
const bytes = (value) => new TextEncoder().encode(JSON.stringify(value)).length
const fixtureKeys = new Set([
  'selector',
  'tool',
  'args',
  'expectedText',
  'config',
  'contextIncludes',
])
const id = (selector) =>
  selector
    .replace(/^github:[^/]+\/[^/#]+/, (s) => s.toLowerCase())
    .replace(/#[\da-f]{40}$/i, (s) => s.toLowerCase())
const pinned = (selector) =>
  validSource(selector) && (!selector.startsWith('github:') || selector.includes('#'))

// Local editing accepts private exact pins. The SDK repeats preflight on the host.
export function validManifest(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 100 || bytes(rows) > 4194304)
    return false
  const unique = new Set()
  for (const r of rows) {
    if (!record(r) || Object.keys(r).some((k) => !fixtureKeys.has(k)) || !pinned(r.selector))
      return false
    const key = id(r.selector)
    if (unique.has(key)) return false
    unique.add(key)
    if (r.config !== undefined && !record(r.config)) return false
    if (
      r.contextIncludes !== undefined &&
      (typeof r.contextIncludes !== 'string' ||
        !r.contextIncludes.trim() ||
        r.contextIncludes.length > 4096)
    )
      return false
    if (r.tool === undefined) {
      if (r.args !== undefined || r.expectedText !== undefined) return false
      continue
    }
    if (
      typeof r.tool !== 'string' ||
      !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(r.tool) ||
      !record(r.args) ||
      bytes(r.args) > 64000
    )
      return false
    if (
      r.expectedText !== undefined &&
      (typeof r.expectedText !== 'string' || r.expectedText.length > 64000)
    )
      return false
  }
  return true
}

export function validBatch(r, validReport) {
  if (
    !record(r) ||
    r.schema !== 'dsh-batch/1' ||
    !['discover', 'call'].includes(r.mode) ||
    !Array.isArray(r.results) ||
    !r.results.length ||
    r.results.length > 100 ||
    !record(r.summary) ||
    typeof r.checkedAt !== 'string' ||
    !Number.isFinite(Date.parse(r.checkedAt)) ||
    !Number.isInteger(r.concurrency) ||
    r.concurrency < 1 ||
    r.concurrency > 4
  )
    return false
  const unique = new Set()
  const counts = {
    total: r.results.length,
    installed: 0,
    discovered: 0,
    matched: 0,
    executed: 0,
    skipped: 0,
    failed: 0,
  }
  for (const row of r.results) {
    if (
      !validReport(row) ||
      row.sdk !== r.sdk ||
      row.node !== r.node ||
      row.client !== 'node' ||
      (r.mode === 'discover' && row.tool !== null) ||
      !pinned(row.selector)
    )
      return false
    const key = id(row.selector)
    if (unique.has(key)) return false
    unique.add(key)
    const { install, discovery, call } = row.stages
    const failed =
      install === 'fail'
        ? 'install'
        : discovery === 'fail'
          ? 'discovery'
          : call === 'fail'
            ? 'call'
            : null
    const codes = {
      install: ['INSTALL_FAILED'],
      discovery: ['DISCOVERY_FAILED', 'TOOL_NOT_FOUND'],
      call: ['CALL_FAILED', 'OUTPUT_MISMATCH'],
    }
    if (install === 'fail' && (row.tools.length || row.contextChecked)) return false
    if (row.errorCode === 'TOOL_NOT_FOUND' && (!row.tool || row.tools.includes(row.tool)))
      return false
    if (
      row.errorCode !== 'CLEANUP_FAILED' &&
      (failed ? !codes[failed].includes(row.errorCode) : row.errorCode !== undefined)
    )
      return false
    if (row.errorCode) counts.failed++
    if (install === 'pass') counts.installed++
    if (discovery === 'pass') counts.discovered++
    if (call === 'pass') counts.matched++
    if (call === 'executed') counts.executed++
    if (call === 'skip') counts.skipped++
  }
  return (
    r.ok === (counts.failed === 0) &&
    Object.keys(counts).every((key) => counts[key] === r.summary[key])
  )
}
