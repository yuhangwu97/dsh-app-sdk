import { createAgent, textKnowledge, askKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const who = { tenant: 'school', user: 'student' }
const knowledge = textKnowledge([
  { tenant: 'school', id: 'lab-1', revision: '3', readers: ['student'], text: '实验报告请于周五提交。' },
  { tenant: 'school', id: 'rubric', revision: '1', readers: ['teacher'], text: '实验报告评分细则。' },
])

console.log('独立检索 · 不启动模型', await knowledge.search('实验报告', who))

const live = process.argv.includes('--live')
if (live && !process.env.DEEPSEEK_API_KEY) throw Error('Set DEEPSEEK_API_KEY to run the paid example.')
const agent = createAgent({
  model: live
    ? { apiKey: process.env.DEEPSEEK_API_KEY }
    : { script: scripted(JSON.stringify({ answer: '周五提交。', citations: [1] })) },
})
const result = await askKnowledge(
  {
    knowledge,
    agent,
    query: '实验报告',
    question: '实验报告什么时候交？',
  },
  who,
)
console.log(live ? '课程问答 · 在线模型' : '课程问答 · 本地模拟模型', result)
