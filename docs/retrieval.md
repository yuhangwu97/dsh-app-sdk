# Evaluate retrieval and rerank passages

[中文指南](#中文指南) · [Offline example](../examples/retrieval.mjs) · [Metric tests](../test/retrieval.test.mjs) · [Live fixture](../test/integration/live-postgres.mjs)

Start with the same passage labels, identities and cutoff for each retriever. Compare a baseline with the proposed change before connecting the model. The offline example uses a small local rule to move a detailed policy above a general overview. From the SDK checkout with dependencies installed, run the following commands.

```sh
npm run build
node examples/retrieval.mjs
```

## Rerank visible candidates

```js
import { textKnowledge } from '@yuhangwu97/dsh-app-sdk'
import { evaluateRetrieval, rerankKnowledge } from '@yuhangwu97/dsh-app-sdk/knowledge'

const principal = { tenant: 'shop', user: 'lin' }
const base = textKnowledge([
  { tenant: 'shop', id: 'intro', revision: '1', text: 'Returns overview' },
  { tenant: 'shop', id: 'policy', revision: '1', text: 'Returns within 7 days' },
  { tenant: 'shop', id: 'staff', revision: '1', text: 'Returns exception', readers: ['support'] },
])
const ranked = rerankKnowledge(base, async (_query, candidates) =>
  candidates.map(p => Number(p.text.includes('7 days'))),
)
const cases = [
  { principal, query: 'returns', relevant: ['policy'], forbidden: ['staff'] },
  { principal, query: 'exception', relevant: [], forbidden: ['staff'] },
]
const baseline = await evaluateRetrieval(base, cases, 1)
const proposed = await evaluateRetrieval(ranked, cases, 1)
```

`rerankKnowledge(base, score, candidateLimit = 20)` wraps a `Knowledge` reader. The underlying adapter must enforce tenant and reader access before returning candidates. For a requested limit `k`, the wrapper requests `max(candidateLimit, k)` rows. Both limits accept integers from 1 through 50.

The scoring callback receives the query and a copy of the visible passages. Return one finite number per candidate in the same order. Higher scores come first. Ties preserve the original order. After scoring, the wrapper calls `reload` if available, otherwise it repeats the search. It drops passages whose ID, revision or text no longer matches a visible result. This may return fewer than `k` rows. A scoring provider may already have received the query and visible text, so use a provider approved for those data. A scorer cannot recover passages missing from its candidate pool.

## Read the evaluation report

`evaluateRetrieval(knowledge, cases, k = 5, signal?)` runs 1–1,000 labeled searches sequentially. Labels are exact passage IDs. A Markdown document named `manual` may have IDs such as `manual#p1` and `manual#p2`. Regenerate labels after rechunking. Each case has a principal, query, a list of relevant IDs and an optional list of forbidden IDs. The lists must be distinct internally and disjoint from each other. An empty `relevant` list means a correct search returns nothing.

| Field | Interpretation |
| --- | --- |
| `hitRate` | Fraction of positive cases with at least one relevant passage among the first k results. |
| `recallAtK` | Average across positive cases of the fraction of expected IDs retrieved per case. |
| `mrrAtK` | Mean reciprocal rank of the first relevant result among positives. A miss contributes zero. |
| `emptyAccuracy` | Fraction of negative cases returning an empty list. |
| `forbiddenHits` | Count of forbidden passage occurrences across all returned results. Investigate any nonzero count, even when relevance improves. |

A metric with no applicable cases is `null`. The report includes `positive` and `negative` case counts. Per-case `rows` use zero-based case indices and one-based first-hit ranks, with `null` for a miss. Reports omit raw questions, passage IDs and text. Cancellation is checked before and after each search. In-flight calls need their own cancellation support.

## Compare lexical and hybrid search

Follow the [local PostgreSQL and model setup](postgres.md#local-evaluation), then run `npm run test:postgres:live` against the disposable test database. The fixture uses four synthetic Chinese paraphrases, the same student and the same indexed documents for both searches. It compares keyword-only retrieval with PostgreSQL keyword and BGE vector fusion. It checks the top result and looks for a teacher-only passage at cutoffs 1 and 5. A teacher lookup verifies that the restricted passage exists. Two separate model requests check the tenant-specific answer and exact citation revision.

The fixture computes its small batch of ONNX vectors in advance. It counts calls to the passage embedding callback for the initial import and for an identical [sync](sync.md). This checks that repeat ingestion skips the embedding callback. It does not measure online inference latency.

In the 2026-12-12 local run, the first sync invoked passage embedding five times for tenant A and twice for B. Repeating both batches made zero additional calls. Qwen3-1.7B-4bit returned the correct room and citation revision for both tenants.

| Mode | Hit rate@1 | Recall@1 | MRR@1 | Forbidden hits@1 | Forbidden hits@5 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Lexical | 0 | 0 | 0 | 0 | 0 |
| Hybrid | 1 | 1 | 1 | 0 | 0 |

The corpus and similarity threshold were chosen together. For business decisions, use a separate held-out set with paraphrases, ambiguous questions, no-answer cases and multiple permission levels. Track denied IDs for each identity. ID-only metrics cannot distinguish same-named passages from two tenants. Verify their contents, revisions and access separately. A zero forbidden count covers only the labeled cases and returned cutoff.

## 中文指南

先固定文档版本、用户身份、问题、目标片段与返回数量，再对比两种检索策略。构建后运行 `node examples/retrieval.mjs`，即可离线比较原始排序和一条简单重排规则。

`rerankKnowledge(base, score, candidateLimit = 20)` 从已执行租户和用户权限过滤的知识库读取候选。实际候选数上限取 `candidateLimit` 与请求数量中的较大值，二者均为 1 到 50 的整数。评分函数按候选顺序返回有限数字，分数越高越靠前，同分保留原顺序。评分后优先用 `reload` 复核，无此接口则重新检索。片段 ID、版本、正文或可见性有变化就丢弃该条，因此结果可能少于请求数量。外部评分服务可能已经收到问题和可见正文，接入前请确认处理权限。初筛未召回的资料无法靠重排找回。

`evaluateRetrieval(knowledge, cases, k = 5, signal?)` 依次评估 1 到 1,000 个用例。每条包含身份、问题、预期片段 ID 列表 `relevant` 和可选的禁止列表 `forbidden`。两个列表各自不能重复，彼此不能重叠。Markdown 文档按 `manual#p1` 等片段 ID 标注，切分变化后需重新核对。预期列表为空表示应当没有结果。

- `hitRate` 统计正例中至少命中一个目标片段的比例。
- `recallAtK` 先计算每个正例召回的目标片段占比，再取平均。
- `mrrAtK` 统计正例中首个正确结果排名倒数的均值，未命中计零。
- `emptyAccuracy` 统计负例中成功返回空列表的比例。无适用用例的指标为 `null`。
- `forbiddenHits` 累加返回结果中禁止片段出现的次数。出现一次也要排查。

逐题报告按从零开始的用例编号定位，首个命中的排名从一开始。报告不含原问题、片段 ID 或正文。中止信号在每次检索前后检查，进行中的调用需由底层适配器支持取消。

按[本机联调步骤](postgres.md#local-evaluation)准备临时数据库、BGE 和本地模型，运行 `npm run test:postgres:live`。脚本用四条中文改写问题比较关键词与混合检索，检查首位命中及前 1、前 5 条是否含教师专属资料，并用教师身份验证专属片段确实可查。另以两个租户分别核对回答和准确引用版本。向量由 ONNX 预先计算，重复同步统计的是片段向量回调次数，无法据此推算线上推理耗时。

2026 年 12 月 12 日本机实测中，两个租户首次同步分别调用向量接口 5 次和 2 次，重复同步均为 0 次。四道合成题的首位命中率、召回率和平均倒数排名在纯关键词模式下均为 0，混合检索下均为 1。两种模式前 1 和前 5 条均未命中禁止片段。Qwen3-1.7B-4bit 在两个租户下都答对了教室编号并引用了正确版本。

样本与相似度阈值一起选取。业务验收应使用独立测试集，纳入歧义、无答案和多种权限。跨租户的同名片段可能具有相同 ID，还需分别核对正文、版本及权限。禁止片段零命中仅覆盖已标注的用例和指定返回范围。
