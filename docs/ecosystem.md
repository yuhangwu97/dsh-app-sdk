# Reuse DSH ecosystem patterns

Start with the [enterprise workspace](quickstart.md). Run commands in the installed project. For older projects, extract the new ZIP in a separate directory and review changes before merging.

## Choose a pattern

| Need | Reference | What the SDK offers |
| --- | --- | --- |
| Share instructions | [Project skills](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/skills.md) | Explicitly load a reviewed set of local SKILL.md files |
| Organize reviews | [Planning with Files](https://github.com/OthmanAdi/planning-with-files) separates plan, findings and progress | The review-plan skill and optional official Todo tool. No workspace writes, hooks or automatic resumption |
| Inspect activity | [Better Sidebar](https://github.com/omdsh-dev/DSH-better-sidebar) and [Usage Stats](https://github.com/lanlandeli/dsh-usage-stats) | SDK-native panels for skills, requests, usage and receipts |
| Discover plugins | [DSH Works](https://github.com/dshworks/awesome-dsh-plugins) | Search its format-1 npm catalog by topic and repository stars |
| Retain selected information | [dsh-mnemon](https://github.com/omdsh-dev/dsh-mnemon) illustrates layered memory | Configure [gateway.chat](gateway-api.md#gatewaychat) with [retention](memory.md). The starter defaults to ephemeral history |
| Reuse remote tools | [MCP integration](mcp.md) | Bind approved tools, arguments and authorization in the host |

Third-party GUI, planning and memory plugins are not installed by this template. Review external dependencies and data handling before activation.

## Use project skills

Review the three project instructions under `.dsh/skills/<name>/SKILL.md`. Edit their bodies as needed.

| Name | Purpose | Try this |
| --- | --- | --- |
| policy-review | Distinguish policy thresholds and deadlines | In knowledge Q&A, ask what documents are needed for a CNY 5,000 purchase |
| case-handoff | Separate verified ticket facts from customer claims | Ask the agent to draft a handoff for a reported refund with no receipt |
| review-plan | Organize steps, evidence and status | Ask for a purchasing review plan with missing inputs |

Save the following as `show-skills.mjs` and run `node show-skills.mjs` to see the two names locally without a model key.

```js
import { loadSkillSet } from '@yuhangwu97/dsh-app-sdk/runtime'

const skills = await loadSkillSet(new URL('./.dsh/skills/', import.meta.url), [
  'policy-review', 'review-plan',
])
console.log(skills.map(skill => skill.name))
```

Edit the approved names in `business.mjs`. After authorizing online inference and configuring the server [model key](workspace.md), enable `DSH_LIVE_MODEL=1` and `DSH_ENABLE_SKILLS=1`. Restart, reconnect and check the tools panel. The selected instructions are sent with each agent or Q&A call. Keep credentials out of the files.

You may explicitly point the loader to `.agents/skills/`. It accepts the [instruction subset](skills.md) of directory skills. No automatic discovery, script execution or tool grants take place. See [loadSkillSet](agent-api.md#loadskillset).

## Enable task planning

After reviewing the [official Todo package](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.2-rc.5/packages/todo/tool-todo) and dependencies, pin the release in an isolated installation environment.

```sh
npm install --save-exact --ignore-scripts @deepseek-ai/dsh-tool-todo@0.2.2-rc.5
```

In live mode set `DSH_TRUST_TODO=1` on the server and restart. Ask the agent to plan a purchase review with a checklist. Check for `todo_write` in `executedTools`. The model may skip the tool. The list lasts one DSH run. Use [checkpoints](checkpoint.md) or [durable jobs](durable.md) for cross-request state.

## Search by popularity

```sh
npx --no-install dsh-app plugins search --dshworks memory --limit 5
npx --no-install dsh-app plugins search --dshworks planning --limit 5 --json
```

Only the [DSH Works market index](https://dsh.works/awesome-dsh-plugins/market/index.json) is fetched. Search terms stay local. Exact names come first, then matches by reported GitHub repository stars. Multiple packages can share one repository. Stars indicate attention to a repository. Check compatibility and trust separately.

```js
import { dshWorksIndex, searchPluginDirectory } from '@yuhangwu97/dsh-app-sdk/tooling'

const page = await searchPluginDirectory('planning', { index: dshWorksIndex, limit: 5 })
for (const row of page.matches) console.log(row.package, row.stars, row.selector)
```

Review license, source, file and network access. UI extensions may require the full DSH Web host. For a non-null selector, preview with the CLI’s suggested `--dry-run` and matching `--index`. For browse-only entries check `unavailableReason`. Verify the [tool inventory and receipts](plugin-compatibility.md) in isolation before [granting exact versions](plugin-api.md#loadapprovedplugins).

The 2026-12-17 snapshot had 16,251 packages and 3,744 matches for memory. Counts change. This feed has a 60-second default deadline and 64 MiB decoded limit. Other sources retain 20 seconds and 32 MiB. For offline use, pass a reviewed smaller snapshot with `--index` alone.

## Read workspace usage

Select **工作上下文 → 用量** after searching for expenses. The panel counts successful requests in the latest 30 conversations retained on this page. Local search uses no model. Q&A omits token details and agent usage may be partial. Refreshing or disconnecting clears the panel. For billing use [server-side metering](model-usage.md) and [provider reconciliation](production-billing.md).
