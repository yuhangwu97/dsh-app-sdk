import { isPlainObject, MAX_SUMMARY_CHARS, SECRET_KEY } from './internal.js'

/** Bounded, secret-key-redacted argument excerpt for reviewer-facing summaries. Non-secret notes are shown. */
export function summarizeArgs(args: unknown): string {
  if (!isPlainObject(args)) return ''
  const parts: string[] = []
  for (const key of Object.keys(args).slice(0, 8)) {
    if (SECRET_KEY.test(key)) {
      parts.push(key + '=[redacted]')
      continue
    }
    const value = args[key]
    if (typeof value === 'string') {
      const shown = value.length > 80 ? value.slice(0, 77) + '...' : value
      parts.push(key + '=' + shown)
    } else if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
      parts.push(key + '=' + String(value))
    } else {
      parts.push(key + '=[object]')
    }
  }
  const text = parts.join(', ')
  return text.length > 300 ? text.slice(0, 297) + '...' : text
}

/** Default reviewer summary: "Approve <tool>: <excerpt>" (bounded, redacted). */
export function defaultSummary(tool: string, input: unknown): string {
  const excerpt = summarizeArgs(input)
  return ('Approve ' + tool + (excerpt ? ': ' + excerpt : '')).slice(0, MAX_SUMMARY_CHARS)
}
