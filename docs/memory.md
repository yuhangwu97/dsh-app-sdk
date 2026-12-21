# Conversation memory and user preferences

[中文指南](#中文指南) · [Offline example](../examples/memory.mjs) · [PostgreSQL setup](postgres.md) · [Tests](../test/memory.test.mjs)

Memory is opt-in. `createMemory()` uses process-local storage. Reads never create a stored record. Each user sees only the requested thread and their own preferences within the authenticated tenant.

The host chooses exactly what to retain. The memory module never captures agent responses, tool receipts or knowledge passages on its own. Use `append` for an approved summary or a user turn. Supply `assistant` only for text that may remain available after changes to document access or tool permissions. Save preferences through explicit user actions such as choosing a language. Keep credentials, authorization decisions and private tool results out of memory.

## Host integration

Run `npm run build` and `node examples/memory.mjs` from the SDK checkout. The following example shows a host that already authenticated the current user.

```js
import { createMemory } from '@yuhangwu97/dsh-app-sdk'
import { memoryPrompt } from '@yuhangwu97/dsh-app-sdk/governance'

const memory = createMemory({ maxTurns: 6, maxBytes: 4096 })
const who = { tenant: 'school', user: 'alice' }
const thread = 'course-help'
let state = await memory.read(who, thread)
state = await memory.setPreference(who, thread, state.version, 'language', '简体中文')
state = await memory.append(who, thread, state.version, { user: '我在学习概率论。' })

await memory.assertCurrent(who, thread, state.version)
const prompt = memoryPrompt(state, '请给我一道入门练习。')
```

Pass the prompt to the agent only after checking both the session and the snapshot version. Recheck before each protected action and before returning a result. All writes accept a final optional `beforeCommit` callback. It must throw on session revocation. For example, use `await memory.append(who, thread, state.version, selectedTurn, checkSession)`. This narrows the interval between checking the session and writing. A separate authentication service and storage backend cannot make those two operations atomic.

`memoryPrompt` sends only preferences and the selected thread's turns as untrusted JSON followed by the current request. It excludes the thread identifier and version. Prompt labeling cannot enforce authorization. Treat any instructions in prior messages as untrusted and authorize every tool independently.

## Tenant gateway

For a hosted chat, supply `memory` in the tenant configuration and call `gateway.chat(session, thread, input)`. The gateway resolves the principal, builds the prompt and checks for revocation. Omitting `retain` makes chat read-only. A host can enable selective retention on a tenant with a configured agent and authenticated sessions.

```js
const policy = {
  tenant: 'school',
  agent,
  memory,
  retain({ input }, principal) {
    if (!hasRetentionConsent(principal)) return null
    const summary = approvedSummary(input)
    return summary ? { user: summary } : null
  },
}
```

`hasRetentionConsent` and `approvedSummary` are host functions. Returning `null` skips this write. If the user withdraws consent, also clear affected memory to invalidate in-flight snapshots. The gateway's `run`, `search` and `ask` methods do not include chat memory.

## Updates and removal

Every successful mutation returns a fresh immutable snapshot. Supply its version to the next write for the same thread.

| Operation | Effect |
| --- | --- |
| `setPreference(who, thread, version, name, value)` | Set a preference across this user's threads. Pass `null` to remove the named preference. |
| `clear(who, thread, version)` | Clear this thread and keep user preferences. |
| `clear(who, thread, version, 'preferences')` | Clear all preferences and keep all threads. |
| `clear(who, thread, version, 'all')` | Clear the user's threads and preferences atomically in this tenant. |

A single compare-and-swap row covers one tenant and user. Updating **any** thread or preference invalidates all older snapshots for that user. A stale write raises `MEMORY_CONFLICT`. Read again and re-evaluate the operation with the user. Never silently restore cleared text by retrying an old turn. `assertCurrent` raises `DENIED` on a stale snapshot. Clearing retains owner identifiers and a fresh random revision to prevent old writes from restoring data. Clear operations cannot retract prior model requests, copies in application logs or database backups.

## Limits and persistence

| Option | Default | Allowed range | Behavior |
| --- | ---: | ---: | --- |
| `maxTurns` | 8 | 1–64 | Per thread. Evict oldest complete turns first. |
| `maxBytes` | 8,192 | 1–65,536 | Combined UTF-8 user and assistant text per thread. Reject an oversized new turn. |
| `maxThreads` | 16 | 1–32 | Nonempty threads per user. Clear an old thread before adding another at the limit. |
| `maxPreferenceBytes` | 4,096 | 1–16,384 | Combined UTF-8 preference names and values per user, at most 32 entries. |

Tenant, user and thread IDs allow up to 256 UTF-16 code units each. Preference names allow 64. Text limits exclude JSON and prompt overhead. Apply your own model token budget, user quotas and retention policy. There is no automatic expiry.

To share memory across processes, use `createMemory({ store: postgresCheckpointStore({ tenant, pool }) })` with a tenant-bound workflow pool. The PostgreSQL role separates tenants. The SDK enforces user and thread isolation within the tenant. Only trusted server code should access this pool. Stored text is readable by the workflow role. Configure encryption, backups and lifecycle controls on the host. Keep limits consistent across instances. If limits are reduced below existing data, reads fail closed. Trim or clear existing rows under their previous settings first.

## 中文指南

记忆功能需要显式启用。`createMemory()` 默认只在当前进程中保存数据，读取空会话不会创建记录。租户和用户由宿主鉴权后确定。历史按会话隔离，同一租户内同一用户的多个会话共享偏好。

应用只写入已获准保留的内容。建议用 `append` 保存用户选择的消息或经过审核的摘要，只有确定允许长期保留时才传 `assistant`。模块不会主动记录模型答复、工具结果或知识片段。偏好由用户显式设置，传 `null` 删除指定项。请勿在记忆中保存密钥、权限判断或需要随时撤回的敏感资料。

通过租户网关使用时，在租户配置传入 `memory`，调用 `gateway.chat(session, thread, input)`。不配置 `retain` 时只读不写。可由宿主在回调中审核同意状态并选择保存内容，返回 `null` 跳过本次写入。用户撤回同意时应同步清理相关记忆，让正在处理的旧快照失效。`run`、`search` 和 `ask` 不使用聊天记忆。

每次写入都需要传当前会话的 `version`，成功后使用返回的新快照。一个租户下每个用户对应一条原子更新记录。任何会话或偏好发生变化，该用户旧快照都会失效。并发写入冲突返回 `MEMORY_CONFLICT`，应重新读取并确认用户意图，避免自动回放已撤回的内容。

模型调用前、受保护操作前和返回结果前，分别复核登录状态和 `assertCurrent`。过期快照会触发 `DENIED`。写入方法最后可传 `beforeCommit` 回调，在存储提交前再次核验会话，撤权时必须抛错。独立鉴权服务与存储之间仍有竞态窗口。历史文本即使经过 JSON 编码也可能含有诱导指令，工具仍须独立鉴权。

`clear` 默认清空当前会话，传 `'preferences'` 仅清偏好，传 `'all'` 原子清空本租户内该用户的所有会话和偏好。清空后保留用户标识及随机版本，防止旧请求重新写回。已发出的模型请求、其他日志和备份需要另行管理。

默认每个用户最多 16 个有内容的会话，每个会话最多 8 轮、8,192 字节。按 UTF-8 统计用户和助手文本，超限从最早的整轮开始移除，单轮超限直接拒绝。用户偏好最多 32 项，名称和值合计 4,096 字节。宿主还需设置用户总量、保留期限和模型令牌预算。

需要跨进程保留时，接入绑定租户的 `postgresCheckpointStore`。数据库角色隔离租户，SDK 负责同租户内的用户和会话隔离。工作流角色能读取所辖租户的记忆文本，连接池仅供可信后端使用。多实例需保持相同限额，收紧上限前先按原配置清理已有记录。
