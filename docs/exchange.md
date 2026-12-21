# Private market and template sharing

Turn a saved workflow into a template for independent apps in your tenant or share it with another enterprise for review. The snapshot stays separate from later edits to the original. Only tenant administrators can access the private market.

## Reuse a draft in your tenant

1. Follow the [studio guide](studio.md). As the Tenant A administrator, install 工单分流 with app ID `triage` and save the draft.
2. Open 私有市场 at `/#exchange` and choose 从草稿创建. Select the saved app, enter template ID `triage-v1` and give it a name. Review every node, team task, subflow and instruction for confidential content.
3. Under 企业模板, expand 检查编排与摘要. Choose 安装草稿 and assign a fresh app ID such as `triage-copy`. The UI sets an initial budget of zero. Installation consumes an app slot and creates an unpublished draft.
4. Open the new draft in the [editor](studio.md). Review [plugin versions and grants](extensions.md), [retrieval sources](library.md), [model and cost settings](model-center.md). Preview and [publish the app](publishing.md). Use a new app ID for each additional installation.

![Private template sharing](assets/studio-exchange.png)

## Share with another tenant online

The demo allows `demo` and `north` to share in either direction. Choose 分发 on the source template, select `north` and confirm. Sign in as the Tenant B administrator. Open 私有市场 → 其他企业共享, verify the source, instructions and digest, then click 收录模板. Assign a local template ID and install the draft from 企业模板.

In production, register both consoles in the same [createMultiTenantConsoleHandler](studio.md#createmultitenantconsolehandler). The following configuration uses separate stores for two provisioned tenants. Only `east` can send to `north`. Configure the reverse direction separately. With [openEnterpriseHost](onboarding.md) or `createStudioHost`, put the same field on the sending tenant's entry.

```js
import { createEnterpriseConsole } from '@yuhangwu97/dsh-app-sdk/tooling'

const source = createEnterpriseConsole({
  tenant: 'east', store: eastStore, templateRecipients: ['north'],
})
const receiver = createEnterpriseConsole({ tenant: 'north', store: northStore })
```

`templateRecipients` defaults to an empty array and accepts up to 32 unique targets excluding the source. An administrator must still share each template explicitly. Withdrawing a share, deleting the source template or removing the recipient from the allowlist stops future listings. Material already received, local copies and installed apps remain available. Withdraw a share explicitly to prevent it from reappearing when the allowlist is restored.

## Export and import files offline

- In the private market choose 导出 JSON to obtain `<template-id>.dsh.json`. The recipient chooses 导入 JSON, reviews the contents and checks the digest through an independent channel before selecting 收录到私有市场.
- The editor's direct `{ id, template, steps }` export also works. It has no original checksum. Import creates a new digest and uses the draft ID as its name. Only accept files from a trusted source.
- The file picker accepts up to 60,000 bytes. The normalized packet must fit within 48,000 bytes. Console JSON requests are limited to 64 KiB. Files contain unencrypted instructions. Use approved transfer channels and protect stored copies.

## packStudioTemplate

Pass `{ name, steps }` to validate the workflow and obtain `{ template: { format: 'dsh.studio/1', name, steps }, sha256 }`. The packet contains instructions, layout, connections and plugin IDs. It excludes tenant members, grants, plugin code, credential settings, knowledge documents, reader lists, budgets, run logs and release history. Text embedded in instructions is copied verbatim.

```js
import { packStudioTemplate, parseStudioTemplate } from '@yuhangwu97/dsh-app-sdk/tooling'

const packet = packStudioTemplate({
  name: 'Ticket triage',
  steps: [{ kind: 'agent', label: 'Triage', instruction: 'Summarize this ticket.' }],
})
const json = JSON.stringify(packet)
const checked = parseStudioTemplate(JSON.parse(json))
console.log(checked.template.name, checked.sha256)
```

## parseStudioTemplate

Pass the deserialized packet to validate its schema, steps and checksum. Invalid packets raise `INVALID_INPUT`. The digest covers `JSON.stringify(template)` after normalization. Hashing the complete file produces a different value. Anyone can recompute the digest after editing a workflow, so verify the sender independently. Use `importTemplate` for direct canvas exports.

## instance.sharedTemplates

For trusted backend use only. The source calls `await source.sharedTemplates('north')` to obtain `[{ from, packet }]` for a permitted target with per-template shares. The host must verify the recipient tenant and administrator. Never forward a raw recipient value from the browser.

The management endpoint `POST /api/templates/offers` accepts `{ version }` from the receiving administrator and returns `{ incoming: [{ from, packet }] }`. The server derives the target from the authenticated session. More than 200 results raises `QUOTA_EXCEEDED`. Reading offers does not import them. A paused source stops serving templates. A paused receiver cannot list them.

## instance.apply

This example assumes a verified `east` administrator principal named `admin` and a saved draft with ID `triage`.

```js
const { version } = await source.view(admin)
const saved = await source.apply(admin, {
  type: 'saveTemplate', version, app: 'triage', id: 'triage-v1', name: 'Ticket triage',
})
await source.apply(admin, {
  type: 'shareTemplate', version: saved, id: 'triage-v1', recipient: 'north', enabled: true,
})
```

Read `templates`, `templateRecipients` and `version` at `GET /api/state`. Submit commands to `POST /api/action`. Send JSON with an administrator Bearer session and a matching `X-Console-Tenant` header for all POST requests. Include `type` and the latest console `version` in every command. SDK writes return the new version number. HTTP writes return a fresh snapshot.

| type | Additional parameters and effect |
| --- | --- |
| `saveTemplate` | `id, app, name`. Copy a saved application draft in this tenant |
| `importTemplate` | `id, packet`. The recipient imports a local copy with its own administrator identity and version |
| `installTemplate` | `id, template, name, budget`. New app ID, local template ID, app name and nonnegative integer budget in millionths of a yuan |
| `shareTemplate` | `id, recipient, enabled`. Use `true` to share or `false` to withdraw |
| `removeTemplate` | `id`. Remove the local template and stop sharing. Installed apps remain |

Each tenant can hold up to 40 templates. Use 1–64 ASCII letters, digits, underscores or hyphens for IDs and up to 100 characters for names. Withdrawal and removal remain available while paused. On `REVISION_CONFLICT`, refresh and check ID collisions, version and current sharing state.
