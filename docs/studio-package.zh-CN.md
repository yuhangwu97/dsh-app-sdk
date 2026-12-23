# Studio 包：`@yuhangwu97/dsh-app-studio`

[English](studio-package.md)

自 `0.12.0` 起，Studio 控制台与企业验收代码位于独立的 npm 包 [`@yuhangwu97/dsh-app-studio`](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-studio-0.12.0.tgz)。核心 SDK（`@yuhangwu97/dsh-app-sdk`）仍是精简的运行时库；Studio 提供管理控制台、租户与发布服务、模型网关与账本辅助、队列/定时任务/Webhook，以及企业与生产验收器。

插件作者与 CI 校验位于独立包 [`@yuhangwu97/dsh-app-plugin-kit`](plugin-kit.zh-CN.md)（`dsh-plugin` CLI），不属于 Studio。

核心 SDK 与 Studio 共用版本 `0.12.0`。核心已发布到 npm；Studio 在首次 npm 发布完成前暂从同版本 GitHub Release 归档提供。在 `0.11.0` 中 Studio 代码仍内置在 `@yuhangwu97/dsh-app-sdk`。请安装精确匹配的版本，或从源码构建两个包（见下文）。

## 各包包含什么

| 包 | 包含 | 用途 |
| --- | --- | --- |
| `@yuhangwu97/dsh-app-sdk`（核心） | `dist`、`examples/templates`、`examples/plugins.json`、`examples/community-plugins.json`、`examples/dsh-plugins.json`、`examples/course.mjs`、`skills/dsh-app-sdk/SKILL.md`、`README.md`、`LICENSE` 与 `llms.txt` | Agent、工具、组合应用、知识、审批、网关 API、插件目录/安装/调用、试点、本地调试器、迁移与测试 CLI |
| `@yuhangwu97/dsh-app-studio`（Studio） | `dist`、`console`、`enterprise-web`（含 `NOTICE.txt` 与 `THIRD_PARTY_NOTICES.md`）、`README.md`、`LICENSE` | 管理控制台（`createEnterpriseConsole`、`createConsoleHandler`、`createMultiTenantConsoleHandler`、`createPublishedAppHandler`、`startConsoleDemo`）、连接器设计与发布、模型网关与账本、队列/定时任务/Webhook、开户/SSO、企业与生产验收器 |

