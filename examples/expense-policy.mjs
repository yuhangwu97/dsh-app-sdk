// Host-side check for a synthetic one-night expense policy. No model or payment API.
import assert from 'node:assert/strict'
import { askKnowledge, identity, markdownKnowledge, z } from '@yuhangwu97/dsh-app-sdk'

const name = z.string().regex(/^\p{Script=Han}{1,16}$/u)
const money = z.int().min(1).max(999999)
const policySchema = z.strictObject({
  tenant: z.string().min(1),
  id: z.string().min(1),
  revision: z.string().min(1),
  role: name,
  city: name,
  limit: money,
  deadline: z.int().min(1).max(365),
})
const claimSchema = z.strictObject({ yuan: money, day: z.int().min(0).max(3650) })

// Select the approved rule, authenticated employee and expense in trusted code.
// The day of checkout is day 0. The rule uses whole yuan and an inclusive deadline.
export function expenseQuestion(who, rule, expense) {
  const owner = identity(who)
  const policy = policySchema.parse(rule)
  const { yuan, day } = claimSchema.parse(expense)
  if (owner.tenant !== policy.tenant) throw Error('Policy tenant mismatch')
  const { role, city, limit, deadline } = policy
  const query = role + city + '住宿费'
  const subject = role + '在' + city + '的一晚住宿费'
  const source = subject + '按实报销，上限' + limit + '元，退房后第' + deadline + '天结束前提交，逾期不报销。'
  const question = subject + '为' + yuan + '元，退房后第' + day + '天提交。' +
    '请用“' + subject + '可报销X元。”或“' + subject + '逾期不报销。”作答。'
  const expected = subject + (day > deadline ? '逾期不报销。' : '可报销' + Math.min(yuan, limit) + '元。')
  return {
    query,
    question,
    validateAnswer(candidate) {
      const { principal, citations, answer } = candidate
      if (principal.tenant !== owner.tenant || principal.user !== owner.user ||
          candidate.query !== query || candidate.question !== question || citations.length !== 1)
        return false
      const [passage] = citations
      return passage.id === policy.id + '#p1' && passage.revision === policy.revision &&
        passage.text === source && answer === expected
    },
  }
}

if (import.meta.main) {
  const who = { tenant: 'school', user: 'lin' }
  const policy = {
    tenant: 'school', id: 'hotel', revision: '2',
    role: '教师', city: '杭州', limit: 400, deadline: 7,
  }
  const knowledge = markdownKnowledge()
  knowledge.upsert({
    tenant: 'school', id: 'hotel', revision: '2', readers: ['lin'],
    markdown: '教师在杭州的一晚住宿费按实报销，上限400元，退房后第7天结束前提交，逾期不报销。',
  })
  const check = expenseQuestion(who, policy, { yuan: 350, day: 7 })
  const ask = (answer) => askKnowledge({
    ...check,
    knowledge,
    agent: { run: async () => ({ text: JSON.stringify({ answer, citations: [1] }) }) },
  }, who)
  // Copying the cap from the correct policy still overstates a smaller invoice.
  await assert.rejects(ask('教师在杭州的一晚住宿费可报销400元。'), { code: 'INSUFFICIENT_EVIDENCE' })
  const result = await ask('教师在杭州的一晚住宿费可报销350元。')
  assert.equal(result.answer, '教师在杭州的一晚住宿费可报销350元。')
  console.log(result)
}
