# Durable sagas: compensation, timers, signals and reconciliation

A host-driven saga/compensation engine for multi-step writes with reverse compensation, timers, signals, event log and reconcile. **Status (Unreleased on `main`):** library in tree, `/orchestration` exports; **no background daemon, no exactly-once/distributed locks**; 0.13.0 release-candidate branch predates this batch.

## 1. API (`@yuhangwu97/dsh-app-sdk/orchestration`)

- `createSaga(config)` / `defineSaga(config)` — steps with actions/compensations (reverse order), rollback/compensated final statuses; cross-step idempotency keys/retry; `reconcile` hook; authorization/tenant checks.
- Timers (`waitForTimer`/`sleep`) and signals (`waitForSignal`) are **host-driven** with a fake clock for tests; timeout handling; event log (no args/secrets).
- Durable checkpoint store (`CheckpointStore`) for run state; host drives `run`/`resume`/`tick`; no background daemon/timers by default.
- Limitations: no exactly-once/distributed locks; no background daemon; host must run ticks/resumes and wire authorization/tenant; compensation actions are host-owned and must be idempotent; event log has no args/secrets; no distributed saga coordinator.
- Tests: `test/saga.test.mjs` (13). See also [Workflow](workflow.md) · [Durable](durable.md) · [Checkpoint](checkpoint.md).