核心 npm 包不再包含 `docs/`、`apps/`、大多数 `examples/` 或 `skills/`。文档与示例保留在 [GitHub 仓库](https://github.com/yuhangwu97/dsh-app-sdk)与[文档站点](https://yuhangwu97.github.io/dsh-app-sdk/)（英文站点见[文档站点](https://yuhangwu97.github.io/dsh-app-sdk/en/)）；已发布 README 与 `llms.txt` 中的链接指向 GitHub，确保从 npm 也能打开。

## 安装

核心 SDK 与 Studio 包的安装/构建需要 Node.js 22+；Studio 演示与 `scripted`/DeepSeek 模型使用的 DSH 运行时需要 Node.js `^24.22.3 || >=26.13.1`（推荐）。请在与核心 SDK 相同的项目中安装 Studio，并使用相同的精确版本：

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.12.0 https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-studio-0.12.0.tgz
```

Studio 将 `@yuhangwu97/dsh-app-sdk` 声明为精确的 `0.12.0` 依赖。若改为从源码构建并链接两个包：

```sh
npm ci --ignore-scripts
npm run build
```

`npm run build` 会运行 `build:core`、`build:studio` 与 `build:web`；根 devDependency `@yuhangwu97/dsh-app-studio: file:./studio` 会把本地包链接进 `node_modules`，因此 `import '@yuhangwu97/dsh-app-studio'` 与 CLI 的动态 Studio 加载都会解析到 `studio/`。发布归档与 rollout 说明见[安装与分发](distribution.md#中文说明)。

## 需要 Studio 的 CLI 命令

`dsh-app` 二进制仍在核心包中，但以下命令会动态加载 `@yuhangwu97/dsh-app-studio`，需要在同一项目中安装 Studio（或在开发期间从工作区解析）：

| 命令 | 用途 | 未安装 Studio 时 |
| --- | --- | --- |
| `dsh-app console --demo` / `--studio` | 回环管理控制台与 Studio 工作空间 | `NOT_CONFIGURED`：`console requires @yuhangwu97/dsh-app-studio. Install the Studio package: npm install @yuhangwu97/dsh-app-studio` |
| `dsh-app verify --enterprise` | 离线企业验收报告 | 同样的 `NOT_CONFIGURED` 安装提示（`verify --enterprise requires @yuhangwu97/dsh-app-studio. ...`） |
| `dsh-app verify --production` | 生产检查报告（本地 + 目标） | 同样的安装提示（`verify --production requires ...`） |
| `dsh-app diagnose knowledge` / `diagnose knowledge-access` | 知识提供方 / 访问诊断 | 同样的安装提示 |
| `dsh-app init enterprise <dir>` | 使用 Studio `enterprise-web` 资产创建企业工作台脚手架 | 同样的安装提示；还需要完整安装（含 `enterprise-web` 资产）且版本为 `0.12.0` 或更新 |

### 企业工作台与第三方声明

`enterprise-web/` 工作台不再在构建时深层导入 DSH 客户端 UI 源码。它改为内置一小部分本地适配的 MIT 片段（`AppFrame.tsx`、`DocumentTitle.tsx`、`columns.ts`、`AppFrame.module.css`、`HeroShell.module.css`、`control-row-layout.ts`、`message-clock.ts`；`frame-types.ts` 是手写的本地投影），来源为 DeepSeek Harness 0.2.2-rc.5 的客户端 UI 包（从该 DSH 版本内置；SDK 固定的可选 DSH 包为 `0.3.0-rc.4`）。每个适配文件都带有标明上游来源和许可证的头注释；完整归属与 MIT 文本见 `studio/enterprise-web/THIRD_PARTY_NOTICES.md`，React/React DOM/Scheduler 仍由 `NOTICE.txt` 覆盖。工作台 UI 链接 `/NOTICE.txt`，Studio tarball 包含 `enterprise-web` 目录（含两个声明文件）。工作台构建仅依赖 esbuild、React 与 React DOM。

以下命令仍在核心 CLI 中，无需 Studio 包：

```sh
dsh-app doctor
dsh-app dev [./debug.mjs]
dsh-app test [pattern] [--json]
dsh-app migrate [dir] [--write] [--await]
dsh-app add plugin|skill|mcp ...
dsh-app plugins search|install|inspect|tools|call|batch|restore ...
dsh-app pilot [industry] [--json]
dsh-app init chat|office|hr|finance|inventory|procurement|sales|service|replenishment|general|knowledge|support|approval|returns|web|pilot-<industry> <dir>
```

缺少 Studio 时，请安装与核心 SDK 精确匹配的版本（`0.12.0` 使用 `npm install --save-exact https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-studio-0.12.0.tgz`），然后重新运行命令。如果 Studio 能解析但缺少所需函数或资产，CLI 会返回 `NOT_CONFIGURED`，并提示 `requires @yuhangwu97/dsh-app-studio@0.12.0 or newer` 或 `requires a complete @yuhangwu97/dsh-app-studio installation`。由 `dsh-app init enterprise` 生成的项目通过本地归档（`file:./dsh-app-studio-0.12.0.tgz`）固定 Studio，并包含 `npm run studio`；请保留该归档与生成的项目。以下指南已为拆分更新：[控制台指南](console.md)、[Studio 画布指南](studio.zh-CN.md)、[Docker 部署](studio-deploy.zh-CN.md)、[企业验收](verification.md#中文指南)与[生产检查](production.md)。

## 导入方式：拆分前后

控制台与企业 API 以前从 `@yuhangwu97/dsh-app-sdk/tooling` 导入。现在从 Studio 包根入口导入；核心 `/tooling` 保留插件目录/搜索/安装/调用、试点、本地调试器、`add`/`migrate`/`test` 辅助与其他核心工具。

```js
// 0.11.0 (and before the 0.12.0 split)
import { createEnterpriseConsole, createConsoleHandler, verifyEnterprise } from '@yuhangwu97/dsh-app-sdk/tooling'

// 0.12.0
import { createEnterpriseConsole, createConsoleHandler, verifyEnterprise } from '@yuhangwu97/dsh-app-studio'
```

核心导入保持不变：

```js
import { createAgent, createApp, tool, z } from '@yuhangwu97/dsh-app-sdk' // 18 root runtime exports
import { searchPlugins, callPluginTool, installCommunityPlugin } from '@yuhangwu97/dsh-app-sdk/tooling'
import { postgresKnowledge } from '@yuhangwu97/dsh-app-sdk/postgres'
```

权威导出列表是 `studio/src/index.ts`（Studio 包根入口）。0.12.0 拆分的完整逐符号映射见[迁移指南](migration-0.12-to-1.0.md#studio-package-migration)。`dsh-app migrate` 会把 0.12 根导入改写为 1.0 布局，**并**把 Studio 符号的核心 `/tooling` 导入指向 `@yuhangwu97/dsh-app-studio`；混合导入会被拆分，核心 `/tooling` 符号留在 `@yuhangwu97/dsh-app-sdk/tooling`，Studio 符号移到 `@yuhangwu97/dsh-app-studio`。核心根入口与核心子路径导入其余不变。运行后请审查生成的导入。

### 包子路径与内部桥接

- 核心 `@yuhangwu97/dsh-app-sdk` 保留文档中的子路径（`/app`、`/client`、`/runtime`、`/gateway`、`/tooling`、`/postgres`、`/capabilities` 等），还导出 `./package.json` 与一份**显式的 44 个 `./internal/<path>.js` 白名单**（`exports` 共 61 个条目：根入口 + 15 个子路径 + `./package.json` + 44 个 internal 条目），供 Studio 编译后的导入使用。Studio 的只读 **Capabilities** 管理页与通知测试端点使用公开的 `/capabilities` 子路径（见[能力层](capabilities.zh-CN.md)）。没有 `./internal/*` 通配符：只有列出的路径能解析。**内部桥接不是公开 API，可能随时变化。** 应用代码不得导入 `@yuhangwu97/dsh-app-sdk/internal/...`；Studio 新增内部导入时，必须把对应路径加入根 `package.json` 白名单。
- Studio 只导出包根（`.` → `dist/index.js`）与 `./package.json`。应用需要的一切都从 `@yuhangwu97/dsh-app-studio` 导出。
- Studio 依赖 `@yuhangwu97/dsh-app-sdk@0.12.0`；核心 SDK 运行时不依赖 Studio（只有 CLI 会为上述命令动态加载 Studio，根开发工作区会链接 `studio/`）。

## 相关指南

- [Studio 画布与控制台 API](studio.zh-CN.md) · [控制台指南](console.md) · [Docker 部署](studio-deploy.zh-CN.md) · [发布与灰度](publishing.zh-CN.md)
- [企业验收](verification.md#中文指南) · [生产检查](production.md) · [模型网关](model-gateway.zh-CN.md) · [队列](queue.zh-CN.md) · [定时任务](schedules.zh-CN.md) · [Webhook](webhooks.zh-CN.md)
- [迁移 0.12 → 1.0](migration-0.12-to-1.0.md) · [安装与分发](distribution.md#中文说明) · [架构](architecture.md#中文架构概览)
