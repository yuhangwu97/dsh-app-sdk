# 锁定部署扩展

宿主可用 `loadLockedExtensions` 在启动时核验已审核的本地 Skill、插件包和 MCP 工具名单。核验通过后沿用 [`loadExtensions`](app-extensions.md) 解析扩展。清单、插件配置和 MCP 适配器由部署方维护。来源、摘要或名单对不上时，启动调用直接报错。

## 接入

```ts
import { createApp, type LockedExtensionOptions } from '@yuhangwu97/dsh-app-sdk/app'

const locked = {
  manifest: {
    trust: true,
    skills: [{
      file: new URL('./skills/returns/SKILL.md', import.meta.url),
      sha256: reviewedSkillSha256,
    }],
    plugins: [{
      directory: new URL('./node_modules/dsh-plugin-calculator/', import.meta.url),
      package: 'dsh-plugin-calculator',
      version: '0.2.1',
      sha256: reviewedPackageSha256,
      tools: ['basic_arithmetic', 'scientific_calculation', 'unit_conversion', 'evaluate_expression'],
    }],
    mcpTools: ['lookup_order'],
  },
  mcpTools: [lookupOrder],
} satisfies LockedExtensionOptions

const app = await createApp({
  preset: 'office', tenant, authenticate, model,
  extensions: { locked },
})
```

`lookupOrder` 是宿主通过 [`mcpTool`](mcp.md) 构造的适配器，公开名为 `lookup_order`。宿主也可单独调用 `await loadLockedExtensions(locked)` 或 `await loadExtensions({ locked })`，将返回的 `skills`、`plugins` 和 `tools` 交给现有应用配置。`extensions` 内的锁定配置须独立使用。应用顶层另外配置的 Skill、插件和工具仍由各自入口管理。

| 清单字段 | 核验规则 |
| --- | --- |
| `skills` | 每项指定 `SKILL.md` 和原始字节的 SHA-256，最多 8 项。原有加载器继续校验本地路径、文件大小、frontmatter 和名称。技能内容由宿主选定，工具授权由宿主另行管理。 |
| `plugins` | 每项指定已安装的本地包目录、精确包名和版本、目录摘要及完整工具名单。按需声明 `id`、`config` 或 `contextIncludes`。仅增加上下文的插件填写空工具名单和可观察的 `contextIncludes`。原有 DSH 兼容性、平台及入口校验继续生效。 |
| `mcpTools` | 清单列出宿主注入工具的全部公开名。顺序可不同，重复、多出或缺少任一名称都会失败。MCP 与插件工具共用工具名空间。 |

## 发布材料

1. 从审核过的构建制品生成摘要，在独立的可信发布配置中固定清单。两类摘要均为 64 个小写十六进制字符。`SKILL.md` 可用 `shasum -a 256 ./skills/returns/SKILL.md` 取第一列。
2. 插件摘要以包根内所有普通文件的 `[相对路径, 文件 SHA-256]` 为输入。路径分隔符为 `/`，按相对路径的 JavaScript 字符串顺序排序，再以无缩进的 `JSON.stringify` 序列化，并对 UTF-8 字节做 SHA-256。该范围包含 `package.json`、bundle 补丁、入口及同包的代码文件。空目录和权限位不参与摘要，包内符号链接和特殊文件会导致失败。包根允许解析为实际安装目录。
3. 服务启动前把包、Skill、依赖和清单放在只读发布制品中，并在运行期间保持同一版本。每次升级重新审核制品和工具清单，再于发布流程更新摘要。相对路径以启动工作目录为基准，也可使用绝对路径或本地 `file:` URL。

在制品审核阶段运行以下命令。它仅从本地安装目录读取文件，返回包名、版本和摘要。审核后将这三项连同目录和允许的工具名写入部署清单。不要在启动时用当前文件自动重建受信摘要。

```sh
dsh-app plugins digest ./node_modules/dsh-plugin-calculator --json
```

## DSH 复用与运行边界

- `@deepseek-ai/dsh-plugin-market-index` 提供 format-1 市场索引校验和 npm 版本或 Git 提交固定。`@deepseek-ai/dsh-plugin-manager` 管理 DSH profile 中的安装和更新。锁定入口消费已经审核、落盘的制品，通过 SDK 已有的包解析和 `@deepseek-ai/dsh-app-boot` 兼容性判断生成加载配置。常规 `manifests` 仍使用 `loadApprovedPlugins` 的来源及工具审批。
- DSH 有文件系统 Skill provider 和原生 MCP client。其 MCP client 可发现和同步服务端工具。锁定入口复用 SDK 的显式 `loadSkill` 和 `mcpTool` 路径，通过宿主注入固定公开名的适配器。连接、目标服务、远端工具名、授权、参数和结果校验及关闭由宿主管理。工具名匹配只核验公开名单，适配器实现及连接配置由宿主信任。
- 摘要校验发生在扩展解析前。实际插件启动和注册名单由现有 `agent.ready()` 及运行时核验处理。插件在 DSH worker 中具备其运行身份的权限，安全隔离由部署环境提供。目录外依赖、Node 解析环境和文件权限应随同一制品固定，校验后替换文件会破坏这项部署前提。
