import { parsePluginReport } from '@yuhangwu97/dsh-app-sdk/tooling'
import type { PluginReport } from '@yuhangwu97/dsh-app-sdk/tooling'

export interface BadgeOptions {
  /** Left-hand text. Defaults to `dsh-app-sdk`. */
  label?: string
}

const DEFAULT_LABEL = 'dsh-app-sdk'
const GREEN = '#4c1'
const RED = '#e05d44'
const GREY = '#555'

export function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function textWidth(text: string, minimum: number): number {
  // Deterministic estimate (no font metrics): 6.6px per character plus padding.
  return Math.max(minimum, 12 + Math.ceil([...text].length * 6.6))
}

/**
 * Render a deterministic shields-style SVG badge.
 * Left: the `--label` text (or `dsh-app-sdk`). Right: `verified` (green) when
 * the report `ok` flag is true, otherwise `not verified` (red).
 */
export function renderBadgeSvg(report: PluginReport, options: BadgeOptions = {}): string {
  const checked = parsePluginReport(report)
  const label = typeof options.label === 'string' && options.label.trim() ? options.label : DEFAULT_LABEL
  const right = checked.ok ? 'verified' : 'not verified'
  const color = checked.ok ? GREEN : RED
  const left = escapeXml(label)
  const value = escapeXml(right)
  const leftWidth = textWidth(label, 64)
  const rightWidth = textWidth(right, 64)
  const width = leftWidth + rightWidth
  const leftX = leftWidth / 2
  const rightX = leftWidth + rightWidth / 2
  const title = escapeXml(`${label}: ${right}`)
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" role="img" aria-label="${title}">`,
    `<title>${title}</title>`,
    `<rect width="${leftWidth}" height="20" fill="${GREY}"/>`,
    `<rect x="${leftWidth}" width="${rightWidth}" height="20" fill="${color}"/>`,
    `<g fill="#fff" text-anchor="middle" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11">`,
    `<text x="${leftX}" y="14">${left}</text>`,
    `<text x="${rightX}" y="14">${value}</text>`,
    '</g>',
    '</svg>',
  ].join('\n')
}
