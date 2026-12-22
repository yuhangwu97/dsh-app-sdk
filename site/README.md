# DSH App SDK · GitHub Pages

[中文站点](https://yuhangwu97.github.io/dsh-app-sdk/) · [English](https://yuhangwu97.github.io/dsh-app-sdk/en/) · [开发预览](https://yuhangwu97.github.io/dsh-app-sdk/preview/)

## 本地构建

在仓库根目录使用 Node.js 22+ host（DSH 运行时 24.9+）。站点有独立的锁文件。只构建文档时可以省略根依赖和打包。需要完整预览下载和检查站内链接时，准备 Python 3.11+ 和 shasum，并从干净的已提交版本运行以下步骤。

```sh
npm ci --ignore-scripts
npm ci --prefix site --ignore-scripts
npm run build --prefix site
sh site/package-sdk.sh
npm run check --prefix site
```

本地预览需要保留项目路径 `/dsh-app-sdk/`。下面的命令只服务于临时构建目录，结束时按 Ctrl+C。

```sh
(
  set -eu
  preview_root="$(mktemp -d)"
  trap 'rm -rf -- "$preview_root"' EXIT
  export SITE_OUT="$preview_root/dsh-app-sdk"
  npm run build --prefix site
  sh site/package-sdk.sh
  npm run check --prefix site
  python3 -m http.server 8080 --bind 127.0.0.1 --directory "$preview_root"
)
```

打开 [本地站点](http://127.0.0.1:8080/dsh-app-sdk/)。设置 `DSH_RELEASE_DIR` 为已下载的发布文件所在目录的绝对路径，可从本地读取预览资源。构建仍会核对 SHA-256。仓库根目录的锁文件与固定预览版本的摘要不符时，构建优先读取 `DSH_RELEASE_DIR/package-lock.json`，仅在本地文件缺失时下载，若本地文件校验失败则立即报错。

## 内容和版本

- 首页企业工作台使用根包版本，安装包、SHA256SUMS 和 SOURCE_COMMIT 由 `package-sdk.sh` 生成到站点的 `downloads/`。这是 main 滚动快照，和下面的固定预览版分别维护。
- `npm.json` 记录核心 SDK 的 `version`、已核验的发行提交 `sourceCommit` 与 npm 上架状态 `published`。独立客户端归档验证通过后填入 `clientVersion`，首页、文档和演练场默认使用 GitHub Release 安装链接。在 npm 核对版本和摘要后，将 `clientPublished` 设为 `true` 以切换到包名安装。Python 使用核心 SDK 标签下的源码，Go 子模块标签在 `layout.mjs` 中独立固定。离线预览资产与浏览器生成的项目仍使用 `preview.json`。
- `content.mjs` 管理导航顺序、中文和英文标题。首页的 `plugin-finder.mjs` 使用发布回执生成示例，访客搜索时再读取与项目生成器共用的 `plugin-pins.json`。参考页复用 `docs/`、客户端 README 和 OpenAPI 文档。部分技术参考保留原文的双语编排。
- 应用 SDK 的专题在 `content.mjs` 的 `applicationPages` 中登记，中文使用 `docs/<id>.md`，英文使用 `docs/<id>.en.md`。两种语言都用独立的二级标题标注方法名，例如 `## app.generate`，供方法索引和站内搜索生成直达链接。文档首页的任务入口由 `docs.mjs` 管理。`composed.openapi.json` 与它引用的 `openapi.json` 发布在同一目录。
- `articles/` 每个主题使用 `name.md` 和 `name.en.md`。标题由模板生成。文章里的文件链接相对源文档书写，构建器会转换成站内链接或 GitHub 源码链接。
- `preview.json` 指定已经发布的 GitHub 预览版本和四个文件的哈希。发布新版本后，对照该版本的 SHA256SUMS、仓库文档和实测结果再更新。不要使用可变的 latest 地址。`preview/plugins/offline.html`、`preview/knowledge/offline.html` 和调用记录原样保留发布文件。
- `/preview/plugins/` 使用 SDK 渲染器和已核验的目录数据，`/preview/knowledge/` 使用已核验的验收台快照。`standalone.mjs` 在两页头部加入官网导航，将 `standalone.css` 合入各自的样式块，并用最终样式的 SHA-256 替换原 CSP 样式哈希。在线页沿用原有的脚本许可和数据。
- `connect.mjs` 从同一份目录生成可选来源和必要的内置配置。`connect-ui.js` 在浏览器生成三种语言（Node.js、Go、Python）的项目和 ZIP，示例回执匹配到具体版本或提交。安装与执行由开发者在本机确认。
- 示例项目使用 `npm ci --ignore-scripts`。升级预览时，在 `preview.json` 记录发布标签下 `package-lock.json` 的 SHA-256，以及经 SHA256SUMS 核验的 SDK tgz 的 SHA-512 SRI。构建优先使用校验一致的本地锁文件，主分支依赖变动后回读该标签。生成的锁文件只固定 SDK 运行依赖，社区插件在显式信任后单独安装。
- `starters/` 包含 Go、Python 客户端和本地验证脚本。每种语言都通过本机 Node.js 进程与 DSH 通信，插件代码不会发送到网站执行。仅当来源、工具、输入和预期输出均符合时，才记录调用验证通过。兼容性页面只在浏览器内读取报告。
- `batch.mjs` 将批量检测入口交给下载项目锁定的 SDK 公开接口 `checkPluginBatch` 执行。`batch-receipt.json` 来自固定清单真实调用，更新时需同时检查输入、输出、版本及脱敏。`kits-check.mjs` 核对报告、失败状态、部署包内容和散列。发布流程不执行第三方插件。
- `deployment.mjs` 只打包列出的源码、文档和构建文件，不含本机配置或凭据。下载包是主分支的部署试点，独立于版本化的 SDK 发行物。
- `flow-ui.js` 和 `assets/flow-core.js` 负责画布与 SDK 导出，`assets/flow-export.js` 生成 Node.js、Go、Python 的本地入口。CI 设置 `DSH_FLOW_REQUIRE_CLIENTS=1` 强制验证全部语言。`templates.mjs` 从仓库的应用模板构造可编辑项目。两者都使用 `project.js` 打包并附加同版本的 SDK 锁文件。
- `demo.ts` 在浏览器直接使用仓库当前的 `src/orchestration/dag.ts`、`src/contracts/errors.ts` 和 `src/knowledge/adapters/memory.ts`。浏览器适配仅替换可取消的延迟函数。订单与身份是合成数据，未接入在线模型、插件执行器或生产系统。实际 DSH 工作流可在仓库根目录安装 SDK 依赖后运行 `npm run demo:support`。
- `check.mjs` 检查本地链接、锚点、搜索记录、四个工作流用例、可生成项目的全部来源和实测调用样例。站点不收集模型密钥，不依赖外部搜索服务。

[Pages 工作流](../.github/workflows/pages.yml) 在相关 PR 上构建并核对页面。合入 main 或从 main 手动运行后，仅部署 `site/dist`。GitHub Releases 的校验和包分发由其他工作流管理。
