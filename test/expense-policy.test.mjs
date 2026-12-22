import assert from 'node:assert/strict'
import test from 'node:test'
import { askKnowledge, markdownKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { evaluateRetrieval } from '@yuhangwu97/dsh-app-sdk/knowledge'
import { expenseQuestion } from '../examples/expense-policy.mjs'
import { employee, policy, documents, proposals, retrieval } from './fixtures/expense-policy.mjs'

function load() {
  const knowledge = markdownKnowledge()
  for (const doc of documents) knowledge.upsert(doc)
  return knowledge
}

function propose(knowledge, check, answer, citations = [1], principal = employee) {
  return askKnowledge({
    knowledge,
    ...check,
    agent: { run: async () => ({ text: JSON.stringify({ answer, citations }) }) },
  }, principal)
}
const insufficient = { code: 'INSUFFICIENT_EVIDENCE' }

test('expense retrieval separates positive, empty and restricted cases', async () => {
  const metrics = await evaluateRetrieval(load(), retrieval, 5)
  assert.equal(metrics.positive, 4)
  assert.equal(metrics.negative, 3)
  assert.equal(metrics.recallAtK, 1)
  assert.equal(metrics.mrrAtK, 1)
  assert.equal(metrics.emptyAccuracy, 1)
  assert.equal(metrics.forbiddenHits, 0)
})

test('the right policy citation alone permits all 15 proposals, the rule rejects 10 wrong answers', async () => {
  const knowledge = load()
  let accepted = 0
  for (const [label, yuan, day, answer, valid] of proposals) {
    const check = expenseQuestion(employee, policy, { yuan, day })
    const { query, question } = check
    const baseline = await propose(knowledge, { query, question }, answer)
    assert.deepEqual(baseline.citations, [{ id: 'travel#p1', revision: '3' }], label)
    const reviewed = propose(knowledge, check, answer)
    if (valid) {
      assert.deepEqual(await reviewed, baseline, label)
      accepted++
    } else await assert.rejects(reviewed, insufficient, label)
  }
  assert.equal(accepted, 5)
  assert.equal(proposals.length - accepted, 10)
})

test('even a correct amount must match the request, reader and one approved source', async () => {
  const knowledge = load()
  const claim = { yuan: 380, day: 2 }
  const check = expenseQuestion(employee, policy, claim)
  const answer = '正式员工在杭州的一晚住宿费可报销380元。'
  const ask = (changes = {}, citations = [1], who = employee) =>
    propose(knowledge, { ...check, ...changes }, answer, citations, who)
  await assert.rejects(ask({ question: '能否报销机票？' }), insufficient)
  await assert.rejects(ask({ query: '杭州' }), insufficient)
  await assert.rejects(ask({}, [1], { ...employee, user: 'finance' }), insufficient)
  await assert.rejects(ask({}, [1], { ...employee, tenant: 'supplier' }), insufficient)
  await assert.rejects(ask({}, [2]), insufficient)
  await assert.rejects(ask({}, [1, 2]), insufficient)
  await assert.rejects(ask(expenseQuestion(employee, { ...policy, id: 'wrong' }, claim)), insufficient)
  await assert.rejects(ask(expenseQuestion(employee, { ...policy, revision: '2' }, claim)), insufficient)
  await assert.rejects(ask(expenseQuestion(employee, { ...policy, limit: 500 }, claim)), insufficient)
  await assert.rejects(ask({}, [1], { ...employee, user: 'unknown' }), insufficient)
})

test('only positive whole yuan, resolved tenant rules and exact answer wording are supported', async () => {
  const claim = { yuan: 380, day: 0 }
  for (const bad of [{ yuan: 0 }, { yuan: 3.5 }, { day: -1 }, { nights: 2 }])
    assert.throws(() => expenseQuestion(employee, policy, { ...claim, ...bad }))
  assert.throws(() => expenseQuestion(employee, { ...policy, tenant: 'supplier' }, claim))
  const check = expenseQuestion(employee, policy, claim)
  await assert.rejects(propose(load(), check, '杭州正式员工本次可报销380元。'), insufficient)
})
