import { runCustomDemo, runDemo } from './demo.js'

const shell = document.getElementById('trial')
if (shell) {
  const isZh = document.documentElement.lang.startsWith('zh')
  const t = (zh, en) => (isZh ? zh : en)
  const $ = (sel) => shell.querySelector(sel)
  const $$ = (sel) => Array.from(shell.querySelectorAll(sel))

  const PRESETS = {
    standard: { order: 'A41', user: 'lin', fault: 'none' },
    expired: { order: 'B12', user: 'lin', fault: 'none' },
    retry: { order: 'A41', user: 'lin', fault: 'busy' },
    denied: { order: 'A41', user: 'other', fault: 'none' },
  }

  let state = { ...PRESETS.standard }
  let seq = 0

  const esc = (str) =>
    String(str)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')

  // Lightweight deterministic syntax highlighter for dynamic code & JSON views.
  function tintCode(raw, lang) {
    const tokenRe =
      lang === 'json'
        ? /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?/g
        : /(\/\/[^\n]*|#[^\n]*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\b(import|from|const|let|var|async|await|if|throw|new|return|package|func|for|range|def|print|try|catch|true|false|null|nil|None)\b|\b(\d+)\b/g

    let out = ''
    let last = 0
    for (const m of raw.matchAll(tokenRe)) {
      const idx = m.index ?? 0
      out += esc(raw.slice(last, idx))
      if (lang === 'json') {
        if (m[1] && m[2]) {
          out += `<span class="hljs-attr">${esc(m[1])}</span>${esc(m[2])}`
        } else if (m[1]) {
          out += `<span class="hljs-string">${esc(m[1])}</span>`
        } else if (m[3]) {
          out += `<span class="hljs-literal">${esc(m[3])}</span>`
        } else {
          out += `<span class="hljs-number">${esc(m[0])}</span>`
        }
      } else {
        if (m[1]) out += `<span class="hljs-comment">${esc(m[1])}</span>`
        else if (m[2]) out += `<span class="hljs-string">${esc(m[2])}</span>`
        else if (m[3]) out += `<span class="hljs-keyword">${esc(m[3])}</span>`
        else if (m[4]) out += `<span class="hljs-number">${esc(m[4])}</span>`
        else out += esc(m[0])
      }
      last = idx + m[0].length
    }
    out += esc(raw.slice(last))
    return out
  }

  function matchPreset() {
    for (const [id, cfg] of Object.entries(PRESETS)) {
      if (cfg.order === state.order && cfg.user === state.user && cfg.fault === state.fault) return id
    }
    return null
  }

  function buildSnippets() {
    const userVal = state.user === 'invalid' ? '' : state.user
    const faultVal = state.user === 'invalid' ? 'invalid' : state.fault
    const retryNote =
      faultVal === 'busy'
        ? t(
            '// 首次调用抛出 TENANT_BUSY，仅重试幂等只读节点 policy',
            '// Attempt 1 throws TENANT_BUSY; only idempotent read retries',
          )
        : faultVal === 'invalid'
          ? t(
              '// 空 user 在图启动前被 Zod identity() 拦截并抛出 INVALID_INPUT',
              '// Empty user fails strict Zod identity() before any node starts',
            )
          : userVal === 'other'
            ? t(
                '// 非订单归属者触发 DENIED，自动中断并发 policy 并跳过 draft',
                '// Cross-user lookup throws DENIED, cancelling policy & skipping draft',
              )
            : t(
                '// policy 与 delivery 并发执行，draft 附带修订版本引用',
                '// policy & delivery run in parallel; draft cites verified revision',
              )

    const ts = `import { DshError, textKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { dag } from '@yuhangwu97/dsh-app-sdk/orchestration'

${retryNote}
const principal = { tenant: 'shop', user: '${userVal}' }
const flow = dag({ concurrency: 2 })
  .node('policy', [], async ({ attempt, principal, signal }) => {
    ${faultVal === 'busy' ? "if (attempt === 1) throw new DshError('TENANT_BUSY')\n    " : ''}const [p] = await knowledge.search('returns', principal, 1)
    if (p?.revision !== '1') throw new DshError('INSUFFICIENT_EVIDENCE')
    return { source: p.id, days: 7 }
  }, { retry: { idempotentRead: true, on: ['TENANT_BUSY'], maxAttempts: 2 } })
  .node('delivery', [], ({ principal }) => lookupOrder(principal, '${state.order}'))
  .node('draft', ['policy', 'delivery'], ({ deps }) => ({
    remaining: Math.max(0, deps.policy.days - deps.delivery),
    source: deps.policy.source,
  }))

const { results, trace } = await flow.run(null, principal)`

    const go = `package main

import (
  "context"
  dsh "github.com/yuhangwu97/dsh-app-sdk/clients/go"
)

func main() {
  client := dsh.NewClient(dsh.Config{BaseURL: "http://127.0.0.1:4010", Token: token})
  res, err := client.RunWorkflow(context.Background(), dsh.WorkflowRequest{
    Workflow:  "support-returns",
    Principal: dsh.Principal{Tenant: "shop", User: "${userVal}"},
    Input:     map[string]any{"order": "${state.order}", "fault": "${faultVal}"},
  })
  // Host enforces identity(), Authorize() and returns trace + citations
  _, _ = res, err
}`

    const py = `from dsh_app_sdk import DshClient, Principal

client = DshClient(base_url="http://127.0.0.1:4010", token=token)
run = client.run_workflow(
    workflow="support-returns",
    principal=Principal(tenant="shop", user="${userVal}"),
    payload={"order": "${state.order}", "fault": "${faultVal}"},
)
# Inspect structured DAG trace, citation revision and receipt
print(run.output, run.citations, run.trace)`

    return { ts, go, py }
  }

  function syncControlsUI() {
    const preset = matchPreset()
    for (const btn of $$('[data-pg-scenario]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.pgScenario === preset))
    }
    for (const btn of $$('[data-pg-user]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.pgUser === state.user))
    }
    for (const btn of $$('[data-pg-order]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.pgOrder === state.order))
    }
    for (const btn of $$('[data-pg-fault]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.pgFault === state.fault))
    }
    const snippets = buildSnippets()
    for (const [id, code] of Object.entries(snippets)) {
      const el = document.getElementById('pg-code-' + id)
      if (el) el.innerHTML = tintCode(code, id)
    }
  }

  const stepLabels = {
    policy: t('政策检索 (policy)', 'Policy (policy)'),
    delivery: t('订单查询 (delivery)', 'Order (delivery)'),
    draft: t('回复草稿 (draft)', 'Draft (draft)'),
  }

  const stateLabels = {
    succeeded: t('成功', 'Succeeded'),
    failed: t('失败', 'Failed'),
    cancelled: t('已取消', 'Cancelled'),
    skipped: t('已跳过', 'Skipped'),
  }

  const checkNames = {
    hostKey: t('宿主密钥隔离 · Host Key Isolation', 'Host Key Isolation'),
    zodInput: t('Zod 严格输入校验 · Strict Input', 'Zod Strict Input'),
    authorize: t('租户与身份鉴权 · Authorize()', 'Authorize & Tenant Scope'),
    outputPrune: t('输出裁剪与幂等重试边界 · Output Pruning', 'Output Pruning & Retry Guard'),
    revision: t('知识修订版本校验 · Revision Guard', 'Citation Revision Guard'),
  }

  const checkBadges = {
    pass: t('通过 PASS', 'PASS'),
    blocked: t('拦截 BLOCKED', 'BLOCKED'),
    skipped: t('跳过 SKIPPED', 'SKIPPED'),
  }

  const statusEl = $('#pg-status')
  const runBtn = $('#pg-run')
  const resetBtn = $('#pg-reset')
  const promptEl = $('#pg-prompt')
  const principalEl = $('#pg-principal')
  const verdictEl = $('#pg-verdict')
  const verdictTitleEl = $('#pg-verdict-title')
  const verdictDescEl = $('#pg-verdict-desc')
  const citeBtn = $('#pg-cite-btn')
  const citeMeta = $('#pg-cite-meta')
  const citeQuote = $('#pg-cite-quote')
  const traceBody = $('#pg-trace-body')
  const receiptCode = $('#pg-receipt-code')
  const secList = $('#pg-sec-list')

  citeBtn?.addEventListener('click', () => {
    const next = citeBtn.getAttribute('aria-pressed') !== 'true'
    citeBtn.setAttribute('aria-pressed', String(next))
    citeQuote?.setAttribute('data-highlighted', String(next))
  })

  function setNode(name, { status, val, attempts, durationMs, maxMs }) {
    const card = $(`[data-pg-node="${name}"]`)
    if (!card) return
    card.dataset.status = status || ''
    const stateEl = $(`[data-pg-state="${name}"]`)
    const valEl = $(`[data-pg-val="${name}"]`)
    const msEl = $(`[data-pg-ms="${name}"]`)
    const barEl = $(`[data-pg-bar="${name}"]`)
    const attemptEl = $(`[data-pg-attempt="${name}"]`)
    if (stateEl) stateEl.textContent = status ? status.toUpperCase() : 'RUNNING'
    if (valEl) valEl.textContent = val
    if (msEl) msEl.textContent = durationMs === null ? '…' : `${durationMs} ms`
    if (barEl) {
      const pct =
        durationMs === null
          ? 24
          : status === 'skipped'
            ? 0
            : Math.min(100, Math.max(10, Math.round((durationMs / Math.max(maxMs, 1)) * 100)))
      barEl.style.width = pct + '%'
    }
    if (attemptEl) {
      if (attempts && attempts > 1) {
        attemptEl.hidden = false
        attemptEl.textContent = `${attempts}× RETRY`
      } else {
        attemptEl.hidden = true
      }
    }
  }

  async function execute() {
    const id = ++seq
    syncControlsUI()

    const activeUser = state.user === 'invalid' ? '' : state.user
    promptEl.textContent = t(
      `订单 ${state.order} 还能退货吗？`,
      `Can I still return order ${state.order}?`,
    )
    principalEl.textContent = `tenant: shop · user: ${activeUser || '<empty>'}`
    principalEl.dataset.tone = state.user === 'lin' ? 'ok' : 'denied'

    shell.classList.add('is-running')
    runBtn.disabled = true
    statusEl.dataset.tone = ''
    statusEl.textContent = t('正在执行 dag()…', 'Executing dag()…')

    for (const node of ['policy', 'delivery', 'draft']) {
      setNode(node, { status: '', val: t('执行中…', 'Running…'), attempts: 0, durationMs: null, maxMs: 1 })
    }

    try {
      const preset = matchPreset()
      const result = preset
        ? await runDemo(preset)
        : await runCustomDemo({
            order: state.order,
            tenant: 'shop',
            user: activeUser,
            fault: state.user === 'invalid' ? 'invalid' : state.fault,
          })

      if (id !== seq) return

      const maxMs = Math.max(1, ...result.trace.map((step) => step.durationMs))
      const byName = new Map(result.trace.map((step) => [step.name, step]))
      const policyStep = byName.get('policy')
      const deliveryStep = byName.get('delivery')
      const draftStep = byName.get('draft')

      setNode('policy', {
        status: policyStep.status,
        attempts: policyStep.attempts,
        durationMs: policyStep.durationMs,
        maxMs,
        val:
          policyStep.status === 'succeeded'
            ? t(`签收后 ${result.windowDays} 天内可退`, `${result.windowDays}-day return window`)
            : policyStep.status === 'cancelled'
              ? t('并发分支已中止 (ABORT)', 'Aborted by sibling failure')
              : t('已跳过', 'Skipped before start'),
      })

      setNode('delivery', {
        status: deliveryStep.status,
        attempts: deliveryStep.attempts,
        durationMs: deliveryStep.durationMs,
        maxMs,
        val:
          deliveryStep.status === 'succeeded'
            ? t(`已签收 ${result.elapsed} 天`, `Delivered ${result.elapsed} days ago`)
            : deliveryStep.status === 'failed'
              ? t('鉴权拒绝 (DENIED)', 'Access denied (DENIED)')
              : t('未执行 (输入被拒)', 'Skipped (invalid input)'),
      })

      setNode('draft', {
        status: draftStep.status,
        attempts: draftStep.attempts,
        durationMs: draftStep.durationMs,
        maxMs,
        val:
          result.error
            ? t('草稿已跳过 · 0 泄露', 'Draft skipped · 0 leaks')
            : result.remaining > 0
              ? t(`还可在 ${result.remaining} 天内申请退货`, `${result.remaining} days left to request a return`)
              : t('已超过 7 天退货期限', 'Return window closed (0 days left)'),
      })

      const preRunReject =
        result.error === 'DENIED' &&
        policyStep.status === 'skipped' &&
        deliveryStep.status === 'skipped'

      // Update status readout & verdict
      if (result.error === 'INVALID_INPUT' || preRunReject) {
        statusEl.dataset.tone = 'error'
        statusEl.textContent = `IDENTITY REJECTED · ${result.totalDurationMs} ms`
        verdictEl.dataset.tone = 'error'
        verdictTitleEl.textContent = t(
          '入口校验拦截 · identity() 拒绝空用户主体',
          'Pre-Run Rejected · identity() blocked empty principal',
        )
        verdictDescEl.textContent = t(
          '图调度开始前即被严格身份契约拦截（AppError("DENIED")），全部 3 个节点保持 skipped（0 次工具调用），防止空主体进入业务层。',
          'Strict identity() validation rejected the empty principal before graph launch. All 3 nodes stayed skipped with zero tool calls.',
        )
      } else if (result.error === 'DENIED') {
        statusEl.dataset.tone = 'error'
        statusEl.textContent = `DENIED · ${result.totalDurationMs} ms`
        verdictEl.dataset.tone = 'error'
        verdictTitleEl.textContent = t(
          `越权访问拦截 · 用户 "${activeUser}" 无权查看订单 ${result.order}`,
          `Access Denied · User "${activeUser}" cannot read order ${result.order}`,
        )
        verdictDescEl.textContent = t(
          'delivery 节点触发 AppError("DENIED")，DAG 调度器立即通过 AbortSignal 中止并行 policy 节点，并跳过下游 draft，确保不返回任何未授权数据。',
          'The delivery node threw AppError("DENIED"). The DAG engine aborted the sibling policy read via AbortSignal and skipped draft so zero unauthorized fields leak.',
        )
      } else if (result.remaining === 0) {
        statusEl.dataset.tone = 'warn'
        statusEl.textContent = `${t('规则拒退', 'Window Closed')} · ${result.totalDurationMs} ms`
        verdictEl.dataset.tone = 'warn'
        verdictTitleEl.textContent = t(
          `订单 ${result.order} 已签收 ${result.elapsed} 天，超过 7 天退货窗口`,
          `Order ${result.order} delivered ${result.elapsed} days ago · return window closed`,
        )
        verdictDescEl.textContent = t(
          '工作流 3 个节点全部成功并附带政策修订版引用，业务规则层准确判定剩余 0 天，避免模型幻觉误承诺退款。',
          'All 3 workflow steps succeeded with verified policy citation; deterministic business rules computed 0 remaining days without hallucinating approval.',
        )
      } else {
        const retried = policyStep.attempts > 1
        statusEl.dataset.tone = 'ok'
        statusEl.textContent =
          (retried ? t('重试成功 2×', 'Retried 2× OK') : t('执行通过', 'Succeeded')) +
          ` · ${result.totalDurationMs} ms`
        verdictEl.dataset.tone = 'ok'
        verdictTitleEl.textContent = t(
          `订单 ${result.order} 符合退货条件 · 剩余 ${result.remaining} 天可申请`,
          `Order ${result.order} is eligible · ${result.remaining} days remaining`,
        )
        verdictDescEl.textContent = retried
          ? t(
              'policy 首次遇到 TENANT_BUSY 瞬时故障，仅该幂等只读节点自动重试 1 次后恢复，delivery 并行结果不受影响。',
              'The policy read hit transient TENANT_BUSY on attempt 1 and retried automatically (idempotentRead: true) while delivery completed in parallel.',
            )
          : t(
              `本人订单 ${result.order} 已签收 ${result.elapsed} 天，符合 7 天内退货政策。并发读取完成并已绑定修订版引用。`,
              `Order ${result.order} arrived ${result.elapsed} days ago within the 7-day window. Both reads finished in parallel with a revision-pinned citation.`,
            )
      }

      // Citation inspector
      if (result.source && result.passage) {
        citeBtn.dataset.empty = 'false'
        citeBtn.querySelector('span').textContent = `${result.source} · rev ${result.revision}`
        citeMeta.textContent =
          result.remaining > 0
            ? t(
                `规则：${result.windowDays} 天 − ${result.elapsed} 天 = 剩余 ${result.remaining} 天`,
                `Rule: ${result.windowDays}d − ${result.elapsed}d = ${result.remaining}d left`,
              )
            : t(
                `规则：${result.elapsed} 天 > ${result.windowDays} 天（已超期）`,
                `Rule: ${result.elapsed}d > ${result.windowDays}d (closed)`,
              )
        citeQuote.dataset.empty = 'false'
        citeQuote.textContent = `“${result.passage}”`
      } else {
        citeBtn.dataset.empty = 'true'
        citeBtn.querySelector('span').textContent = t('无未核验引用', 'No citation attached')
        citeMeta.textContent = `error: ${result.error}`
        citeQuote.dataset.empty = 'true'
        citeQuote.textContent = t(
          '流程已在安全边界中断，未向回复层传递任何政策原文或订单片段。',
          'Execution halted at the security boundary; no unverified passage or order record was forwarded.',
        )
      }

      // Trace table + JSON receipt
      traceBody.replaceChildren()
      for (const step of result.trace) {
        const tr = traceBody.insertRow()
        tr.dataset.state = step.status
        for (const cellText of [
          stepLabels[step.name] || step.name,
          stateLabels[step.status] || step.status,
          String(step.attempts),
          `${step.durationMs} ms`,
        ]) {
          tr.insertCell().textContent = cellText
        }
      }

      const receiptPayload = {
        order: result.order,
        principal: result.principal,
        fault: result.fault,
        error: result.error,
        citation: result.source ? { id: result.source, revision: result.revision } : null,
        totalDurationMs: result.totalDurationMs,
        receipts: result.receipts,
      }
      receiptCode.innerHTML = tintCode(JSON.stringify(receiptPayload, null, 2), 'json')

      // Security boundaries list
      secList.replaceChildren()
      for (const item of result.checks) {
        const row = document.createElement('div')
        row.className = 'pg-sec-row'
        row.dataset.state = item.status

        const dot = document.createElement('span')
        dot.className = 'pg-sec-dot'
        dot.setAttribute('aria-hidden', 'true')
        dot.textContent = item.status === 'pass' ? '✓' : item.status === 'blocked' ? '✕' : '–'

        const copy = document.createElement('div')
        copy.className = 'pg-sec-copy'
        const title = document.createElement('strong')
        title.textContent = checkNames[item.id] || item.id
        const detail = document.createElement('small')
        detail.textContent = item.detail
        copy.append(title, detail)

        const tag = document.createElement('span')
        tag.className = 'pg-sec-tag'
        tag.textContent = checkBadges[item.status] || item.status

        row.append(dot, copy, tag)
        secList.append(row)
      }
    } catch (err) {
      if (id === seq) {
        statusEl.dataset.tone = 'error'
        statusEl.textContent = t('运行异常，请重试', 'Execution error')
        console.error('[preview playground]', err)
      }
    } finally {
      if (id === seq) {
        shell.classList.remove('is-running')
        runBtn.disabled = false
      }
    }
  }

  for (const btn of $$('[data-pg-scenario]')) {
    btn.addEventListener('click', () => {
      const cfg = PRESETS[btn.dataset.pgScenario]
      if (!cfg) return
      state = { ...cfg }
      execute()
    })
  }

  for (const btn of $$('[data-pg-user]')) {
    btn.addEventListener('click', () => {
      state.user = btn.dataset.pgUser
      execute()
    })
  }

  for (const btn of $$('[data-pg-order]')) {
    btn.addEventListener('click', () => {
      state.order = btn.dataset.pgOrder
      execute()
    })
  }

  for (const btn of $$('[data-pg-fault]')) {
    btn.addEventListener('click', () => {
      state.fault = btn.dataset.pgFault
      execute()
    })
  }

  runBtn?.addEventListener('click', execute)
  resetBtn?.addEventListener('click', () => {
    state = { ...PRESETS.standard }
    execute()
  })

  execute()
}

// Write-Guardrail Simulator (#guardrail-sim)
const grShell = document.getElementById('guardrail-sim')
if (grShell) {
  const isZh = document.documentElement.lang.startsWith('zh')
  const t = (zh, en) => (isZh ? zh : en)
  const $ = (sel) => grShell.querySelector(sel)
  const $$ = (sel) => Array.from(grShell.querySelectorAll(sel))

  const CASES = {
    auto: {
      writes: 1,
      queries: 0,
      key: 'PO:Q-104',
      status: 'COMPLETED',
      tone: 'ok',
      summary: t('authorize 通过 → 小额免批直接写入 → 生成回执', 'authorize passed -> auto-execute -> receipt recorded'),
      steps: [
        [t('1. authorize 鉴权', '1. authorize'), 'pass', t('buyer:alice ∈ tenant:erp', 'buyer:alice in tenant:erp')],
        [t('2. approval 阈值判定', '2. approval gate'), 'pass', t('¥3,200 ≤ ¥5,000（免批）', '$32 <= $50 (skip review)')],
        [t('3. CAS 占位与执行', '3. CAS & execute'), 'pass', t('幂等键 PO:Q-104 执行 1 次', '1 write with key PO:Q-104')],
        [t('4. 回执与脱敏审计', '4. receipt & audit'), 'pass', t('PO-881 已落账，无敏感参数', 'PO-881 saved, redacted audit')],
      ],
      payload: {
        status: 'completed',
        tool: 'create_po',
        idempotencyKey: 'PO:Q-104',
        approval: { required: false },
        receipt: { poId: 'PO-881', amountCents: 320000 },
        audit: { event: 'tool.executed', tenant: 'erp', actor: 'alice', redacted: true },
      },
    },
    approve: {
      writes: 1,
      queries: 0,
      key: 'PO:Q-209',
      status: 'COMPLETED',
      tone: 'ok',
      summary: t('超阈值挂起 → 财务经理批准（SoD）→ 按同一键只写 1 次', 'suspended -> finance approved (SoD) -> executed once'),
      steps: [
        [t('1. authorize 鉴权', '1. authorize'), 'pass', t('buyer:alice 授权通过', 'buyer:alice authorized')],
        [t('2. approval 挂起复核', '2. approval gate'), 'pass', t('¥24,000 > ¥5,000 → manager:bob 批准', '$240 > $50 -> approved by bob')],
        [t('3. CAS 占位与执行', '3. CAS & execute'), 'pass', t('resume 后按 PO:Q-209 执行 1 次', '1 write under PO:Q-209')],
        [t('4. 回执与脱敏审计', '4. receipt & audit'), 'pass', t('PO-882 已落账，记录审批人 bob', 'PO-882 saved, reviewer=bob')],
      ],
      payload: {
        status: 'completed',
        tool: 'create_po',
        idempotencyKey: 'PO:Q-209',
        approval: { required: true, owner: 'alice', reviewer: 'bob', decision: 'approve' },
        receipt: { poId: 'PO-882', amountCents: 2400000 },
        audit: { event: 'approval.decided', tenant: 'erp', reviewer: 'bob', redacted: true },
      },
    },
    self_approve: {
      writes: 0,
      queries: 0,
      key: 'PO:Q-301',
      status: 'DENIED',
      tone: 'error',
      summary: t('SoD 职责分离拦截：申请人 alice 不能审批自己的申请', 'SoD blocked: requester alice cannot self-approve'),
      steps: [
        [t('1. authorize 鉴权', '1. authorize'), 'pass', t('buyer:alice 授权通过', 'buyer:alice authorized')],
        [t('2. approval 挂起复核', '2. approval gate'), 'blocked', t('alice 尝试自批 → DENIED', 'alice tried self-review -> DENIED')],
        [t('3. CAS 占位与执行', '3. CAS & execute'), 'skipped', t('未获批，下游 0 次写入', '0 downstream writes')],
        [t('4. 回执与脱敏审计', '4. receipt & audit'), 'pass', t('审计已记录拒绝决策', 'DENIED decision audited')],
      ],
      payload: {
        status: 'pending_approval',
        error: { code: 'DENIED', message: 'Separation of duties: owner cannot approve own write' },
        writeCalls: 0,
        audit: { event: 'approval.denied', tenant: 'erp', actor: 'alice', reason: 'SOD_CONFLICT' },
      },
    },
    lost_reply: {
      writes: 1,
      queries: 1,
      key: 'PO:Q-405',
      status: 'RECONCILED',
      tone: 'ok',
      summary: t('提交后断线 → 检查点保留 → reconcile 查回执恢复（绝不重复下单）', 'reply dropped -> reconcile reads receipt -> no duplicate write'),
      steps: [
        [t('1. authorize & approval', '1. authorize & approval'), 'pass', t('bob 已批准 PO:Q-405', 'bob approved PO:Q-405')],
        [t('2. 下游提交后断线', '2. execute (reply lost)'), 'warn', t('ERP 已创建 PO-889，回包超时', 'ERP committed PO-889, reply lost')],
        [t('3. reconcile 只读对账', '3. reconcile lookup'), 'pass', t('按 PO:Q-405 查到原回执（不重发）', 'Found receipt by key (no retry)')],
        [t('4. 状态收敛与审计', '4. settled & audited'), 'pass', t('writeCalls=1, receiptQueries=1', 'writeCalls=1, receiptQueries=1')],
      ],
      payload: {
        status: 'completed',
        tool: 'create_po',
        idempotencyKey: 'PO:Q-405',
        writeCalls: 1,
        receiptQueries: 1,
        receipt: { poId: 'PO-889', reconciled: true },
        audit: { event: 'write.reconciled', tenant: 'erp', key: 'PO:Q-405' },
      },
    },
  }

  function renderGuardrail(id) {
    const data = CASES[id]
    if (!data) return
    for (const btn of $$('[data-gr-case]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.grCase === id))
    }
    const stepsEl = $('#pg-gr-steps')
    stepsEl.replaceChildren()
    for (const [label, state, detail] of data.steps) {
      const card = document.createElement('div')
      card.className = 'pg-gr-step'
      card.dataset.state = state
      const strong = document.createElement('strong')
      strong.textContent = label
      const span = document.createElement('span')
      span.textContent = detail
      card.append(strong, span)
      stepsEl.append(card)
    }
    $('#pg-gr-writes').textContent = String(data.writes)
    $('#pg-gr-queries').textContent = String(data.queries)
    $('#pg-gr-key').textContent = data.key
    const statusEl = $('#pg-gr-status')
    statusEl.textContent = data.status
    statusEl.dataset.tone = data.tone
    $('#pg-gr-summary').textContent = data.summary
    $('#pg-gr-output').textContent = JSON.stringify(data.payload, null, 2)
  }

  for (const btn of $$('[data-gr-case]')) {
    btn.addEventListener('click', () => renderGuardrail(btn.dataset.grCase))
  }
  renderGuardrail('auto')
}
