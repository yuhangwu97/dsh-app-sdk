# 核心安装体积预算

2026-12-24 实测，环境 Node.js 24.24.0 / npm 11.21.3（macOS arm64）。这里给出可复现的预算与决策，不代表所有功能都能压进个位数体积。

## 决策

| 模式 | 预算 | 实测（2026-12-24） | 说明 |
| --- | --- | --- | --- |
| 仅核心（host/无 DSH） | **≤ 30 MiB** | **29.4 MiB / 30 个包** | 含已安装的 SDK 包本身（约 4.0 MiB）。 |
| DSH 模式（核心 + `@yuhangwu97/dsh-app-runtime-dsh`） | **≤ 750 MiB** | **748.5 MiB / 670 个包** | 可选运行时包；含 390 个 `@deepseek-ai` 目录。 |

原 **< 15 MiB** 目标不作为默认核心安装目标：只有把 MCP 客户端、`tar`、`ajv`/`ajv-formats`、`yaml` 移出默认依赖才能达到（实测 **13.05 MiB / 6 个包**），但这会失去默认 MCP 工具、模板/归档、Schema 校验和 YAML 扩展开箱支持；装回 MCP 适配包后约 21.6 MiB。若仍要求默认 < 15 MiB，下一步是新增 `@yuhangwu97/dsh-app-mcp` 适配包并让 `tar`/`ajv`/`yaml` 可选，留待后续版本。

核心安装不再安装任何 DeepSeek Harness 依赖；DSH 模式使用显式安装的 [`@yuhangwu97/dsh-app-runtime-dsh`](../dsh-runtime/README.md)（`0.13.0`，8 个 `@deepseek-ai/*@0.3.0-rc.4` 固定依赖）。

## 实测证据

测量方式：把打包后的核心（或核心 + 运行时）tgz 安装到空目录，`npm install --ignore-scripts --no-audit --no-fund`，再 `du -sk node_modules`（1 MiB = 1024×1024 字节）。

| 安装 | 体积 | 包数 | 备注 |
| --- | --- | --- | --- |
| 仅核心 | 29.4 MiB | 30 | 0 个 `@deepseek-ai` 目录；`--omit=dev --omit=optional` 相同。 |
| 核心 + runtime-dsh | 748.5 MiB | 670 | 390 个 `@deepseek-ai` 目录。 |
| 单装 `@modelcontextprotocol/client@2.2.0` | 17.0 MiB | 13 | 含与核心共享的 zod（8.1）与 jose（0.42）。 |
| MCP 客户端独占部分 | 8.5 MiB | 11 | 17.0 − zod 8.06 − jose 0.41。 |
| 核心去掉 MCP 客户端 + tar + ajv + ajv-formats + yaml | 13.05 MiB | 6 | 只剩 zod、jose、oauth4webapi、semver、resolve.exports、SDK。 |

直接依赖目录体积：`@modelcontextprotocol/client` 6.7 MiB（MCP 工具）、`zod` 8.1 MiB（公开 `z` API 与全部 Schema，不可移除）、`tar` 2.9 MiB + 闭包 3.7 MiB（模板/归档）、`ajv` 2.3 + `ajv-formats` 0.1 MiB + 闭包 2.8 MiB（JSON Schema 校验）、`yaml` 1.25 MiB（扩展/技能 YAML）、`jose` 0.42 MiB 与 `oauth4webapi` 0.33 MiB（OIDC SSO）、`semver` 0.29 MiB、`resolve.exports` 0.04 MiB。

仅核心 29.4 MiB 中包含 SDK 包自身约 4.0 MiB，依赖树约 25.4 MiB；不同文件系统和平台会有差异。测量方法为本地 `du -sk` / 递归字节数，记录测量日期、平台与 Node/npm 版本。

## 裁剪评估

| 裁剪 | 节省（实测） | 裁剪后 | 影响/风险 |
| --- | --- | --- | --- |
| MCP 客户端移到 `@yuhangwu97/dsh-app-mcp` 适配包 | 独占 8.5 MiB | 20.9 MiB | 默认 MCP 工具消失，除非安装适配包；MCP 功能 fail-closed `NOT_CONFIGURED`。 |
| `tar` 改为可选/系统 tar | 闭包 3.7 MiB | 17.2 MiB | 模板/归档 API 与 init/pack 需要回退；平台 tar 行为有风险。 |
| `ajv`/`ajv-formats` 改为可选 | 闭包 2.8 MiB | 14.4 MiB | Schema 校验降级；缺失时应 fail-closed。 |
| `yaml` 改为可选 | 1.25 MiB | 13.2 MiB | YAML 扩展/技能配置需要回退或 fail-closed。 |
| `jose`/`oauth4webapi` | 0.75 MiB | 12.4 MiB | OIDC/JWT 校验受损；为不到 1 MiB 不值得。 |
| 把 `zod` 外部化为 peer | 0（仍需安装） | 约 12–13 MiB | 破坏公开 API/类型；不推荐。 |

实测裁剪：默认依赖去掉 MCP 客户端、`tar`、`ajv`、`ajv-formats`、`yaml` 后为 **13.05 MiB / 6 个包**，低于 15 MiB，但这是以移除默认 MCP、模板、Schema 校验、YAML 功能为代价；装回 MCP 适配包后约 21.6 MiB。之前粗略估计的约 18–20 MiB 只计入了直接目录（未计 MCP 客户端的独占传递依赖），修正后结论不变：**在保留当前默认功能的前提下，< 15 MiB 不是核心默认安装目标**。

## 门禁与测量

`node scripts/core-size.mjs --json` 离线读取 `package.json`、`dsh-runtime/package.json` 与 `guardrails/package.json`，报告依赖、预算与基线；`--measure <node_modules>` 额外测量已有安装目录。`node --test test/core-size.test.mjs` 断言核心依赖/可选依赖不含 `@deepseek-ai/*`、8 个 DSH 固定依赖只在 devDependencies 与运行时包中、文档数值与预算一致。发布前对全新安装的仅核心 `node_modules` 运行 `--measure`，记录日期、平台、版本和包数；DSH 模式单独安装核心 + 运行时测量。

```sh
npm pack --ignore-scripts --pack-destination /tmp/core-size
mkdir -p /tmp/core-size-install && cd /tmp/core-size-install && npm init -y
npm install --ignore-scripts --no-audit --no-fund /tmp/core-size/yuhangwu97-dsh-app-sdk-0.12.0.tgz
du -sh node_modules
node /path/to/repo/scripts/core-size.mjs --measure node_modules --json
```

## 后续

1. 本版本维持仅核心 ≤ 30 MiB、DSH 模式 ≤ 750 MiB，发布前记录实测值。
2. 若必须默认 < 15 MiB：新增 `@yuhangwu97/dsh-app-mcp` 适配包（MCP 客户端及 `@modelcontextprotocol/core` 等独占依赖约 8.5 MiB），并让 `tar`、`ajv`/`ajv-formats`、`yaml` 可选且 fail-closed；实测默认约 13.05 MiB，装回 MCP 适配包约 21.6 MiB。
3. 不建议把 `zod` 外部化：它是公开 `z` API 与 Schema 引擎，peer 仍会被安装并破坏导入和类型。
4. 新增拆分包需要发布/CI 配套（归档、发布顺序、`check-release.py`/`publish.yml` 矩阵、模板依赖与文档）。
