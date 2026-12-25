import type { ElementFactory } from './chat-view.js'

const SECRET_KEY = /(?:pass(?:word|wd)?|secret|token|api[-_]?key|authorization|cookie|credential|private[-_]?key|session[-_]?id)/i
const MAX_TEXT = 4000
const MAX_SUMMARY = 512
const MAX_INPUT = 260

function clean<Node>(items: readonly (Node | string | null | undefined | false)[]): (Node | string)[] {
  return items.filter((item): item is Node | string => item !== null && item !== undefined && item !== false)
}

function clip(value: string, max: number): string {
  if (value.length <= max) return value
  return value.slice(0, Math.max(0, max - 1)) + '…'
}

function redactText(value: string): string {
  return value.replace(/((?:token|secret|password|passwd|api[-_]?key|authorization|cookie)\s*[:=]\s*)([^\s,;]+)/gi, '$1[redacted]')
}

function safeScalar(value: unknown, depth = 0): unknown {
  if (value === null || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : '[number]'
  if (typeof value === 'string') return clip(value, 160)
  if (Array.isArray(value)) return depth >= 3 ? '[array]' : value.slice(0, 8).map(item => safeScalar(item, depth + 1))
  if (typeof value === 'object') {
    if (depth >= 3) return '[object]'
    const out: Record<string, unknown> = {}
    let count = 0
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      if (count++ >= 12) break
      if (SECRET_KEY.test(key)) { out[key] = '[redacted]'; continue }
      out[key] = safeScalar((value as Record<string, unknown>)[key], depth + 1)
    }
    return out
  }
  return '[unrenderable]'
}

/** Safe, redacted, truncated single-line summary of arbitrary tool input. */
export function summarizeToolInput(input: unknown, max = MAX_INPUT): string {
  const safe = safeScalar(input === undefined ? {} : input)
  let text: string
  if (typeof safe === 'string') text = safe
  else {
    try { text = JSON.stringify(safe) } catch { text = '[unrenderable]' }
  }
  return clip(text, max)
}

function safeHref(url: unknown): string | undefined {
  if (typeof url !== 'string' || url.length > 2048 || /[\u0000-\u001f\u007f]/.test(url)) return undefined
  let parsed: URL
  try { parsed = new URL(url) } catch { return undefined }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password) return undefined
  return parsed.href
}

function text(value: unknown, max = MAX_SUMMARY): string {
  return typeof value === 'string' ? clip(value.trim(), max) : ''
}

// ---------------------------------------------------------------------------
// ApprovalCard
// ---------------------------------------------------------------------------

export type ApprovalCardState = 'pending' | 'approved' | 'rejected' | 'expired' | 'submitting' | 'error' | 'completed' | 'failed'
const APPROVAL_STATES = new Set<ApprovalCardState>(['pending', 'approved', 'rejected', 'expired', 'submitting', 'error', 'completed', 'failed'])
const APPROVAL_LABELS: Record<ApprovalCardState, string> = {
  pending: '待审批', approved: '已批准', rejected: '已拒绝', expired: '已过期',
  submitting: '正在提交…', error: '操作失败', completed: '已完成', failed: '未完成',
}

export interface ApprovalCardProps {
  id?: string
  state: ApprovalCardState
  tool?: string
  summary: string
  requester?: string
  createdAt?: string
  /** Disable actions while another request is in flight. */
  busy?: boolean
  disabled?: boolean
  error?: string
  nonce?: string
  onApprove?: () => void | Promise<void>
  onReject?: () => void | Promise<void>
}

/**
 * Safe approval card. Only allowlisted fields are rendered (id/tool/summary/
 * requester/time/state/error); arguments, tokens and arbitrary payloads are never
 * read. Approve/reject are buttons only when state is `pending` and not disabled;
 * hosts own the actual decision call and pass busy/error back in.
 */
