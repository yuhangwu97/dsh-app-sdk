# DSH App SDK · GitHub Pages

[中文站点](https://yuhangwu97.github.io/dsh-app-sdk/) · [English](https://yuhangwu97.github.io/dsh-app-sdk/en/) · [开发预览](https://yuhangwu97.github.io/dsh-app-sdk/preview/)

## 本地构建

在仓库根目录使用 Node.js 24.9+。站点有独立的锁文件，不需要安装整个 DSH 运行时。

```sh
npm ci --prefix site --ignore-scripts
npm run build --prefix site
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
  npm run check --prefix site
  python3 -m http.server 8080 --bind 127.0.0.1 --directory "$preview_root"
)
```

打开 [本地站点](http://127.0.0.1:8080/dsh-app-sdk/)。设置 `DSH_RELEASE_DIR` 为已下载的发布文件所在目录的绝对路径，可从本地读取预览资源。构建仍会核对 SHA-256。

## 内容和版本

- `content.mjs` 管理导航顺序、中文和英文标题。参考页复用 `docs/`、客户端 README 和 OpenAPI 文档。部分技术参考保留原文的双语编排。
- `articles/` 每个主题使用 `name.md` 和 `name.en.md`。标题由模板生成。文章里的文件链接相对源文档书写，构建器会转换成站内链接或 GitHub 源码链接。
- `preview.json` 指定已经发布的 GitHub 预览版本和三个文件的哈希。发布新版本后，对照该版本的 SHA256SUMS、仓库文档和实测结果再更新。不要使用可变的 latest 地址。预览资源与发布包逐字节一致。
- `demo.ts` 在浏览器直接使用仓库当前的 `src/dag.ts` 和 `src/core.ts`。浏览器适配仅替换可取消的延迟函数。订单与身份是合成数据，未接入在线模型、插件执行器或生产系统。实际 DSH 工作流可在仓库根目录安装 SDK 依赖后运行 `npm run demo:support`。
- `check.mjs` 检查本地链接、锚点、搜索记录和四个工作流用例。站点不收集模型密钥，不依赖外部搜索服务。

[Pages 工作流](../.github/workflows/pages.yml) 在相关 PR 上构建并核对页面。合入 main 或从 main 手动运行后，仅部署 `site/dist`。GitHub Releases 的校验和包分发由其他工作流管理。
