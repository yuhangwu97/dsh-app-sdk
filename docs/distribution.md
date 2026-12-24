# Install the SDK · 安装与发布

[npm `@yuhangwu97/dsh-app-sdk@0.13.0`](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.13.0) · [`@yuhangwu97/dsh-app-studio@0.13.0`](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-studio-0.13.0.tgz) · [`@yuhangwu97/dsh-app-plugin-kit@0.13.0`](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-plugin-kit-0.13.0.tgz) · [`@yuhangwu97/dsh-app-client@0.13.0`](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-client-0.13.0.tgz) · [`@yuhangwu97/dsh-app-runtime-dsh@0.13.0`](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-runtime-dsh-0.13.0.tgz) · [`@yuhangwu97/dsh-app-guardrails@0.13.0`](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-guardrails-0.13.0.tgz) · [GitHub Release v0.13.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.13.0) · [中文说明](#中文说明)

## Install from npm

The core SDK `@yuhangwu97/dsh-app-sdk@0.13.0` is available on npm. Studio, plugin-kit, the browser client, DSH runtime and guardrails are temporarily distributed as versioned [GitHub Release archives](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.13.0) while their first npm publication is pending. npm trusted publishing cannot create a new package (the first publish returns 404): a maintainer publishes each of the five companion packages once with an npm token/2FA, after which the release workflow uses OIDC trusted publishing. Install the archive URLs with npm as shown below. GitHub authentication is unnecessary, and the archives retain their original package names and versions. The release provides [SHA256SUMS](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/SHA256SUMS).

For a browser frontend with an existing gateway, install the [standalone client](light-client.en.md) from GitHub Release:

```sh
npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-client-0.13.0.tgz
```

In `0.13.0` the core package no longer auto-installs DSH: DSH mode, DSH plugins and the capability worker require `npm install @yuhangwu97/dsh-app-runtime-dsh` (8 pinned `@deepseek-ai/*@0.3.0-rc.4` deps; missing → `NOT_CONFIGURED` `Install the DSH runtime package for DSH mode: npm install @yuhangwu97/dsh-app-runtime-dsh`); `0.12.0` still includes optional DSH deps. Core-only install is ≈29 MB/30 packages (<15 MB target not met); core+runtime ≈747 MB/670 packages. The independent `@yuhangwu97/dsh-app-guardrails` package (0.13.0; kernel + MCP proxy + structural adapters; no DSH/core dep; fake/structural tests only) is part of the same six-package release.

For the server, use Node.js 22+ in an existing npm project (the DSH-backed runtime for `scripted`/DeepSeek/OpenAI models and DSH plugins requires Node.js `^24.22.3 || >=26.13.1`, recommended; on Node.js versions outside the DSH 0.3 engine range (Node 22, Node 24 below 24.22.3, Node 25) the DSH runtime package is not installable (`EBADENGINE`; core/host-only use still works on Node.js 22+)). The core install includes the [local debugger](dev-tools.en.md), [chat components](chat-ui.en.md), [background scheduler](app-worker.en.md) and `skills/dsh-app-sdk/SKILL.md`. Run the debugger to inspect a synthetic order without a model key. The core npm package no longer ships `docs/`, `apps/` or the Studio console/workbench assets; install [`@yuhangwu97/dsh-app-studio`](studio-package.md) alongside the core SDK for `dsh-app console`, `verify --enterprise|--production`, `diagnose knowledge*` and `init enterprise`.

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.13.0
npx --no-install dsh-app dev
```

For the [office agent](business.en.md), run `npx --no-install dsh-app init office travel-agent`. The project includes the matching SDK and a local demo.

Install the DSH runtime when you use DSH mode, DSH plugins or the capability worker (core-only use does not need it), and the standalone guardrails package for the kernel/MCP proxy/adapters:

```sh
npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-runtime-dsh-0.13.0.tgz
npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-guardrails-0.13.0.tgz
```

To scaffold the enterprise workbench, install the Studio package at the same version and run `init enterprise`:

```sh
npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-studio-0.13.0.tgz
npx --no-install dsh-app init enterprise my-service
```

`dsh-app init enterprise` requires `@yuhangwu97/dsh-app-studio` (`0.13.0` or newer); earlier releases included the workbench assets in the core package. Plugin authors and CI can install plugin-kit as a dev dependency (it resolves the exact core SDK from npm). See [Plugin kit](plugin-kit.md).

```sh
npm install --save-dev --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-plugin-kit-0.13.0.tgz
npx --no-install dsh-plugin --help
```

Continue with the [enterprise workbench guide](../examples/templates/enterprise.md). Once npm lists the exact `0.13.0` versions of the five companion packages, replace their Release URL dependencies with the corresponding exact npm package versions by running `npm install` again and commit the updated lockfile.

## Offline archives and main snapshot

For a fixed release, download the Node.js archives and checksum manifest from the same GitHub tag (`v0.13.0` lists `yuhangwu97-dsh-app-sdk-0.13.0.tgz`, `yuhangwu97-dsh-app-runtime-dsh-0.13.0.tgz`, `yuhangwu97-dsh-app-guardrails-0.13.0.tgz`, `yuhangwu97-dsh-app-studio-0.13.0.tgz`, `yuhangwu97-dsh-app-plugin-kit-0.13.0.tgz` and `yuhangwu97-dsh-app-client-0.13.0.tgz` in one `SHA256SUMS`). The [Pages downloads](https://yuhangwu97.github.io/dsh-app-sdk/#install) are rolling builds of `main` with their own `SHA256SUMS` and `SOURCE_COMMIT`. Even if the filenames match, keep the two sets separate.

```sh
set -eu
version=0.13.0
base="https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v$version"
archive="yuhangwu97-dsh-app-sdk-$version.tgz"
runtime="yuhangwu97-dsh-app-runtime-dsh-$version.tgz"
guardrails="yuhangwu97-dsh-app-guardrails-$version.tgz"
studio="yuhangwu97-dsh-app-studio-$version.tgz"
for file in "$archive" "$runtime" "$guardrails" "$studio" SHA256SUMS; do
  curl -fsSL "$base/$file" -o "$file"
done
for file in "$archive" "$runtime" "$guardrails" "$studio"; do
  grep -F "  $file" SHA256SUMS | shasum -a 256 -c -
done
```

After approving the revision and digest, install the local archives in the same shell (add the Studio archive when you use the console or enterprise workbench):

```sh
npm install --ignore-scripts "./$archive" "./$studio"
npx --no-install dsh-app init enterprise my-service
```

If you need an exact source build, [build from a reviewed checkout](#enterprise-template-from-source).

You can also build a slim Host package from `main`. See the [Host runtime guide](host-runtime.md) for build and install steps and the [local artifact archive guide](artifact-archive.md) for the Go and Python workflow.

## GitHub preview · 0.1.0-dev.11

Historical preview release `v0.1.0-dev.11` remains available on [GitHub Releases](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11) for pinned browser templates and offline archives. For new Node.js projects, install `@yuhangwu97/dsh-app-sdk@0.13.0` from npm and the matching Studio archive as shown above.

To verify the `v0.1.0-dev.11` archive before installing offline, download the [TGZ](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz) and [SHA256SUMS](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/SHA256SUMS) into the same directory:

```sh
grep '  yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz$' SHA256SUMS | shasum -a 256 -c -
npm install --ignore-scripts ./yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz
```

Keep each generated application’s runtime archive with the project.

## Enterprise template from source

To build installable packages from an approved Git checkout (such as tag `v0.13.0`), run the following from the repository root into a new sibling directory named `dsh-enterprise`. Keep the archives with your lockfile and record the source commit from `git rev-parse HEAD`.

```sh
npm ci --ignore-scripts
npm run build
output="../dsh-enterprise"
mkdir "$output" || exit 1
archive="$(npm pack --ignore-scripts --silent --pack-destination "$output")"
studio_archive="$(npm pack ./studio --ignore-scripts --silent --pack-destination "$output")"
cd "$output"
npm init -y
npm install --ignore-scripts "./$archive" "./$studio_archive"
npx --no-install dsh-app init enterprise my-service
```

`npm run build` also builds plugin-kit, guardrails and the employee workbench. Continue in `my-service` with the [workbench guide](../examples/templates/enterprise.md). For a shared deployment, store the reviewed archives in your approved distribution channel.

## Other clients

Go and Python versions are independent of the npm release.

- **Go**: the current module tag remains `clients/go/v0.4.0`; see the [Go SDK](../clients/go/README.md) for module installation and version notes.
- **Python**: install from the `v0.13.0` source tree in your virtual environment (`python3 -m pip install ./clients/python`), or use the release wheel when the release publishes one; see the [Python SDK](../clients/python/README.md). See [client compatibility](client-compatibility.md) for the HTTP v1 contract.

```sh
go get github.com/yuhangwu97/dsh-app-sdk/clients/go@v0.4.0
python3 -m pip install ./clients/python
```

The [v0.1.0-dev.11 preview release](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11) also includes the [offline knowledge kit](../apps/knowledge-check/README.md), a plugin directory snapshot, the catalog compatibility report and the community test record from 2026-12-13.

## Verify the consumer before tagging

Run `npm ci --ignore-scripts`, `npm test` and `npm run test:pack` from a clean checkout. The package check installs the tarball and runs its bundled examples. It also compiles a TypeScript consumer. For previews, it installs each generated app in a separate directory outside the consumer, checks the local dependency, compares all compiled files and declarations with the checkout and runs the app offline. Installing dependencies may contact npm. Set `SDK_PACK_DIR` to an existing output directory to keep the exact tested tarball.

## Registry promotion for maintainers

1. Keep the six npm manifests (`package.json`, `dsh-runtime/package.json`, `guardrails/package.json`, `studio/package.json`, `plugin-kit/package.json`, `clients/browser/package.json`), the SDK lockfile, the Python source version and the OpenAPI files in sync. Use `v<version>` for the stable release tag; combined releases also require a matching `clients/go/v<version>` tag. Never move published tags.
2. For npm alone, follow [Prepare an npm-only release](#prepare-an-npm-only-release). For a combined release, run tests and package from a clean checkout. Use the reviewed npm tarballs and `python3 -m build clients/python`. Generate `SHA256SUMS` over the release assets. Build the SDK in this checkout before checking all npm payload files with `python3 scripts/check-release.py <directory>` (Python 3.11+). The check validates all six npm archives: core, DSH runtime, guardrails, Studio, plugin-kit and the browser client. Wildcard export entries (if ever used) must map to concrete payload files with valid concrete `import`/`types` targets and a matching mapping; core currently uses only explicit exports. Upload the reviewed files to the tagged GitHub Release.
3. Once the GitHub Release has the archives and `SHA256SUMS`, use [Publish SDK packages](../.github/workflows/publish.yml) on that tag for a manual recheck. Choose `check-npm` for all npm archives or the default `check` for a combined release with Python archives and the matching Go tag. Both modes rebuild and compare the npm package contents and run npm publish dry runs.
4. The publish workflow is two-phase. Phase one publishes and verifies the core packages (`@yuhangwu97/dsh-app-sdk`, `@yuhangwu97/dsh-app-client`). Phase two publishes `@yuhangwu97/dsh-app-runtime-dsh`, `@yuhangwu97/dsh-app-guardrails`, `@yuhangwu97/dsh-app-studio` and `@yuhangwu97/dsh-app-plugin-kit` only after the exact core version is visible on the registry, so no dependent can resolve before its SDK dependency exists. Both phases use short-lived OIDC identities and the checked archives.
5. For a first upload, verify the npm identity with `npm whoami --registry=https://registry.npmjs.org/` and confirm permission to publish to the `@yuhangwu97` scope. Configure [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) in the settings of **each** of the six packages for a later release. Before the first tag workflow run, publish the five new companion packages (`@yuhangwu97/dsh-app-client`, `@yuhangwu97/dsh-app-runtime-dsh`, `@yuhangwu97/dsh-app-guardrails`, `@yuhangwu97/dsh-app-studio`, `@yuhangwu97/dsh-app-plugin-kit`) once with a maintainer npm token/2FA; OIDC trusted publishing cannot create a new package. Use GitHub owner `yuhangwu97`, repository `dsh-app-sdk`, workflow `publish.yml`, environment `npm` and direct publish permission. The npm CLI must be at least 11.5.1 on a GitHub-hosted runner.
6. For PyPI, bind the same repository and workflow to the `pypi` environment for project `dsh-app-sdk`. [Pending publishers](https://docs.pypi.org/trusted-publishers/creating-a-project-through-oidc/) can create the first release. Verify ownership before selecting a registry. Restrict GitHub environments to reviewed release tags and authorized maintainers.
7. Confirm the registry status of each package before taking further action. For a combined SDK and Python release, use `pypi` or `both` only for destinations that still need an upload. Verify the exact npm and PyPI versions from a clean consumer before announcing registry availability. Use a new version for corrections.

### Prepare an npm-only release

Use a clean release checkout with Node.js `^24.22.3 || >=26.13.1` (the repository test suite uses Node 24-only syntax; core/host-only use supports Node.js 22+) and Python 3.11+. The npm-only path checks all six npm packages, lockfile, Python source version, OpenAPI, CLI, entry points and bundled files. Go tags and Python distribution archives are only required for combined releases.

```sh
set -eu
npm ci --ignore-scripts
npm run build
packages="$(mktemp -d)"
version="$(node -p 'require("./package.json").version')"
tag="$(node -p 'require("./package.json").publishConfig.tag')"
sdk="yuhangwu97-dsh-app-sdk-$version.tgz"
runtime="yuhangwu97-dsh-app-runtime-dsh-$version.tgz"
guardrails="yuhangwu97-dsh-app-guardrails-$version.tgz"
studio="yuhangwu97-dsh-app-studio-$version.tgz"
kit="yuhangwu97-dsh-app-plugin-kit-$version.tgz"
client="yuhangwu97-dsh-app-client-$version.tgz"
npm pack --ignore-scripts --pack-destination "$packages"
npm pack ./dsh-runtime --ignore-scripts --pack-destination "$packages"
npm pack ./guardrails --ignore-scripts --pack-destination "$packages"
npm pack ./studio --ignore-scripts --pack-destination "$packages"
npm pack ./plugin-kit --ignore-scripts --pack-destination "$packages"
npm run pack:client -- --pack-destination "$packages"
(cd "$packages" && shasum -a 256 "$sdk" "$runtime" "$guardrails" "$studio" "$kit" "$client" > SHA256SUMS)
python3 scripts/check-release.py --npm-only "$packages"
for archive in "$sdk" "$runtime" "$guardrails" "$studio" "$kit" "$client"; do
  npm publish "$packages/$archive" --access public --tag "$tag" --ignore-scripts --dry-run --registry=https://registry.npmjs.org/
done
```

After the local checks, pushing the annotated `v<version>` tag configured in `publish.yml` at the tip of `main` triggers the GitHub Release with all six archives and a shared `SHA256SUMS`. The tag must also match the root package version. The workflow verifies the archives and publishes core (SDK and client) first, then DSH runtime, guardrails, Studio and plugin-kit once the core version is visible. A manual `check-npm` run downloads assets from the existing GitHub Release. Check the workflow and the registry before any manual upload. If a first upload needs an authenticated maintainer, verify the npm identity and scope permissions and use the TGZ from that GitHub Release. Set `packages` to the directory containing the verified release files before running the following commands.

```sh
npm whoami --registry=https://registry.npmjs.org/
npm publish "$packages/$runtime" --access public --tag "$tag" --ignore-scripts --registry=https://registry.npmjs.org/
npm publish "$packages/$guardrails" --access public --tag "$tag" --ignore-scripts --registry=https://registry.npmjs.org/
npm publish "$packages/$studio" --access public --tag "$tag" --ignore-scripts --registry=https://registry.npmjs.org/
npm publish "$packages/$kit" --access public --tag "$tag" --ignore-scripts --registry=https://registry.npmjs.org/
```

After each upload or a lost response, use [npm view](https://docs.npmjs.com/cli/v11/commands/npm-view/) to check the version on the selected tag and compare the registry integrity with the original archive. Resolve mismatches before any retry. Stable releases use `latest`, development snapshots use `next`.

```sh
for name in dsh-app-sdk dsh-app-runtime-dsh dsh-app-guardrails dsh-app-studio dsh-app-plugin-kit dsh-app-client; do
  archive="yuhangwu97-$name-$version.tgz"
  npm view "@yuhangwu97/$name@$tag" version --registry=https://registry.npmjs.org/
  npm view "@yuhangwu97/$name@$version" dist.integrity --registry=https://registry.npmjs.org/
  echo "sha512-$(openssl dgst -sha512 -binary "$packages/$archive" | openssl base64 -A)"
done
```

## 中文说明

`0.13.0` 的核心 SDK 已发布到 npm。Studio、plugin-kit、独立浏览器客户端、DSH 运行时（`@yuhangwu97/dsh-app-runtime-dsh`）与 guardrails（`@yuhangwu97/dsh-app-guardrails`）的 npm 首次发布暂待完成，现可直接使用 [GitHub Release v0.13.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.13.0) 的 TGZ 安装。无需登录 GitHub 或 npm，包名、版本和 import 路径一致。npm trusted publishing 无法首次创建新包（首次发布会返回 404）：五个新包的首次发布需维护者使用 npm token/2FA 完成，后续版本由发布工作流通过 OIDC trusted publishing 发布。

只接入现有网关时，在前端项目执行 `npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-client-0.13.0.tgz`，然后参考[独立客户端指南](light-client.md)。

在已有 Node.js 22+ 项目中安装 [npm 包 v0.13.0](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.13.0)（`0.13.0` 核心不再自动安装 DSH；`scripted`/DeepSeek/OpenAI 模型与 DSH 插件需另装 DSH 运行时包，运行需要 Node.js `^24.22.3 || >=26.13.1`，推荐；在 DSH 0.3 引擎范围之外的 Node 版本（Node 22、Node 24 低于 24.22.3、Node 25）下 DSH 运行时包无法安装（`EBADENGINE`，核心/宿主模式仍支持 Node.js 22+）），用[本地调试器](dev-tools.md)体验订单助手，无需模型密钥。核心包不再包含 `docs/`、`apps/`、Studio 控制台与工作台资源，但会包含 `skills/dsh-app-sdk/SKILL.md`。接下来可[嵌入聊天界面](chat-ui.md)或[启用后台自动调度](app-worker.md)。

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.13.0
npx --no-install dsh-app dev
```

DSH 模式/DSH 插件/能力 worker 需要另装 DSH 运行时包；独立护栏包用于 kernel/MCP 代理/结构适配器：

```sh
npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-runtime-dsh-0.13.0.tgz
npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-guardrails-0.13.0.tgz
```

创建企业工作台需要同时安装 [`@yuhangwu97/dsh-app-studio`](studio-package.md)（`0.13.0` 或更高版本）：

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.13.0 https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-studio-0.13.0.tgz
npx --no-install dsh-app init enterprise my-service
```

插件作者与 CI 可在项目中将 plugin-kit 安装为开发依赖。

```sh
npm install --save-dev --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.13.0/yuhangwu97-dsh-app-plugin-kit-0.13.0.tgz
npx --no-install dsh-plugin --help
```

进入 `my-service` 后按[工作台说明](../examples/templates/enterprise.md)启动。需要固定版本时，从 [GitHub Release v0.13.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.13.0) 下载所需的 TGZ 和同一版本的 `SHA256SUMS`（包含核心、DSH 运行时、guardrails、Studio、plugin-kit 与独立客户端六个归档的摘要），按[归档说明](#offline-archives-and-main-snapshot)校验。官网安装区的下载来自 `main` 滚动构建，即使文件同名也要使用各自的校验清单和源码提交号。Plugin-kit 用于插件作者与 CI（`dsh-plugin test|report|badge|matrix`），详见 [plugin-kit 指南](plugin-kit.md)。

五个独立包的 npm 首次发布完成后，可将项目中的 Release URL 依赖换成对应的 npm 精确版本 `0.13.0`，重新运行 `npm install` 并提交更新后的 lockfile。

也可从 `main` 源码构建精简 Host 包。构建和安装步骤见 [Host 运行时指南](host-runtime.md)，Go 和 Python 联调见[本机制品归档手册](artifact-archive.md)。

**多语言客户端与历史预览**

- **Go**：使用子模块标签 `clients/go/v0.4.0`，可执行 `go get github.com/yuhangwu97/dsh-app-sdk/clients/go@v0.4.0`；Go 与 Python 版本独立于 npm 发布。
- **Python**：在 `v0.13.0` 源码根目录执行 `python3 -m pip install ./clients/python`，或使用该版本发布时提供的 wheel。详见 [Python SDK](../clients/python/README.md)。
- **历史预览归档 `v0.1.0-dev.11`**：[GitHub 预览版 dev.11](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11) 仍保留用于在线模板及离线校验资产（含 [TGZ](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz)、[SHA256SUMS](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/SHA256SUMS)、[Python Wheel](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/dsh_app_sdk-0.1.0.dev11-py3-none-any.whl) 及 [知识库验收台](../apps/knowledge-check/README.md)离线页面）。校验命令见 [dev.11 章节](#github-preview--010-dev11)。

在干净源码目录依次执行 `npm ci --ignore-scripts`、`npm test` 和 `npm run test:pack`。最后一项安装实际打包的 SDK，运行包内示例，编译 TypeScript 使用方。依赖安装可能访问 npm。将 `SDK_PACK_DIR` 指向已有输出目录，可保存通过验证的同一份压缩包。发布前的 `check-release.py` 会逐文件核对六个 npm 包，包含示例、插件清单与 OpenAPI；若使用通配符 exports，会校验 import/types 的具体目标与映射（核心当前只有显式 exports）。

[独立校验 npm 包](#prepare-an-npm-only-release)在推送标签前本地执行 `python3 scripts/check-release.py --npm-only <目录>`，目录中提供六个标准命名的 TGZ 和 `SHA256SUMS`。

本地校验后，推送 `publish.yml` 配置的附注标签 `v<version>`。标签须指向 `main` 最新提交并与根包版本一致。工作流采用两阶段发布：先发布核心包（`@yuhangwu97/dsh-app-sdk` 与 `@yuhangwu97/dsh-app-client`），确认精确的核心版本在仓库可见后，再发布 `@yuhangwu97/dsh-app-runtime-dsh`、`@yuhangwu97/dsh-app-guardrails`、`@yuhangwu97/dsh-app-studio` 与 `@yuhangwu97/dsh-app-plugin-kit`。工作流会将六个归档和共享的 `SHA256SUMS` 上传到 GitHub Release，校验后按上述两阶段发布。需要手动复核时，等 Release 上的制品齐全后在同一标签运行 `check-npm`；手动运行默认的 `check` 还需要 Python 制品和配套的 Go 标签。

首次上架若要本机 npm 身份，先核对工作流和仓库状态、账号权限与包归属，再使用同一份已校验的 Release 归档。上传响应丢失时，先核对所选 npm 标签指向的版本及 `dist.integrity`。分别记录 GitHub 归档和各包仓库的上架状态，只对未完成的目标重试。正式版使用 `latest`，开发预览版使用 `next`。单独发布 npm 无需 Go 标签。不得在工作流、提交或聊天中写入长期密钥。
