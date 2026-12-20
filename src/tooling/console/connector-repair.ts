import { z } from 'zod'

// Clients can send counters and a closed vocabulary only. Response paths, names,
// arguments, credentials, records and even the proposed edits stay in Studio.
const count = z.int().min(0).max(50)
const attempts = z.int().min(0).max(24)
const action = z.enum(['retryOnce', 'retryTwice', 'limit', 'responsePath', 'binding',
  'checkInput', 'checkResponse', 'checkService', 'checkFilter', 'checkLimit'])
export const repair = z.strictObject({
  step: z.int().min(1).max(6),
  issue: z.enum(['unavailable', 'budget', 'response', 'input', 'service', 'empty', 'filtered', 'recovered', 'limited']),
  httpStatus: z.int().min(100).max(599).optional(),
  calls: attempts, records: count, skipped: count, filtered: count, retries: attempts,
  loop: z.boolean(), retry: z.int().min(0).max(2),
  tried: z.array(z.strictObject({
    step: z.int().min(1).max(6), action: z.enum(['retryOnce', 'retryTwice', 'responsePath']),
  })).max(3).optional(),
  choices: z.array(action).min(1).max(6),
}).refine(r => {
  if (r.skipped + r.retries > r.calls || new Set(r.choices).size !== r.choices.length ||
      (r.httpStatus && [401, 403, 404].includes(r.httpStatus))) return false
  return r.choices.every(choice => {
    if (choice === 'retryOnce' || choice === 'retryTwice')
      return r.issue === 'unavailable' && [500, 502, 503].includes(r.httpStatus ?? 0) && r.calls > 0 &&
        r.retry < (choice === 'retryOnce' ? 1 : 2)
    if (choice === 'limit') return r.loop && r.issue === 'budget'
    if (choice === 'responsePath') return r.issue === 'response'
    if (choice === 'binding') return r.step > 1 && ['input', 'empty'].includes(r.issue)
    return true
  })
})

const selection = z.strictObject({ choice: z.int().min(0).max(5) })
export function repairProposal({ choices }: z.infer<typeof repair>, text: string) {
  if (typeof text !== 'string' || text.length > 256) return null
  try {
    const result = selection.safeParse(JSON.parse(text))
    return result.success && result.data.choice < choices.length ? result.data : null
  } catch { return null }
}

export const repairInstruction = `诊断一个只读 GET 节点的调试结果。仅返回 {"choice":0} 格式的 JSON。choice 是 repair.choices 的零基下标，只能选择一项。禁止输出解释、配置、字段或业务值。
tried 按顺序记录之前各轮已试过的调整。不要对同一步重复同一动作。复验后仍无法判断时选择人工核对。
根据 issue、HTTP 状态、调用与返回数量选择有证据的最小改动。retryOnce 和 retryTwice 是总重试上限 1 和 2，只在出现 500、502、503 时使用，优先较少次数。重试已恢复时不要增加重试。limit 用于缩小超出预算的循环。responsePath 是经验证的唯一候选响应层级。binding 是已有来源里的同名参数映射候选，空结果也可能正常，缺乏证据时优先人工核对。
checkInput、checkResponse、checkService、checkFilter、checkLimit 分别是人工核对输入、响应、服务、过滤条件和循环限制，不会改变业务规则。`