export function renderApprovalCard<Node>(h: ElementFactory<Node>, props: ApprovalCardProps): Node {
  const state: ApprovalCardState = APPROVAL_STATES.has(props?.state) ? props.state : 'error'
  const pending = state === 'pending'
  const busy = props.busy === true || state === 'submitting' || props.disabled === true
  const action = (kind: 'approve' | 'reject', label: string, handler?: () => void | Promise<void>) =>
    h('button', {
      type: 'button', 'data-action': kind, 'data-primary': kind === 'approve' ? '' : undefined,
      disabled: busy || !pending || typeof handler !== 'function',
      'aria-label': label,
      ...(pending && !busy && typeof handler === 'function'
        ? { onClick: () => { void handler() } }
        : {}),
    }, label)
  return h('section', {
    'data-dsh-approval': '', 'data-state': state, 'data-approval-id': text(props.id, 128) || undefined,
    'aria-label': '审批卡片', 'aria-busy': busy,
  },
  ...clean([
    h('style', { nonce: props.nonce }, '[data-dsh-approval]{border:1px solid #dbe5e4;border-radius:14px;padding:14px;background:#fff;font:14px/1.55 system-ui,sans-serif;color:#172c32}[data-dsh-approval] :is(button){font:inherit;padding:6px 12px;border-radius:8px;border:1px solid #b8ceca;background:white;color:#006958;cursor:pointer}[data-dsh-approval] button:disabled{opacity:.55;cursor:default}[data-dsh-approval] button[data-primary]{background:#006958;border-color:#006958;color:#fff}[data-dsh-approval] [role=alert]{color:#992e25}'),
    h('strong', {}, '审批 · ' + APPROVAL_LABELS[state]),
    text(props.summary) ? h('p', {}, text(props.summary)) : null,
    h('small', {}, [text(props.tool, 128), text(props.requester, 128) && '申请人 ' + text(props.requester, 128), text(props.createdAt, 64)].filter(Boolean).join(' · ')),
    busy && pending ? h('small', { role: 'status' }, '正在提交…') : null,
    text(props.error, 256) ? h('p', { role: 'alert' }, text(props.error, 256)) : null,
    pending ? h('div', { 'data-actions': '' },
      action('approve', '批准', props.onApprove),
      action('reject', '拒绝', props.onReject)) : null,
  ]))
}
export { renderApprovalCard as ApprovalCard }

// ---------------------------------------------------------------------------
// ToolCallCard
// ---------------------------------------------------------------------------

export type ToolCallStatus = 'pending' | 'running' | 'success' | 'error'
const TOOL_STATUSES = new Set<ToolCallStatus>(['pending', 'running', 'success', 'error'])
const TOOL_LABELS: Record<ToolCallStatus, string> = { pending: '等待调用', running: '调用中…', success: '已完成', error: '失败' }

export interface ToolCallCardProps {
  name: string
  status: ToolCallStatus
  /** Raw or partial input; redacted and truncated before rendering. */
  input?: unknown
  result?: unknown
  error?: string
  maxLength?: number
  nonce?: string
}

/** Safe tool-call card: name/status/summary input/truncated result/error; no raw HTML. */
export function renderToolCall<Node>(h: ElementFactory<Node>, props: ToolCallCardProps): Node {
  const status: ToolCallStatus = TOOL_STATUSES.has(props?.status) ? props.status : 'error'
  const max = typeof props.maxLength === 'number' && Number.isFinite(props.maxLength) && props.maxLength > 0
    ? Math.min(MAX_TEXT, Math.floor(props.maxLength)) : 600
  const error = text(props.error, max) ? redactText(text(props.error, max)) : ''
  const input = summarizeToolInput(props.input, undefined)
  const result = props.result === undefined || props.result === null ? '' : clip(redactText(
    typeof props.result === 'string' ? props.result : summarizeToolInput(props.result, MAX_TEXT)), max)
  return h('section', { 'data-dsh-tool-call': '', 'data-status': status, 'aria-label': '工具调用 ' + text(props.name, 64) },
    ...clean([
      h('style', { nonce: props.nonce }, '[data-dsh-tool-call]{border:1px solid #dbe5e4;border-radius:12px;padding:10px 12px;font:13px/1.5 system-ui,sans-serif;color:#172c32}[data-dsh-tool-call] pre{white-space:pre-wrap;overflow-wrap:anywhere;margin:6px 0;background:#f6f9f8;padding:8px;border-radius:8px}[data-dsh-tool-call][data-status=error] [role=alert]{color:#992e25}'),
      h('strong', {}, text(props.name, 64) || 'tool'),
      h('small', { role: 'status' }, ' · ' + TOOL_LABELS[status]),
      status === 'error' || error ? h('p', { role: 'alert' }, error || '工具调用失败') : null,
      ...(input && input !== '{}' ? [h('small', {}, '输入'), h('pre', { 'data-input': '' }, input)] : []),
      ...(result ? [h('small', {}, '结果'), h('pre', { 'data-result': '' }, result)] : []),
    ]))
}
export { renderToolCall as ToolCallCard }

// ---------------------------------------------------------------------------
// Citations
// ---------------------------------------------------------------------------

export interface CitationInput {
  id?: string
  title?: string
  url?: string
  revision?: string
}

/**
 * Numbered, deduplicated citation list. Links are rendered only for http(s) URLs
 * (no credentials) with rel="noopener noreferrer"; everything else is plain text.
 * Titles never contain raw HTML.
 */
