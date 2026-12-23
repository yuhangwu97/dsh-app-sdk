# 一次加载 DSH 扩展

## loadExtensions

在服务启动时集中声明 Skill、已审核插件和业务工具。把返回的 `skills`、`plugins` 和 `tools` 一次展开给 [createApp](composed-app.md#createapp)。已有项目可继续分别传这三个字段。两种写法混用时，后写的同名字段会覆盖前面的数组。

```ts
import { createApp, loadExtensions } from '@yuhangwu97/dsh-app-sdk/app'

const extensions = await loadExtensions({
  skills: [new URL('./skills/returns/SKILL.md', import.meta.url)],
  plugins: [{
    source: 'dsh-plugin-calculator', version: '0.2.1', from: import.meta.url, trust: true,
    tools: ['basic_arithmetic', 'scientific_calculation', 'unit_conversion', 'evaluate_expression'],
  }],
  tools: [lookupOrder],
})
const app = await createApp({ tenant, authenticate, model, ...extensions })
```

宿主提供 `tenant`、`authenticate`、`model` 和 `lookupOrder`。只需填写用到的扩展项。推荐把只读订单查询封装为 `mcpTool` 或 `tool`。复用现有业务接口时，把 [openapi](openapi-tools.md) 返回的工具数组直接放入 `tools`。需要审批的写操作仍须在应用配置 [approvals](tool-approval.md)。

| 配置 | 启动时检查 |
| --- | --- |
| `skills` | 最多 8 个本地文件，沿用 `loadSkill` 校验，名称唯一。Skill 中的说明不会授予工具权限 |
| `plugins` | 已安装的包或本地包目录，需要 `trust: true`、精确版本和完整工具清单。仅注入上下文的包传 `tools: []` 和 `contextIncludes` |
| `manifests` | 每项传 `{ file, trust: true, allow }`，以固定来源和完整工具列表匹配清单。未获批的包不加载 |
| `tools` | 接收业务工具和工具数组。所有来源共用工具名空间，禁止重名。MCP 连接、鉴权与关闭由宿主负责 |
| `mcp` | 经审核的 MCP 服务器，明确声明 `tools` 与 `allow` 租户/用户策略，加载为宿主工具（不含宿主函数）；自定义授权使用编程式 `mcpTool` |

加载器不会扫描市场或自动安装。它在运行前拒绝重复插件 ID 和工具名。原生插件会执行第三方代码，必须先审查包、依赖和配置。不要从用户请求读取路径、插件来源、信任标志或授权清单。插件实际注册的能力由运行时核验。需要工具级审批的动作应封装为宿主管理的业务工具，原生插件不会自动获得该保护。

## dsh.extensions.json

`loadExtensions` 也可以接受本地 `dsh.extensions.json` 路径或 `file:` URL（JSON，最大 1 MiB）。相对路径（包括 MCP 服务器的 `cwd`）按配置文件所在目录解析，未知键或非 `1` 版本会被拒绝，`tools` 无法用 JSON 表达。用 `dsh-app add skill`、`dsh-app add mcp` 和 `dsh-app add plugin` 维护该文件：`add plugin` 写入 `plugins.json` 再由 `manifests` 引用，`add plugin <selector> --trust --config dsh.extensions.json` 还会把固定版本的插件条目登记到该配置；`add mcp` 在写入前拒绝跨服务器的本地工具名冲突和无效的现有配置，`cwd` 相对配置文件目录解析，MCP 连接与工具调用支持 `AbortSignal`，且仅在真正使用 MCP 扩展时才惰性加载 MCP SDK。写入 `dsh.extensions.json` 的 CLI 命令（`add skill`、`add mcp`、`add plugin --trust --config`）通过独占锁文件 `<config>.lock` 串行化（`open` 使用 `wx`、权限 `0600`；20ms 退避；约 2 秒等待超时返回固定 `INVALID_INPUT` 并提示重试；超过 30 秒或非普通文件的残留锁会被清理）。耗时工作（新 Skill 加载、MCP 探测或插件安装）在锁外完成；锁内重新读取最新配置、校验重复与其他条目并原子保存，因此并发添加不再丢失其他条目，插件注册会合并安装期间发生的配置变更（重复 ID/来源/工具仍返回 `INVALID_INPUT`）。全局 `--json`/`--markdown` 参数只在字面量 `--` 之前剥离：`dsh-app add mcp <cmd> ... -- --json` 会把 `--json` 传给 MCP 服务器参数，而 `--` 之前的尾部全局参数仍然有效。配置更新辅助与锁常量从 `src/tooling/extensions-file.ts` 导出（供 CLI 使用；`/tooling` 重新导出 `PLUGIN_FILE_MAX_BYTES` 等插件校验辅助）。`createAgent({ extensions: './dsh.extensions.json' })`、组合/预设 `createApp({ extensions: ... })` 或 `loadExtensions(...)` 会加载扩展；`createAgent` 的扩展加载或合并失败不会被缓存，下次 `ready()`/`run()`/`stream()`/`generate()` 会重试（成功状态在 agent 生命周期内缓存，并发首次调用共享同一次尝试）；`createApp` 非预设组合配置接受相同的 `extensions` 值（预设本就支持；单操作 `mode` 配置会以未知字段拒绝 `extensions`）：扩展在组合前加载并按 `createAgent` 的方式合并，工具可在 `run`/`generate`/`stream` 中调用并可列入 `requiredTools`，扩展 Skill 会加入提示词指令（因此 `publicText` 必须关闭）；重复的工具/插件/Skill 名与缺少插件能力返回 `INVALID_INPUT`，可审批的扩展工具仍需要 `approvals`，扩展加载失败会在构建任何运行时之前拒绝 `createApp`。参见 [DSH 插件](dsh.md)、[MCP](mcp.md) 和[从 0.12 迁移到 1.0](migration-0.12-to-1.0.md)。

## 离线示例

在仓库根目录安装开发依赖并构建后，检查 [插件清单](../examples/plugins.json)、计算器包及其依赖。确认信任后执行下列命令。

```sh
node examples/app-extensions.mjs --trust
```

[完整示例](../examples/app-extensions.mjs) 使用 `manifests` 只允许计算器，保留退货 Skill，借助本地 MCP 替身查订单，并由脚本模型调用计算器。输出包含剩余 4 天、政策第 7 版和 `lookup_order` 回执。生产环境应给写入工具配置独立审批与回执查询。
