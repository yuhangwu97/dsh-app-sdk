# Workflow controls and review

Route requests by amount and send missing data to a reviewer. The built-in 申请金额分流 template transforms text locally. It uses no model, calls no external tool and makes no payment or approval decisions.

## Try the canvas

1. [Start Studio](studio.md) as an administrator. Install 申请金额分流 from the marketplace with ID `intake` and open the editor.
2. Select 读取申请金额 to inspect its template, success edge and fallback edge. Select 金额是否达到 1000 to change the comparison or add rules.
3. Click 填入示例, preview the flow and try each JSON input below. Expand the trace to inspect its path. Previews never create approvals.
4. Publish and repeat on the employee page with a fresh request ID for each submission. Check 运行调试 and the approval inbox. Draft edits affect deployed runs only after publication.

![Amount routing with a review fallback](assets/studio-flow.png)

| Input | Default route | Published result |
| --- | --- | --- |
| `{"amount":1800}` | Extract → match → high amount | Document reminder, null `approvalId` |
| `{"amount":200}` | Extract → otherwise → standard | Document reminder, null `approvalId` |
| `{}` | Missing field → fallback → review | Draft with approval ID |
| `{"amount":"pending"}` | Extract succeeds, numeric comparison fails | `INVALID_INPUT`, no approval |

## StudioStep

Use a [createEnterpriseConsole](studio.md#createenterpriseconsole) instance and an authenticated administrator. This example assumes the `intake` template is installed. The last call publishes the current draft. Use the latest version for each preview, save or publication.

```js
const { studio, version } = await instance.view(admin)
const { id, steps } = studio.installed.find(app => app.id === 'intake')
const preview = await instance.runStudio(admin, {
  id, steps, version, input: JSON.stringify({ amount: 1800 }),
})
console.log(preview.trace.map(({ id, route }) => [id, route]))
await instance.apply(admin, { type: 'flow', id, steps, version, publish: true })
```

Use `kind: 'map'` for a text transformation at the top level or in one inline subflow. This fragment requires both target nodes in the same graph. With fallback enabled, the order of `next` is success followed by fallback.

```js
{ kind: 'map', id: 'extract', x: 200, y: 50, label: 'Extract',
  instruction: '{{input.amount}}', onError: true, next: ['threshold', 'check'] }
```

| Variable | Source |
| --- | --- |
| `{{input}}` | Current input. Only the entry receives the original request directly |
| `{{input.order.lines.0.sku}}` | Parse current input as JSON and follow own properties and zero-based array indexes |
| `{{from.price}}` | Output of direct parent `price` if it selected this edge |
| `{{from.price.total}}` | Read one field of the specified parent's JSON, useful at parallel joins |

Substitution runs once. Joins combine active parent outputs with two newlines. For separate JSON documents, use `from` to address each parent. Legacy sequential lists have no stable edge IDs and accept only `input`. Templates have no access to untaken branches, arbitrary ancestors, environment variables or functions. Check incoming edges before passing sensitive fields to downstream tools.

A template takes up to 600 UTF-16 units and 24 placeholders. A path has up to 160 units and eight field segments. Use letters, digits, underscores and hyphens for keys. The names `constructor`, `prototype` and `__proto__` are forbidden. Values can be nonempty strings, finite numbers or booleans. Output is plain text. Validate and encode it in the host before calling structured APIs. Outputs longer than 16,000 UTF-16 units stop execution.

## conditions

A branch defaults to a case-sensitive keyword search. Choose 满足全部条件 or 满足任一条件 for a rule group. Leave `instruction` empty and provide 1–6 rules in `conditions`. Only the selected target receives the unchanged input. List the match target first and the alternative second.

```js
{
  kind: 'branch', id: 'route', x: 200, y: 50, label: 'Priority',
  instruction: '', next: ['priority', 'standard'],
  conditions: {
    mode: 'all',
    rules: [
      { field: 'input.amount', op: 'gte', value: '1000' },
      { field: 'input.category', op: 'eq', value: 'travel' },
    ],
  },
}
```

- Set `field` to the same path used for mapping without braces. Supply `value` as a trimmed string of up to 160 units.
- `eq`, `neq`, `contains` and `startsWith` perform case-sensitive text comparisons.
- `gt`, `gte`, `lt` and `lte` compare plain decimal numbers. Unit suffixes, exponent strings and values outside the safe integer range are invalid. For money, convert to integer minor units in your host.
- `exists` checks for a nonempty scalar and requires an empty comparison value. Other operators reject missing fields and invalid comparisons with `INVALID_INPUT`. Each rule runs, even in `any` groups. To handle missing data, use a separate existence branch or a mapping with fallback.

## onlyOnError

The single exit may be a `review` step. Its default is to submit every result. Choose 仅异常路径复核 (`onlyOnError: true`) to submit only when a mapping or retrieval actually took its fallback edge, including inside an inline subflow. This option requires an enabled fallback in the graph. A normal path passes through unchanged. Keep the default if all results require review.

- A missing or blank mapping field, invalid JSON or unsupported value sends only `[映射异常 · 缺少有效字段]` to the fallback. Without fallback this returns `INVALID_INPUT`. Invalid templates and links are rejected before saving.
- Retrieval fallback covers only empty results and exhausted busy retries. Authorization errors, budget limits, cancellation, model errors and plugin failures stop execution. A review step cannot undo earlier side effects.
- Preview `trace[].route` and [run history](runs.md#instanceview) `nodes[].route` record decisions as `matched / otherwise` for branches, `success / fallback` for mappings and retrieval, and `submitted / skipped` for review. Confirm actual submission using the published response's `approvalId` and approval records.
- [Recovery](recovery.md) rechecks permissions, step fingerprints and routes. Unknown external writes are never automatically repeated.