export function renderCitations<Node>(h: ElementFactory<Node>, props: { citations: readonly CitationInput[]; title?: string; nonce?: string }): Node {
  const seenIds = new Set<string>()
  const seenUrls = new Set<string>()
  const seenTitles = new Set<string>()
  const rows: { citation: CitationInput; label: string; href?: string }[] = []
  for (const citation of Array.isArray(props?.citations) ? props.citations : []) {
    if (rows.length >= 50) break
    if (!citation || typeof citation !== 'object') continue
    const id = text(citation.id, 128)
    const url = safeHref(citation.url)
    const title = text(citation.title, 200)
    if (!id && !url && !title) continue
    if ((id && seenIds.has(id)) || (url && seenUrls.has(url)) || (!id && !url && seenTitles.has(title))) continue
    if (id) seenIds.add(id)
    if (url) seenUrls.add(url)
    if (!id && !url) seenTitles.add(title)
    rows.push({ citation, label: title || id || url || 'source', ...(url !== undefined ? { href: url } : {}) })
  }
  return h('section', { 'data-dsh-citations': '', 'aria-label': text(props.title, 64) || '引用来源' },
    ...clean([
      h('style', { nonce: props.nonce }, '[data-dsh-citations]{font:13px/1.6 system-ui,sans-serif;color:#566e72}[data-dsh-citations] ol{margin:4px 0;padding-left:22px}[data-dsh-citations] a{color:#006958}[data-dsh-citations] small{color:#566e72}'),
      ...(rows.length ? [
        text(props.title, 64) ? h('strong', {}, text(props.title, 64)) : null,
        h('ol', {}, ...rows.map((row, index) => h('li', { key: index, value: index + 1 },
          ...clean([
            row.href
              ? h('a', { href: row.href, target: '_blank', rel: 'noopener noreferrer', 'data-citation-link': '' }, row.label)
              : h('span', { 'data-citation-text': '' }, row.label),
            text(row.citation.revision, 64) ? h('small', {}, ' · 版本 ' + text(row.citation.revision, 64)) : null,
          ])))),
      ] : [h('small', {}, '暂无来源')]),
    ]))
}
export { renderCitations as Citations }

// ---------------------------------------------------------------------------
// Artifacts
// ---------------------------------------------------------------------------

export type ArtifactType = 'text' | 'markdown' | 'file' | 'card'
export interface ArtifactModel {
  id?: string
  type: ArtifactType
  title?: string
  text?: string
  url?: string
  filename?: string
  mimeType?: string
  size?: number
  fields?: Record<string, unknown>
}

function artifactCardFields(fields: unknown): { key: string; value: string }[] {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return []
  const rows: { key: string; value: string }[] = []
  for (const key of Object.keys(fields as Record<string, unknown>).slice(0, 16)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(key)) continue
    if (SECRET_KEY.test(key)) { rows.push({ key, value: '[redacted]' }); continue }
    const value = (fields as Record<string, unknown>)[key]
    if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) rows.push({ key, value: String(value) })
    else if (typeof value === 'string') rows.push({ key, value: clip(value, 200) })
  }
  return rows
}

function formatSize(size: unknown): string {
  if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return ''
  if (size < 1024) return size + ' B'
  if (size < 1024 * 1024) return (size / 1024).toFixed(1) + ' KB'
  return (size / (1024 * 1024)).toFixed(1) + ' MB'
}

/**
 * Safe artifact renderer for text/markdown/file/card. Markdown is intentionally
 * shown as plain preformatted text (never parsed to HTML); file links are http(s)
 * only with rel="noopener noreferrer"; card fields are allowlisted scalar values
 * with secret-like keys redacted. No raw HTML or unsafe URLs.
 */
