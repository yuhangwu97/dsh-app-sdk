# Directory and external knowledge checks · 员工撤权与知识库验收

[中文说明](#中文说明) · [Identity gateway](enterprise-identity.md) · [Retrieval adapters](rag.md) · [Protocol tests](../test/production-access.test.mjs)

Both checks are opt-in. Use dedicated accounts, synthetic documents and approved servers. Place the following sections in the operator's private JSON file outside the repository, readable only by its owner. Substitute all sample values. Never accept these URLs from a browser or log the inputs, credentials or raw validation errors. Use HTTPS without embedded credentials, query strings or fragments. Only loopback tests may use HTTP. Redirects fail the check.

`checkDirectory` and `checkExternalKnowledge` accept the individual sections and a cancellation signal. Their results contain only `passed` and numeric `metrics`. A missing field, unexpected field, invalid response, timeout or cancellation fails the check. Validate configuration offline with `directorySchema.safeParse` or `externalKnowledgeSchema.safeParse`. Read only the `success` flag for logging.

```js
import { checkDirectory, checkExternalKnowledge } from '@yuhangwu97/dsh-app-studio'

// config is loaded by the trusted host. Run each check only in its approved window.
const directory = await checkDirectory(config.directory, AbortSignal.timeout(130_000))
const knowledge = await checkExternalKnowledge(config.externalKnowledge, AbortSignal.timeout(90_000))
if (!directory.passed || !knowledge.passed) process.exitCode = 1
```

## Observe a departure

```json
{
  "directory": {
    "gatewayURL": "https://gateway.example.org",
    "session": "REPLACE_EMPLOYEE_BEARER",
    "directoryURL": "https://identity.example.org/probe/member",
    "observerToken": "REPLACE_READ_ONLY_OBSERVER",
    "tenant": "shop",
    "user": "test-employee",
    "issuer": "https://identity.example.org",
    "subject": "test-subject",
    "query": "transfer policy probe",
    "passageId": "employee-only",
    "revision": "42",
    "waitMs": 120000,
    "pollMs": 1000,
    "timeoutMs": 10000
  }
}
```

1. Sign in a dedicated test employee through the enterprise identity gateway. The host handles OIDC or federation with LDAP or Active Directory. Supply the resulting gateway bearer, with enough lifetime left for the entire test. Prepare a known passage readable only by this employee.
2. Implement a **read-only host endpoint** at `directoryURL`. At verified login bind the SHA-256 digest of the bearer to its issuer, subject, employee, tenant and original expiry. Authenticate the separate observer token and authorize it only for that test identity. Resolve the digest against the stored binding and query live membership. Never echo unverified input or forward the employee bearer to the directory.
3. Start the check. After the gateway logs the successful employee search, have an authorized operator disable the test employee through the normal directory process. Keep the original session binding available for the observer. The SDK never changes membership. Restore test access separately after the run if appropriate.

The observer receives an authenticated JSON POST containing only `sessionSha256`, the lowercase hex digest of the exact token bytes in UTF-8 without the Bearer prefix. It returns HTTP 200 with exactly these fields. Replace the example digest and Unix expiry in seconds with the verified values.

```json
{
  "sessionSha256": "0101010101010101010101010101010101010101010101010101010101010101",
  "tenant": "shop",
  "user": "test-employee",
  "issuer": "https://identity.example.org",
  "subject": "test-subject",
  "active": true,
  "exp": 1900000000
}
```

The initial mapping must be active. The gateway must return the exact passage ID and revision for `POST /v1/search` with limit 1. At the first inactive observation, the same search with the **original** bearer must return HTTP 403 and exactly `{"error":{"code":"DENIED"}}`. A final observation must still be inactive. Identity, digest and expiry must stay unchanged and the session must remain within its original lifetime. An expired bearer, a 401, a stale grant or an empty result fails the run. Success requires `activeReads=1`, `disabled=1`, `deniedReads=1` and at least three `directoryReads`.

The total window `waitMs` defaults to 15,000 ms and permits 100–600,000 ms. The polling interval `pollMs` defaults to 500 ms and permits 100–30,000 ms below the total window. Both checks default to a 10,000 ms timeout per exchange, configurable from 1 to 60,000 ms.

## Check both retrieval services

Provision a protected dataset and a separate control dataset **on each provider**. Issue two distinct server credentials per provider. The restricted principal must have control access and no target access. Use the service root including any proxy prefix, omitting the API version. Each synthetic example chunk contains exactly its query text with no trailing newline.

```json
{
  "externalKnowledge": {
    "dify": {
      "baseURL": "https://dify.example.org",
      "apiKey": "REPLACE_DIFY_READER",
      "restrictedApiKey": "REPLACE_DIFY_RESTRICTED",
      "datasetId": "dify-target",
      "query": "dify target",
      "documentId": "target-document",
      "revision": "sha256:6b22b76edf85fcbee3948a7008980653f181e48447ca2e1cf3f23e467d361efd",
      "control": {
        "datasetId": "dify-control",
        "query": "dify control",
        "documentId": "control-document",
        "revision": "sha256:7f3601724c926f8a0437cbd6d518cd7e7a9c46fd99ce71eeeec90dc515057e0b"
      }
    },
    "ragflow": {
      "baseURL": "https://ragflow.example.org",
      "apiKey": "REPLACE_RAGFLOW_READER",
      "restrictedApiKey": "REPLACE_RAGFLOW_RESTRICTED",
      "datasetId": "ragflow-target",
      "query": "ragflow target",
      "documentId": "target-document",
      "revision": "sha256:88f7c137bbd9519f1a5421d4709c4b7db2925b4d29adc59edcd7cc942bcdd34e",
      "control": {
        "datasetId": "ragflow-control",
        "query": "ragflow control",
        "documentId": "control-document",
        "revision": "sha256:3ef52fa8ff3cb975e72c859bae4dbfc6f1946a60894481b52701ea30b0de2828"
      }
    }
  }
}
```

Freeze each expected `documentId` and chunk revision from an independently approved source. Compute `sha256:` plus the lowercase digest of the exact UTF-8 chunk content. For a nonblank Dify answer, append a newline and the original answer before hashing. One of the first five results must match both fields. Do not learn expected revisions from the run being scored.

A complete run sends eight retrieval requests and may incur provider charges. For each service it reads the target with the reader key, reads the control with the restricted key, repeats the target query with the restricted key and rechecks the control with that same key. The last read verifies that the restricted key remains usable. The SDK calls the provider transport directly without local document filtering. Success requires `difyReads=3`, `difyDenied=1`, `ragflowReads=3` and `ragflowDenied=1`.

Only an explicit HTTP 403 JSON response counts as a denial. Acceptable bodies are exactly `{"error":{"code":"DENIED"}}` or an object containing `code` and optionally `status` equal to 403 and a string `message`. Accepted codes are `forbidden`, `permission_denied`, `access_denied`, `DENIED` and `FORBIDDEN`. An empty result, a 401, a generic error or extra data fails. Where native denial formats differ, a trusted proxy may normalize only verified authorization denials. Record the enforcement point. This measures those service credentials at the configured endpoint. Application end-user and per-document controls need separate tests.

## Diagnose a single deployment

Use `diagnoseExternalKnowledge` when your deployment has one configured retrieval provider. Pass `dify` or `ragflow` as `provider` and that provider's section from the configuration above as `config`. Use the deployment-owned service root with a DNS hostname and an HTTPS certificate trusted by the Node.js runtime. The diagnostic validates the input before sending traffic. It uses the same request timeouts, refusal rules and content checks as the dual-provider check. A complete run sends four retrieval requests and may incur provider charges.

```js
import { diagnoseExternalKnowledge } from '@yuhangwu97/dsh-app-studio'

// providerConfig is the selected provider's section from the trusted host configuration.
const result = await diagnoseExternalKnowledge(
  { provider: 'dify', config: providerConfig },
  AbortSignal.timeout(90_000),
)
```

The CLI reads the same `{ "provider": "dify", "config": ... }` object from a private file. Restrict it to mode 0600 on Unix. The command exits with a nonzero status on failure.

```sh
dsh-app diagnose knowledge --config /secure/knowledge.json --json
```

From `0.12.0`, `dsh-app diagnose` loads the separate [`@yuhangwu97/dsh-app-studio`](studio-package.md) package; install it alongside the core SDK (`npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-studio-0.12.0.tgz`). The result contains `scope: 'single-provider'`, the selected `provider`, the `unverifiedProvider`, `passed` and numeric `metrics`. Success requires `reads=3` and `denied=1`. Invalid configuration raises a generic `INVALID_INPUT` error. `externalKnowledgeDiagnosticSchema.safeParse` supports offline validation. Log only its `success` flag. `verifyProduction` requires evidence from both providers to pass its `externalKnowledge` check.

## 中文说明

- 仅在获准的测试窗口使用专用账号和合成文档。配置放在仓库外的私有文件，避免将密钥、会话和完整错误写入日志。上面的两个 JSON 片段分别提供 `directory` 和 `externalKnowledge` 字段。
- 由企业认证网关完成 OIDC 登录或 LDAP、AD 联邦认证。宿主提供独立的只读查询接口，按已验证的会话摘要查实时员工状态。确认首次搜索命中后，由管理员在目录中停用专用测试账号。SDK 等待状态变化并用原会话复查，要求明确拒绝且再次确认停用。SDK 不修改目录，也不会自动恢复账号。
- Dify 和 RAGFlow 各准备两个数据集和两份不同权限的凭据。受限凭据须在拒绝前后都能读取对照文档。核对文档 ID 和预先冻结的段落内容摘要。完整执行共发起八次检索，可能产生费用。若由代理执行授权，报告应注明实际验证的代理边界。应用内的用户权限仍需单独验证。
- 命令行可运行 `dsh-app diagnose knowledge --config /secure/knowledge.json --json`（0.12.0 起该命令需要安装 [`@yuhangwu97/dsh-app-studio`](studio-package.md)）。私有配置只含 `provider` 和 `config` 两项，使用部署方提供的只读凭据。一次成功诊断会发起四次检索，可能产生费用。失败时进程退出码非零。
- 只部署一家时，从 `@yuhangwu97/dsh-app-studio` 导入 `diagnoseExternalKnowledge`。传入 `{ provider, config }` 和取消信号，`config` 直接取所选平台的配置段。单平台结果通过 `scope` 和 `unverifiedProvider` 标记验收范围。`verifyProduction` 的外部知识库验收仍要求 Dify 和 RAGFlow 均通过。
- 本地回环测试只验证协议和失败处理。真实验收还需在目标环境运行并留存脱敏结果、环境版本、目录操作审计与服务端授权记录。
