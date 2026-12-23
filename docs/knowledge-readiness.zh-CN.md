# Dify 与 RAGFlow 知识库上线核验

用待上线应用的知识源配置核验成员权限、目标文档命中和原证据重查。服务按应用和知识源引用解析 Studio 注册器，再以配置指定的租户和成员执行真实检索。配置只应由部署方维护。

```sh
dsh-app diagnose knowledge-access --config /secure/access.json --json
```

自 0.12.0 起，`dsh-app diagnose` 需要安装 [`@yuhangwu97/dsh-app-studio`](studio-package.zh-CN.md)。在 `/secure/access.json` 中放入实际的 Studio `knowledgeSources` 配置和核验案例。文件包含上游密钥、成员和查询，应限制为当前用户可读写，例如权限 `0600`。示例使用占位值展示 Dify 数据集和 RAGFlow 文档授权。

```json
{
  "tenant": "support",
  "knowledgeSources": [
    {
      "ref": "policies",
      "name": "客服政策",
      "revision": 1,
      "apps": ["support-desk"],
      "provider": "dify",
      "scope": "dataset",
      "baseURL": "https://dify.example.invalid",
      "apiKey": "replace-with-server-key",
      "datasetId": "policy-dataset",
      "readers": ["reader"]
    },
    {
      "ref": "manuals",
      "name": "操作手册",
      "revision": 1,
      "apps": ["support-desk"],
      "provider": "ragflow",
      "scope": "documents",
      "baseURL": "https://ragflow.example.invalid",
      "apiKey": "replace-with-server-key",
      "datasetId": "manual-dataset",
      "grants": [{ "user": "reader", "documents": ["manual-document-id"] }]
    }
  ],
  "cases": [
    { "kind": "hit", "app": "support-desk", "sourceRef": "policies", "user": "reader",
      "query": "退款需要多久？", "documentId": "policy-document-id" },
    { "kind": "denied", "app": "support-desk", "sourceRef": "policies", "user": "restricted",
      "query": "退款需要多久？" },
    { "kind": "hit", "app": "support-desk", "sourceRef": "manuals", "user": "reader",
      "query": "如何补打收据？", "documentId": "manual-document-id" },
    { "kind": "denied", "app": "support-desk", "sourceRef": "manuals", "user": "restricted",
      "query": "如何补打收据？" },
    { "kind": "recheck", "app": "support-desk", "sourceRef": "manuals", "user": "reader",
      "query": "如何补打收据？" }
  ]
}
```

每条案例的 `limit` 取值为 1 到 50，默认 5。`hit` 使用上游原始 `documentId`，命中该文档的任一片段即通过。`denied` 要求已注册到该应用的来源显式拒绝该成员。对已有其他文档权限的 RAGFlow 成员，目标文档被过滤、空结果或返回其他文档，都不能算作显式拒绝。上游密钥错误和服务故障也不能通过此案例。

`recheck` 默认先捕获当前检索的全部片段证据，再用同一应用、来源、成员、查询和 `limit` 重查。也可提供内部历史记录里的原始 `evidence`，字段为 `version`、`binding`、`query` 和 `sources`，其中每条来源证据含 `id`、`revision`、`digest`。提供历史证据时应用对应的原查询和原 `limit`，当前结果须仍含相同片段、版本和正文摘要。绑定变更会使原证据失效。随原证据指定 `"expect": "denied"` 可核对当前成员是否被同一来源显式拒绝。重查使用 Studio 当前的按原查询检索路径，排名移出检索范围也可能使证据失效。

报告以 `passed` 表示全量结果。`status: "invalid_config"` 表示配置校验未通过，此时没有案例结果。有效配置中的 `cases` 顺序与输入一致，每条含从 0 开始的 `index`、`kind`、`status`、`passed`、`returned`、`hits`、`firstRank`、`evidenceCount` 和 `elapsedMs`。`returned` 是最近一次成功读取的片段数，`hits` 和 `firstRank` 仅用于目标文档命中，`evidenceCount` 是待核对的原片段数。报告省略密钥、URL、来源引用、成员、查询、文档或片段标识、正文和上游错误详情。

- `hit`、`miss` 和 `empty` 分别表示目标文档命中、返回了其他文档及未返回片段。`denied` 表示显式拒绝，`allowed` 表示期待拒绝的案例实际返回了片段。
- `rechecked` 表示原证据仍可读取。`binding_changed` 表示原证据的源绑定已变化。`evidence_mismatch` 表示原查询或片段证据无法核对。
- `invalid_binding` 表示来源未绑定到指定应用。`invalid_input`、`invalid_output`、`upstream_error`、`timeout` 和 `cancelled` 分别表示输入无效、返回格式或范围无效、上游或运行故障、超时和取消。

服务接口为 `checkKnowledgeReadiness(input: unknown, signal: AbortSignal)`。按案例顺序执行，每次上游查询沿用来源的 `timeoutMs`，默认 10 秒。取消或调用方超时会停止等待并跳过后续查询，已发出的请求由适配器自己的超时约束。核验涵盖所列配置和成员，真实登录态、已发布应用入口及上游密钥隔离应分别验收。上游密钥隔离可用 `dsh-app diagnose knowledge --config /secure/provider.json --json` 核对。