export function renderArtifact<Node>(h: ElementFactory<Node>, artifact: ArtifactModel): Node {
  const type: ArtifactType = ['text', 'markdown', 'file', 'card'].includes(artifact?.type) ? artifact.type : 'text'
  const title = text(artifact.title, 160)
  const id = text(artifact.id, 128)
  const body: Node[] = []
  if (type === 'text' || type === 'markdown') {
    body.push(h('pre', { 'data-artifact-body': '' }, clip(text(artifact.text, MAX_TEXT) || '', MAX_TEXT)))
    if (type === 'markdown') body.push(h('small', {}, 'Markdown 以纯文本安全显示，不解析 HTML。'))
  } else if (type === 'file') {
    const href = safeHref(artifact.url)
    const label = text(artifact.filename, 160) || text(artifact.title, 160) || '附件'
    body.push(h('div', {}, ...clean([
      href
        ? h('a', { href, target: '_blank', rel: 'noopener noreferrer', 'data-artifact-link': '' }, label)
        : h('span', { 'data-artifact-text': '' }, label),
      [text(artifact.mimeType, 128), formatSize(artifact.size)].filter(Boolean).length
        ? h('small', {}, ' ' + [text(artifact.mimeType, 128), formatSize(artifact.size)].filter(Boolean).join(' · '))
        : null,
    ])))
  } else {
    const fields = artifactCardFields(artifact.fields)
    body.push(fields.length
      ? h('dl', {}, ...fields.flatMap((row, index) => [h('dt', { key: 'dt-' + index }, row.key), h('dd', { key: 'dd-' + index }, row.value)]))
      : h('small', {}, '暂无字段'))
  }
  return h('article', { 'data-dsh-artifact': '', 'data-artifact-type': type, 'data-artifact-id': id || undefined, 'aria-label': title || '产物' },
    ...clean([
      h('style', { nonce: undefined }, '[data-dsh-artifact]{border:1px solid #dbe5e4;border-radius:12px;padding:10px 12px;margin:8px 0;font:13px/1.55 system-ui,sans-serif;color:#172c32}[data-dsh-artifact] pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f6f9f8;padding:8px;border-radius:8px}[data-dsh-artifact] a{color:#006958}[data-dsh-artifact] dl{display:grid;grid-template-columns:auto 1fr;gap:2px 10px;margin:6px 0}[data-dsh-artifact] dt{color:#566e72}[data-dsh-artifact] dd{margin:0}'),
      title ? h('strong', {}, title) : null,
      ...body,
    ]))
}
export { renderArtifact as Artifact }

/** Render a bounded list of artifacts (stable keys, at most 20). */
export function renderArtifacts<Node>(h: ElementFactory<Node>, props: { artifacts: readonly ArtifactModel[]; title?: string; nonce?: string }): Node {
  const artifacts = (Array.isArray(props?.artifacts) ? props.artifacts : []).slice(0, 20)
  return h('section', { 'data-dsh-artifacts': '', 'aria-label': text(props.title, 64) || '产物' },
    ...clean([
      text(props.title, 64) ? h('strong', {}, text(props.title, 64)) : null,
      ...artifacts.map((artifact) => renderArtifact(h, artifact)),
    ]))
}

// ---------------------------------------------------------------------------
// React / Vue wrappers (structural runtimes; no framework dependency)
// ---------------------------------------------------------------------------

interface ReactUiRuntime<Node> {
  createElement: ElementFactory<Node>
}

interface VueUiRuntime<Node> {
  h(tag: string, props: Record<string, unknown>, children: (string | NoInfer<Node>)[]): Node
}

/** Stateless React components (wrap with your React runtime outside render or in a client component). */
export function createReactUi<Node>(React: ReactUiRuntime<Node>) {
  return {
    ApprovalCard(props: ApprovalCardProps) { return renderApprovalCard(React.createElement, props) },
    ToolCallCard(props: ToolCallCardProps) { return renderToolCall(React.createElement, props) },
    Citations(props: { citations: readonly CitationInput[]; title?: string; nonce?: string }) {
      return renderCitations(React.createElement, props)
    },
    Artifacts(props: { artifacts: readonly ArtifactModel[]; title?: string; nonce?: string }) {
      return renderArtifacts(React.createElement, props)
    },
  }
}

/** Stateless Vue functional components (pass props directly; usable in templates with `<ApprovalCard>`). */
export function createVueUi<Node>(Vue: VueUiRuntime<Node>) {
  const h: ElementFactory<Node> = (tag, attrs, ...children) => Vue.h(tag, attrs, children)
  return {
    ApprovalCard(props: ApprovalCardProps) { return renderApprovalCard(h, props) },
    ToolCallCard(props: ToolCallCardProps) { return renderToolCall(h, props) },
    Citations(props: { citations: readonly CitationInput[]; title?: string; nonce?: string }) {
      return renderCitations(h, props)
    },
    Artifacts(props: { artifacts: readonly ArtifactModel[]; title?: string; nonce?: string }) {
      return renderArtifacts(h, props)
    },
  }
}

export function createReactApproval<Node>(React: ReactUiRuntime<Node>) { return createReactUi(React).ApprovalCard }
export function createReactToolCall<Node>(React: ReactUiRuntime<Node>) { return createReactUi(React).ToolCallCard }
export function createReactCitations<Node>(React: ReactUiRuntime<Node>) { return createReactUi(React).Citations }
export function createReactArtifacts<Node>(React: ReactUiRuntime<Node>) { return createReactUi(React).Artifacts }
