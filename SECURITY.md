# Security Policy

[中文安全策略摘要](#中文安全策略摘要) · [Architecture & ADRs](docs/architecture.md) · [Isolation Verification](docs/isolation-check.md) · [Production Checks](docs/production.md)

## Supported Versions

Runtime support: core/host-only use (no DSH runtime) supports **Node.js 22+**; the DSH-backed runtime (`scripted`/DeepSeek/OpenAI models, DSH plugins) requires **Node.js 24.9+** and is recommended. On Node.js 22, npm skips the optional DSH packages with `EBADENGINE`. `dsh-app doctor` reports `nodeMinimum` (`>=22`), `dshNodeMinimum` (`>=24.9.0`), `nodeSupportsDsh` and `warnings`, and works without optional DSH (`dshInstalled: false`, `client`/`runtime` null, `profile: 'host'`).

`@yuhangwu97/dsh-app-sdk` is published on [npm](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.11.0) (`latest` = `0.11.0`). The npm package is published from GitHub Actions with [SLSA provenance](https://registry.npmjs.org/-/npm/v1/attestations/@yuhangwu97%2fdsh-app-sdk@0.11.0); the matching GitHub Release `v0.11.0` carries the SDK and browser-client tarballs with a `SHA256SUMS` file. Source on this branch (`feat/v1.0-foundation`) is the `0.12.0` release candidate and is not published yet; npm `latest` remains `0.11.0`. From `0.12.0`, the Studio console and enterprise verification code is released as the separate [`@yuhangwu97/dsh-app-studio`](docs/studio-package.md) package and plugin authoring/CI verification as [`@yuhangwu97/dsh-app-plugin-kit`](docs/plugin-kit.md) (`dsh-plugin`), both at the same version (in `0.11.0` Studio still shipped inside the core package and plugin-kit did not exist).

| Version | Status | Support |
| --- | --- | --- |
| `0.11.0` | Current npm release (`latest`) | Security fixes shipped in the next npm release |
| `0.12.0` (release candidate on `feat/v1.0-foundation`, not yet on npm): `@yuhangwu97/dsh-app-sdk`, `@yuhangwu97/dsh-app-studio` and `@yuhangwu97/dsh-app-plugin-kit` | Release candidate | Security fixes on the branch, shipped in the next npm release of all three packages |
| `< 0.11.0` (including `0.1.0-dev.*` preview snapshots) | Superseded | Unsupported — upgrade to `0.11.0` or later |

When installing from npm, use an exact version and `--ignore-scripts` unless you have explicitly audited the package scripts. When installing a release archive, verify it against the published `SHA256SUMS` file. Report vulnerabilities in `@yuhangwu97/dsh-app-sdk`, `@yuhangwu97/dsh-app-studio` or `@yuhangwu97/dsh-app-plugin-kit` (as well as the standalone browser client `@yuhangwu97/dsh-app-client`) through the same private channel and include the package name and version; the Studio console and enterprise handlers enforce the same host-session, authorization and safe-error boundaries as the core SDK, while its console origin, SSO and Docker deployment remain the deployer's responsibility ([deployment guide](docs/studio-deploy.md)). `dsh-plugin test`/`report` from `@yuhangwu97/dsh-app-plugin-kit` (like `dsh-app plugins verify|report`) execute third-party plugin code inside the DSH child and are compatibility checks, not sandboxes or security certifications: run them in containers/CI with no production secrets, review plugins and manifests first, and note that `dsh-plugin badge`/`matrix` only read report JSON (Node.js 22+).

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues, pull requests, or discussions.**

Use GitHub Private Vulnerability Reporting to notify the maintainers confidentially:

- **Primary channel:** [Open a private security advisory on GitHub](https://github.com/yuhangwu97/dsh-app-sdk/security/advisories/new)

### What to Include

To help us reproduce and resolve the issue quickly, please include:

1. **Affected version or commit SHA** (e.g., `v0.11.0` or `git rev-parse HEAD`) and runtime environment (Node.js version, OS, PostgreSQL version if applicable).
2. **Component or architecture layer** (e.g., `L1 runtime` bridge, `L2 knowledge` citation check, `L3 gateway` TOCTOU recheck, PostgreSQL RLS schema, or CLI/console).
3. **Clear reproduction steps** or a minimal proof of concept.
4. **Impact assessment** (e.g., cross-tenant data leak, privilege escalation, credential exposure, unauthorized tool invocation).
5. **Suggested fix or mitigation**, if you have one.

### Response Timeline

| Milestone | Target |
| --- | --- |
| Initial acknowledgement | Within **72 hours** |
| Triage & severity assessment | Within **7 calendar days** |
| Fix & coordinated advisory (High / Critical) | Target within **30 calendar days** (or an agreed timeline for complex changes) |

We follow coordinated vulnerability disclosure. Please give maintainers reasonable time to investigate, patch, and publish an advisory before public disclosure. We will credit reporters in the advisory unless anonymity is requested.

---

## Threat Model & Security Boundaries

DSH App SDK is designed as a **zero-trust host runtime boundary** around DeepSeek Harness (DSH) and enterprise knowledge/workflow backends. Understanding what the SDK enforces — and what remains the deployer's responsibility — is critical for safe production use.

### 1. Enforced by the SDK (In Scope)

| Security Control | Mechanism | Code / Doc Reference |
| --- | --- | --- |
| **Host-Child Credential Isolation** | Model API keys, database connection pools, host sessions, and business tool implementations remain strictly inside the host Node.js process. Each DSH child run receives a sanitized environment (`HOME`, `PATH`, `TMPDIR`, and ephemeral per-run `127.0.0.1` loopback URL + random UUID bearer tokens `APP_TOKEN` and `APP_MODEL_TOKEN`). The host bridge proxies model streaming requests and `/invoke` business tool callbacks. | [`src/runtime/runner.ts`](src/runtime/runner.ts), [`src/runtime/dsh-adapter/bridge.js`](src/runtime/dsh-adapter/bridge.js), [`src/runtime/dsh-adapter/index.ts`](src/runtime/dsh-adapter/index.ts) |
| **Disabled Shell & Filesystem Built-ins** | Every DSH child invocation generates a `0600` `service.patch.yml` that explicitly disables `persistent-bash`, `persistent-pwsh`, `tool-fs`, and `tool-working-directory`. On the first model turn, `checkToolInventory` validates that the advertised tool list matches the host's allow-list (`UNEXPECTED_TOOL` on mismatch). | [`src/runtime/runner.ts`](src/runtime/runner.ts) |
| **Mid-Flight TOCTOU Re-Authorization & Citation Reload** | `createTenantGateway` re-validates session identity (`authenticate` / `authenticateForOperation`), operation grants (`authorizeOperation`), and team/context invariants at request admission, before/after quota consumption, before/after every model call and business tool call, before/after memory persistence, and around audit completion. `askKnowledge` snapshots all retrieved passages (`id`, `revision`, `text`) and reloads/verifies **every seen passage** (including uncited ones) via `assertSources` before returning an answer or after `validateAnswer`. | [`src/gateway/tenant.ts`](src/gateway/tenant.ts), [`src/knowledge/answer.ts`](src/knowledge/answer.ts), [`docs/answer-validation.md`](docs/answer-validation.md) |
| **PostgreSQL `FORCE ROW LEVEL SECURITY` with Purpose-Split Logins** | `postgresSchema` enables and forces RLS (`ENABLE` + `FORCE ROW LEVEL SECURITY`) on `dsh_app.passages`, `dsh_app.checkpoints`, and optional `dsh_app.passage_terms`. Every unprivileged database login is bound in `dsh_app.bindings` to one `(tenant, purpose)` pair (`read`, `ingest`, or `workflow`) with `session_user = current_user` enforced, rejecting shared logins with `SET ROLE` and keeping owners/superusers/`BYPASSRLS` out of application pools. | [`src/knowledge/adapters/postgres-schema.ts`](src/knowledge/adapters/postgres-schema.ts), [`docs/postgres.md`](docs/postgres.md) |
| **Strict Zod Input/Output Boundaries & Safe Error Taxonomy** | Tool inputs are validated with `.strict()` Zod schemas and scalar parameter constraints; tool responses are capped at 64,000 bytes; HTTP gateway requests default to 65,536-byte max bodies and strict discriminated route schemas; durable workflow payloads are capped at 65,536 UTF-8 bytes of plain JSON. All failures map to fixed `DshError` codes (`AppError` is an alias) with `hint`/`docUrl`/`retryable`/`status` without leaking raw upstream auth, database, or model provider error strings, prompts, or PII. Studio console and enterprise handlers in `@yuhangwu97/dsh-app-studio` share the same error model and host-boundary rules. | [`src/runtime/tool.ts`](src/runtime/tool.ts), [`src/gateway/http.ts`](src/gateway/http.ts), [`src/contracts/errors.ts`](src/contracts/errors.ts), [`docs/studio-package.md`](docs/studio-package.md) |
| **Idempotent & Receipt-Reconciled Durable Approvals** | `durableWorkflow` and `approvalCheckpoint` persist state via atomic compare-and-swap transitions, re-verify owner and reviewer authorization predicates across process restarts, never auto-retry non-idempotent or `running` steps, and hold ambiguous failures in `running` when `reconcileOnError: true` until an authorized operator reconciles against an authoritative downstream receipt (`readReceipt`). | [`src/orchestration/durable.ts`](src/orchestration/durable.ts), [`src/orchestration/checkpoint.ts`](src/orchestration/checkpoint.ts), [`docs/durable.md`](docs/durable.md) |

### 2. Out of Scope / Deployer Responsibilities

The following threats **cannot** be mitigated solely by an in-process Node.js SDK and must be enforced by your deployment architecture:

- **Untrusted Third-Party JS Plugins Without Container Isolation:** Running `dsh-app plugins install ... --trust` executes third-party JavaScript inside the DSH child process with the child process's OS privileges. Although DSH shell/fs built-ins are disabled and host credentials are withheld, a malicious JS plugin can still access files, network sockets, or OS resources reachable by its child process unless isolated in dedicated per-tenant Linux containers (distinct PID/network/mount namespaces, read-only rootfs, non-root UID, dropped capabilities, `no-new-privileges`). See [`docs/isolation-check.md`](docs/isolation-check.md) and [`scripts/isolation.mjs`](scripts/isolation.mjs). Mutually untrusted plugins sharing a single worker container are **not** sandboxed from one another. The same applies to `dsh-plugin test|report` from `@yuhangwu97/dsh-app-plugin-kit` and `dsh-app plugins verify|report`, which load and execute the plugins named in a manifest/probe inside the DSH child; run them only on reviewed manifests in isolated CI/containers, and treat a passing report as a compatibility check for the recorded environment, not a security certification.
- **Network Egress Policies, SSRF Controls & TLS:** The SDK does not implement host firewalls, egress allow-lists, DNS pinning, TLS termination, or WAF/DDoS protection. Operators must restrict egress from model/gateway workers, terminate TLS at a hardened reverse proxy, and never accept arbitrary unvalidated URLs from end users for connectors, MCP servers, or verification configs.
- **Identity Provider (IdP) / SSO Deployment, Session Revocation & Key Rotation:** The host service is responsible for authenticating users, validating JWT/OAuth signatures and expiry, propagating directory revocation to `authenticate` / `authorizeOperation`, rotating API keys and database credentials, and protecting credentials at rest. Note that any process holding a tenant's PostgreSQL `read` login can set the transaction-local `dsh_app.reader` setting for any user within that same tenant — keep database credentials strictly inside trusted server-side configuration.
- **Provider Hard Spend Limits, Backups & Multi-Node Rate Limiting:** SDK usage monitors, cost estimators, and in-memory concurrency/quota limits are scoped to their configured backend and do not enforce hard billing caps at upstream LLM providers. Configure provider-side spend limits, encrypted backups with tested restore drills, and edge/distributed rate limiting separately ([`docs/production.md`](docs/production.md)).
- **Model Prompt Injection Semantics Beyond Structural Guards:** The SDK prevents prompt injection from invoking unauthorized tools, bypassing host `authorize` callbacks, or citing tampered/revoked passages. However, natural-language quality and domain-specific correctness still require host `validateAnswer` policies, scoped tools, human approvals for high-impact actions, and independent evaluation on your domain dataset.

---

## 中文安全策略摘要

- **漏洞私密上报：** 请**勿**在公开 GitHub Issue 或 PR 中披露安全漏洞。请通过 [GitHub Private Vulnerability Reporting](https://github.com/yuhangwu97/dsh-app-sdk/security/advisories/new) 私密提交，附带受影响版本/提交号、模块层次、最小复现步骤及影响评估。
- **响应 SLA：** 72 小时内确认收到，7 天内完成初步分级与评估，高危/严重漏洞目标 30 天内发布修复与公告。
- **Node.js 支持范围：** 核心/宿主模式（不启动 DSH 运行时）支持 **Node.js 22+**；DSH 支持的运行时（`scripted`/DeepSeek/OpenAI 模型、DSH 插件）需要 **Node.js 24.9+**（推荐）。Node.js 22 下 npm 会以 `EBADENGINE` 跳过可选 DSH 依赖；`dsh-app doctor` 在缺少可选 DSH 时仍可运行（`dshInstalled: false`、`client`/`runtime` 为 null、`profile: 'host'`），并报告 `nodeMinimum`（`>=22`）、`dshNodeMinimum`（`>=24.9.0`）、`nodeSupportsDsh` 与 `warnings`。
- **支持版本：** 当前 npm 发布版为 `0.11.0`（`latest`，由 GitHub Actions 发布并附带 SLSA provenance 证明；对应 GitHub Release `v0.11.0` 提供 tarball 与 `SHA256SUMS`）；`feat/v1.0-foundation` 分支上的 `0.12.0` 为发布候选（尚未发布到 npm，npm 最新版仍为 `0.11.0`）；自 `0.12.0` 起 Studio 控制台与企业验收代码拆分为同版本的独立包 `@yuhangwu97/dsh-app-studio`（`0.11.0` 仍内置在核心包中），插件作者与 CI 校验工具以同版本独立包 `@yuhangwu97/dsh-app-plugin-kit`（`dsh-plugin` CLI）发布；`@yuhangwu97/dsh-app-sdk`、`@yuhangwu97/dsh-app-studio`、`@yuhangwu97/dsh-app-plugin-kit`（以及独立浏览器客户端 `@yuhangwu97/dsh-app-client`）的安全问题请通过同一私密渠道上报并注明包名与版本；更早版本（含 `0.1.0-dev.*` 预览快照）不再提供安全更新。
- **SDK 强制边界：** 宿主-子进程回环桥接隔离模型密钥与业务工具；默认禁用 DSH 内置 shell/文件系统工具并校验首轮工具清单；请求全链路多点 TOCTOU 重验与知识引用全量重载；PostgreSQL `FORCE ROW LEVEL SECURITY` 搭配按租户与用途拆分的非特权账号；严格 Zod 输入/输出校验与固定安全错误码；面向非幂等操作的原子 CAS 审批与下游回执对账。
- **部署方责任边界：** 第三方 JS 插件（`--trust`）需先审计代码并在独立租户容器内运行（同一工作进程内互不信任的插件之间无沙箱）。`dsh-plugin test`/`report`（`@yuhangwu97/dsh-app-plugin-kit`）与 `dsh-app plugins verify|report` 同样在 DSH 子进程中加载并执行清单/探针指定的第三方插件代码，只是兼容性核验，不构成沙箱或安全认证；应在隔离的 CI 或容器中对已审核清单运行，报告只代表记录环境下的兼容性。`dsh-plugin badge`/`matrix` 仅读取报告 JSON（Node.js 22+）。网络出口策略、TLS、真实 IdP/SSO 与密钥轮换、模型商硬预算上限、异机备份恢复及跨节点限流均由实际部署环境负责并单独验收（详见 [`docs/isolation-check.md`](docs/isolation-check.md) 与 [`docs/production.md`](docs/production.md)）。
