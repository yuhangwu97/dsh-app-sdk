# Customize the enterprise workspace

[DSH ecosystem patterns](ecosystem.md) · Project skills, task planning, popular plugins and usage

After the [quickstart](quickstart.md), turn the sample handbook into a visitor desk assistant. The first two sections use local search and need no model key. All paths below are relative to the extracted or generated project containing `app.mjs`, `handbook.md` and `web/`.

![The workspace has conversation navigation, task shortcuts and a handbook panel](https://yuhangwu97.github.io/dsh-app-sdk/assets/enterprise-workbench.png)

## Add a visitor policy

1. Stop the server. Keep a copy of the original handbook and place the two sections below at the start of `handbook.md`. If you added a visitor section in the quickstart, move it here instead of duplicating it.
2. Save as UTF-8. Restart with `DSH_SESSION_TOKEN` as in the quickstart. Refresh the browser and reconnect.
3. Open the knowledge panel (**知识库**) and filter for “Visitor”. Select “Visitor registration” to see the location and required ID. Choose **检索相关内容** to search. Click **来源** under a result to inspect its source and revision.

```markdown
# Visitor registration

Visitors must show their booking reference at the ground-floor reception desk.

# Visitor parking

Use the east gate. Hosts must register the licence plate one day in advance.
```

The [server entry point](../examples/templates/enterprise.mjs) builds an in-memory search index at startup. It separately extracts the directory from level-one headings (`# `) with nonempty bodies. It uses the part of the heading before `·` as the title. The directory previews up to 24 chapters and stops at 32 KiB of serialized chapter data. **The directory filter only searches previews.** The main search box queries indexed passages. Handbook edits need a restart but no frontend build.

## Put common tasks on the home screen

Once connected, the task cards follow the chapter order, three at a time. Put common topics first. Selecting a card sends its title to `/v1/search`. This looks up a policy without registering a visitor or booking a space.

For custom icons and hints, add the following properties inside the `shortcuts` object in [web/workspace.jsx](../studio/enterprise-web/workspace.jsx).

```js
'Visitor registration': ['user', 'Find the desk and required ID'],
'Visitor parking': ['calendar', 'Check the entrance and booking deadline'],
```

Keys must match directory titles exactly. Other titles get a generic icon and hint. Before sign-in or when no preview is available, the page uses the keys in `shortcuts` as suggestions. Keep restricted titles and internal project names out of this public file.

| Change | Edit |
| --- | --- |
| Sidebar brand, welcome text, answers and citations | `brand`, `intro`, `Result` and `Citation` in [web/workbench.jsx](../studio/enterprise-web/workbench.jsx) |
| Logo, illustration, shortcuts and context panel | `Mark`, `Visual`, `Tasks` and `Context` in [web/workspace.jsx](../studio/enterprise-web/workspace.jsx) |
| Color and layout | `:root`, `.brand`, `.new` and `.composer` in [web/theme.css](../studio/enterprise-web/theme.css). Try `#0f766e` for `--accent` and adjust gradients separately |
| Browser title | Update both `title` in [web/index.html](../studio/enterprise-web/index.html) and `DSH_CLIENT_TITLE` in [web/build.mjs](../studio/enterprise-web/build.mjs) |

Run these commands from the project root. Install frontend dependencies only on first use or when they change.

```sh
npm install --prefix web --ignore-scripts
npm run build --prefix web
```

Restart Node.js and refresh the browser. Connect, start a new conversation (**新建对话**) and check the two cards, their icons and the returned passages. The server reads static assets at startup. A rebuild overwrites direct edits to `workbench.js` and `workbench.css`. Retain `enterprise-web/NOTICE.txt` and `enterprise-web/THIRD_PARTY_NOTICES.md` (plus the attribution header comments on locally adapted `AppFrame.tsx`, `DocumentTitle.tsx`, `columns.ts`, `control-row-layout.ts` and `message-clock.ts`) when redistributing.

## Choose a model and business tools

Set configuration through the server process environment. All modes require a separate `DSH_SESSION_TOKEN`. Live model requests may incur charges. Confirm that questions, retrieved passages and tool outputs are approved for transmission to the provider.

| Goal | Server configuration | What to check |
| --- | --- | --- |
| Local handbook search | Leave `DSH_LIVE_MODEL`, `DSH_TRUST_CALC` and `DSH_ENABLE_TICKETS` unset | Search returns passages. Model modes stay locked |
| Generate cited answers | Set `DSH_LIVE_MODEL=1` and supply `DEEPSEEK_API_KEY` | In **知识问答**, ask “What do visitors need for registration?” and check the cited policy |
| Use a calculator | In live mode, [review and install the plugin](community.md), provide `plugins.json` and set `DSH_TRUST_CALC=1` | Ask the agent (**智能体**) to calculate `1280 × 0.85`. Check for a `calc` call and the result 1088 |
| Read one ticket | In live mode, set `DSH_ENABLE_TICKETS=1`, HTTPS base URL `DSH_TICKET_API`, read-only `DSH_TICKET_TOKEN` and authorized `DSH_TICKET_ID` | Ask the agent for that ticket, then check `ticket_status` and the upstream status |

The [business tool configuration](../examples/templates/business.mjs) allows only `calc` from `dsh-calc-tool@0.1.0`. The ticket connector calls `GET /tickets/{id}` and expects a matching ID, for example `{"id":"A41","status":"open"}`. Valid states are `open`, `pending` and `closed`. Adapt the path, permission check and output fields together when changing services.

Restart and reconnect after configuration changes. **工具中心** lists enabled capabilities. Check `executedTools` and `receipts` in the current `/v1/run` response for actual calls. History stays in the current tab and clears on refresh or disconnect. For context across requests, see [conversation memory](memory.md).

## Troubleshooting

| Symptom | First check |
| --- | --- |
| Search finds a missing chapter | Clear the directory filter. Check the heading level, nonempty body and preview limits |
| Styles stay unchanged | Rebuild the correct project, restart its server and use the printed `127.0.0.1` address |
| Repeated sign-in prompts | Check the current server session token. A 401 from `GET /session` indicates authentication failure. For 403, check the origin and operation permissions |
| Enabling a plugin prevents startup | Check live mode, manifest location, exact version, tool name and install directory. Keep the allowlist narrow |

**Before adding users**, replace the single local identity and full-handbook grant. The sample `GET /session` returns preview text directly. Filter the directory, text, tools and modes for the current caller, and recheck permissions on every business request. Keep model and ticket credentials on the server. See [identity and operation grants](enterprise-identity.md), [tenant gateway](tenant-gateway.md) and [production checks](production.md).
