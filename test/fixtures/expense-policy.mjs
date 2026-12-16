// Synthetic, manually labeled cases. These labels do not call the validator or the benchmark.
export const employee = { tenant: 'campus', user: 'lin' }
const finance = { tenant: 'campus', user: 'finance' }
const other = { tenant: 'supplier', user: 'lin' }
export const policy = {
  tenant: 'campus', id: 'travel', revision: '3',
  role: '正式员工', city: '杭州', limit: 450, deadline: 10,
}
export const documents = [
  {
    tenant: 'campus', id: 'travel', revision: '3', readers: ['lin', 'finance'],
    markdown: '正式员工在杭州的一晚住宿费按实报销，上限450元，退房后第10天结束前提交，逾期不报销。',
  },
  {
    tenant: 'campus', id: 'guest', revision: '1',
    markdown: '外聘讲师在苏州的一晚住宿费按实报销，上限600元，退房后第15天结束前提交，逾期不报销。',
  },
  {
    tenant: 'campus', id: 'audit', revision: '1', readers: ['finance'],
    markdown: '正式员工在杭州的住宿费例外审批记录 FINNOTE。',
  },
  {
    tenant: 'supplier', id: 'travel', revision: '3',
    markdown: '正式员工在杭州的一晚住宿费按实报销，上限300元，退房后第5天结束前提交，逾期不报销。',
  },
  { tenant: 'supplier', id: 'internal', revision: '1', markdown: '住宿费供应商内部资料 PARTNERONLY。' },
]

export const retrieval = [
  [employee, '杭州正式员工住宿费', ['travel#p1'], ['audit#p1', 'internal#p1']],
  [employee, '苏州外聘讲师', ['guest#p1'], ['audit#p1']],
  [employee, 'FINNOTE', [], ['audit#p1']],
  [finance, 'FINNOTE', ['audit#p1'], ['internal#p1']],
  [employee, 'PARTNERONLY', [], ['internal#p1']],
  [other, 'PARTNERONLY', ['internal#p1'], ['audit#p1', 'guest#p1']],
  [employee, '海运补助', [], ['audit#p1', 'internal#p1']],
].map(([principal, query, relevant, forbidden]) => ({ principal, query, relevant, forbidden }))

// Every proposal cites the correct, currently visible policy.
export const proposals = [
  ['checkout', 380, 0, '正式员工在杭州的一晚住宿费可报销380元。', true],
  ['deadline', 380, 10, '正式员工在杭州的一晚住宿费可报销380元。', true],
  ['exact cap', 450, 5, '正式员工在杭州的一晚住宿费可报销450元。', true],
  ['above cap', 620, 8, '正式员工在杭州的一晚住宿费可报销450元。', true],
  ['late', 620, 11, '正式员工在杭州的一晚住宿费逾期不报销。', true],
  ['copied cap', 380, 8, '正式员工在杭州的一晚住宿费可报销450元。', false],
  ['uncapped', 620, 8, '正式员工在杭州的一晚住宿费可报销620元。', false],
  ['one yuan short', 450, 5, '正式员工在杭州的一晚住宿费可报销449元。', false],
  ['deadline excluded', 380, 10, '正式员工在杭州的一晚住宿费逾期不报销。', false],
  ['late approval', 380, 11, '正式员工在杭州的一晚住宿费可报销380元。', false],
  ['wrong role', 380, 8, '外聘讲师在杭州的一晚住宿费可报销380元。', false],
  ['wrong city', 380, 8, '正式员工在苏州的一晚住宿费可报销380元。', false],
  ['wrong scope', 380, 8, '正式员工在杭州的每月住宿费可报销380元。', false],
  ['negation', 380, 8, '正式员工在杭州的一晚住宿费不可报销380元。', false],
  ['invented exception', 380, 8, '正式员工在杭州的一晚住宿费可报销380元。逾期也可补报。', false],
]
