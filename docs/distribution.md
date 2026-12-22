# Install the SDK · 安装与发布

[npm `@yuhangwu97/dsh-app-sdk@0.8.0`](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.8.0) · [Client TGZ `@yuhangwu97/dsh-app-client@0.8.0`](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.8.0/yuhangwu97-dsh-app-client-0.8.0.tgz) · [GitHub Release v0.8.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.8.0) · [中文说明](#中文说明)

## Install from npm

For a browser frontend with an existing gateway, install the [standalone client](light-client.en.md) with `npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.8.0/yuhangwu97-dsh-app-client-0.8.0.tgz`.

For the server, use Node.js 22+ in an existing npm project (the DSH-backed runtime for `scripted`/DeepSeek/OpenAI models and DSH plugins requires Node.js 24.9+, recommended; on Node.js 22 npm skips optional DSH packages with `EBADENGINE`). The pinned install includes the [local debugger](dev-tools.en.md), [chat components](chat-ui.en.md) and [background scheduler](app-worker.en.md). Run the debugger to inspect a synthetic order without a model key. From `0.12.0`, the core npm package no longer ships the Studio console or enterprise workbench assets; install [`@yuhangwu97/dsh-app-studio`](studio-package.md) alongside the core SDK for `dsh-app console`, `verify --enterprise|--production`, `diagnose knowledge*` and `init enterprise`.

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.8.0
npx --no-install dsh-app dev
```

For the [office agent](business.en.md), run `npx --no-install dsh-app init office travel-agent`. The project includes the matching SDK and a local demo.

To scaffold the enterprise workbench, install the Studio package at the same version (`0.12.0` is a release candidate, not yet on npm; see [Studio package](studio-package.md)) and run:

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-studio@0.12.0
npx --no-install dsh-app init enterprise my-service
```

`dsh-app init enterprise` requires `@yuhangwu97/dsh-app-studio` from `0.12.0`; earlier releases included the workbench assets in the core package.

Continue with the [enterprise workbench guide](../examples/templates/enterprise.md).

## Offline archives and main snapshot

For a fixed release, download the Node.js archive and checksum manifest from the same GitHub tag. Both the SDK and [client TGZ](light-client.en.md) are listed in that manifest. The [Pages downloads](https://yuhangwu97.github.io/dsh-app-sdk/#install) are rolling builds of `main` with their own `SHA256SUMS` and `SOURCE_COMMIT`. Even if the filenames match, keep the two sets separate.

```sh
set -eu
base=https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.8.0
archive=yuhangwu97-dsh-app-sdk-0.8.0.tgz
for file in "$archive" SHA256SUMS; do
  curl -fsSL "$base/$file" -o "$file"
done
grep -F "  $archive" SHA256SUMS | shasum -a 256 -c -
```

After approving the revision and digest, install the local archive in the same shell:

```sh
npm install --ignore-scripts "./$archive"
npx --no-install dsh-app init enterprise my-service
```

If you need an exact source build, [build from a reviewed checkout](#enterprise-template-from-source).

You can also build a slim Host package from `main`. See the [Host runtime guide](host-runtime.md) for build and install steps and the [local artifact archive guide](artifact-archive.md) for the Go and Python workflow.

## GitHub preview · 0.1.0-dev.11

Historical preview release `v0.1.0-dev.11` remains available on [GitHub Releases](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11) for pinned browser templates and offline archives. For new Node.js projects, install `@yuhangwu97/dsh-app-sdk@0.8.0` from npm above.

To verify the `v0.1.0-dev.11` archive before installing offline, download the [TGZ](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz) and [SHA256SUMS](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/SHA256SUMS) into the same directory:

```sh
grep '  yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz$' SHA256SUMS | shasum -a 256 -c -
npm install --ignore-scripts ./yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz
```

Keep each generated application’s runtime archive with the project.

## Enterprise template from source

To build an installable package from an approved Git checkout (such as tag `v0.8.0`), run the following from the repository root into a new sibling directory named `dsh-enterprise`. Keep the archive with your lockfile and record the source commit from `git rev-parse HEAD`.

```sh
npm ci --ignore-scripts
npm run build
output="../dsh-enterprise"
mkdir "$output" || exit 1
archive="$(npm pack --ignore-scripts --silent --pack-destination "$output")"
cd "$output"
npm init -y
npm install --ignore-scripts "./$archive"
npx --no-install dsh-app init enterprise my-service
```

Continue in `my-service` with the [workbench guide](../examples/templates/enterprise.md). For a shared deployment, store the reviewed archive in your approved distribution channel.

## Other clients

The current Go module tag remains `clients/go/v0.4.0`. Install Python from the root of the `v0.8.0` source tree in your virtual environment. This release does not publish to PyPI. See [client compatibility](client-compatibility.md) for the HTTP v1 contract.

```sh
go get github.com/yuhangwu97/dsh-app-sdk/clients/go@v0.4.0
python3 -m pip install ./clients/python
```

The [v0.1.0-dev.11 preview release](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11) also includes the [offline knowledge kit](../apps/knowledge-check/README.md), a plugin directory snapshot, the catalog compatibility report and the community test record from 2026-12-13.

## Verify the consumer before tagging

Run `npm ci --ignore-scripts`, `npm test` and `npm run test:pack` from a clean checkout. The package check installs the tarball and runs its bundled examples. It also compiles a TypeScript consumer. For previews, it installs each generated app in a separate directory outside the consumer, checks the local dependency, compares all compiled files and declarations with the checkout and runs the app offline. Installing dependencies may contact npm. Set `SDK_PACK_DIR` to an existing output directory to keep the exact tested tarball.

## Registry promotion for maintainers

1. Keep both npm manifests, the SDK lockfile, Python source and OpenAPI versions in sync. Map `0.1.0-dev.N` to Python `0.1.0.devN`. Use `v<version>` for the stable npm release. Combined releases also require a matching `clients/go/v<version>` tag. Never move published tags.
2. For npm alone, follow [Prepare an npm-only release](#prepare-an-npm-only-release). For a combined release, run tests and package from a clean checkout. Use both reviewed npm tarballs and `python3 -m build clients/python`. Generate SHA256SUMS over the release assets. Build the Node.js SDK in this checkout before checking all npm payload files, including bundled examples and OpenAPI, in the directory with `python3 scripts/check-release.py <directory>` (Python 3.11+). Upload the reviewed files to the tagged GitHub preview.
3. Once the GitHub Release has the archives and `SHA256SUMS`, use [Publish SDK packages](../.github/workflows/publish.yml) on that tag for a manual recheck. Choose `check-npm` for both npm archives or the default `check` for a combined release with Python archives and the matching Go tag. Both modes rebuild and compare the npm package contents and run an npm publish dry run.
4. For a first upload, verify the npm identity with `npm whoami --registry=https://registry.npmjs.org/` and confirm permission to publish to the `@yuhangwu97` scope. Publish only the reviewed tarball using the commands below. Configure [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) in the package settings for later releases. Use GitHub owner `yuhangwu97`, repository `dsh-app-sdk`, workflow `publish.yml`, environment `npm` and direct publish permission. The npm CLI must be at least 11.5.1 on a GitHub-hosted runner.
5. For PyPI, bind the same repository and workflow to the `pypi` environment for project `dsh-app-sdk`. [Pending publishers](https://docs.pypi.org/trusted-publishers/creating-a-project-through-oidc/) can create the first release. Verify ownership before selecting a registry. Restrict GitHub environments to reviewed release tags and authorized maintainers.
6. The workflow handles the full SDK and browser client as separate npm publications. Confirm the registry status of each package before taking further action. For a combined SDK and Python release, use `pypi` or `both` only for destinations that still need an upload. It uses short-lived OIDC identities and the checked archives. Verify the exact npm and PyPI versions from a clean consumer before announcing registry availability. Use a new version for corrections.

### Prepare an npm-only release

Use a clean release checkout with Node.js 24.9+ (the repository test suite uses Node 24-only syntax; core/host-only use supports Node.js 22+) and Python 3.11+. The npm-only path checks both npm packages, lockfile, Python source version, OpenAPI, CLI, entry points and bundled files. Go tags and Python distribution archives are only required for combined releases.

```sh
set -eu
npm ci --ignore-scripts
npm run build
packages="$(mktemp -d)"
version="$(node -p 'require("./package.json").version')"
tag="$(node -p 'require("./package.json").publishConfig.tag')"
sdk="yuhangwu97-dsh-app-sdk-$version.tgz"
client="yuhangwu97-dsh-app-client-$version.tgz"
npm pack --ignore-scripts --pack-destination "$packages"
npm run pack:client -- --pack-destination "$packages"
(cd "$packages" && shasum -a 256 "$sdk" "$client" > SHA256SUMS)
python3 scripts/check-release.py --npm-only "$packages"
for archive in "$sdk" "$client"; do
  npm publish "$packages/$archive" --access public --tag "$tag" --ignore-scripts --dry-run --registry=https://registry.npmjs.org/
done
```

After the local checks, pushing the annotated `v<version>` tag configured in `publish.yml` at the tip of `main` triggers the GitHub Release with both archives and a shared `SHA256SUMS`. The tag must also match the root package version. The workflow verifies the archives and attempts trusted npm publication for each package. A manual `check-npm` run downloads assets from the existing GitHub Release. Check the workflow and the registry before any manual upload. If the first client upload needs an authenticated maintainer, verify the npm identity and scope permissions and use the client TGZ from that GitHub Release. Set `packages` to the directory containing the verified release files before running the following commands.

```sh
npm whoami --registry=https://registry.npmjs.org/
npm publish "$packages/$client" --access public --tag "$tag" --ignore-scripts --registry=https://registry.npmjs.org/
```

After each upload or a lost response, use [npm view](https://docs.npmjs.com/cli/v11/commands/npm-view/) to check the version on the selected tag and compare the registry integrity with the original archive. Resolve mismatches before any retry. Stable releases use `latest`, development snapshots use `next`.

```sh
for name in dsh-app-sdk dsh-app-client; do
  archive="yuhangwu97-$name-$version.tgz"
  npm view "@yuhangwu97/$name@$tag" version --registry=https://registry.npmjs.org/
  npm view "@yuhangwu97/$name@$version" dist.integrity --registry=https://registry.npmjs.org/
  echo "sha512-$(openssl dgst -sha512 -binary "$packages/$archive" | openssl base64 -A)"
done
```

## 中文说明

安装 SDK 后，可用 `npx --no-install dsh-app init office travel-agent` 生成[办公智能体](business.md)。项目附带同版本 SDK 和可直接运行的本地示例。

只接入现有网关时，在前端项目执行 `npm install --save-exact --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.8.0/yuhangwu97-dsh-app-client-0.8.0.tgz`，或按[独立客户端指南](light-client.md#离线安装)离线安装。

在已有 Node.js 22+ 项目中安装 [npm 包 v0.8.0](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.8.0)（`scripted`/DeepSeek/OpenAI 模型与 DSH 插件使用 DSH 运行时，需要 Node.js 24.9+，推荐；Node.js 22 下 npm 以 `EBADENGINE` 跳过可选 DSH 依赖），用[本地调试器](dev-tools.md)体验订单助手，无需模型密钥。接下来可[嵌入聊天界面](chat-ui.md)或[启用后台自动调度](app-worker.md)。

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.8.0
npx --no-install dsh-app dev
```

创建企业工作台（0.12.0 起需先安装 [`@yuhangwu97/dsh-app-studio`](studio-package.md)）：

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-studio@0.12.0
npx --no-install dsh-app init enterprise my-service
```

进入 `my-service` 后按[工作台说明](../examples/templates/enterprise.md)启动。需要固定版本时，从 [GitHub Release v0.8.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.8.0) 下载所需 TGZ 和同一版本的 SHA256SUMS（包含完整 SDK 与独立客户端两个归档的摘要），按[归档说明](#offline-archives-and-main-snapshot)校验。官网安装区的下载来自 `main` 滚动构建，即使文件同名也要使用各自的校验清单和源码提交号。

也可从 `main` 源码构建精简 Host 包。构建和安装步骤见 [Host 运行时指南](host-runtime.md)，Go 和 Python 联调见[本机制品归档手册](artifact-archive.md)。

**多语言客户端与历史预览**

- **Go**：使用子模块标签 `clients/go/v0.4.0`，可执行 `go get github.com/yuhangwu97/dsh-app-sdk/clients/go@v0.4.0`。
- **Python**：在 `v0.8.0` 源码根目录执行 `python3 -m pip install ./clients/python`。本次不发布到 PyPI。
- **历史预览归档 `v0.1.0-dev.11`**：[GitHub 预览版 dev.11](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11) 仍保留用于在线模板及离线校验资产（含 [TGZ](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz)、[SHA256SUMS](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/SHA256SUMS)、[Python Wheel](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/dsh_app_sdk-0.1.0.dev11-py3-none-any.whl) 及 [知识库验收台](../apps/knowledge-check/README.md)离线页面）。校验命令见 [dev.11 章节](#github-preview--010-dev11)。

在干净源码目录依次执行 `npm ci --ignore-scripts`、`npm test` 和 `npm run test:pack`。最后一项安装实际打包的 SDK，运行包内示例，编译 TypeScript 使用方。预览版会另行比对模板运行包与编译产物。依赖安装可能访问 npm。将 `SDK_PACK_DIR` 指向已有输出目录，可保存通过验证的同一份压缩包。发布前的 `check-release.py` 会逐文件核对 npm 包，包含示例、插件清单与 OpenAPI。

[独立校验 npm 包](#prepare-an-npm-only-release)在推送标签前本地执行 `python3 scripts/check-release.py --npm-only <目录>`，目录中提供标准命名的 TGZ 和 `SHA256SUMS`。

本地校验后，推送 `publish.yml` 配置的附注标签 `v<version>`。标签须指向 `main` 最新提交并与根包版本一致。工作流会将两个归档和共享的 `SHA256SUMS` 上传到 GitHub Release，校验后分别尝试 npm 可信发布。需要手动复核时，等 Release 上的制品齐全后在同一标签运行 `check-npm`。手动运行默认的 `check` 还需要 Python 制品和配套的 Go 标签。

首次上架客户端若需本机 npm 身份，先核对工作流和仓库状态、账号权限与包归属，再使用同一份已校验的 Release 归档。上传响应丢失时，先核对所选 npm 标签指向的版本及 `dist.integrity`。分别记录 GitHub 归档和各包仓库的上架状态，只对未完成的目标重试。正式版使用 `latest`，开发预览版使用 `next`。单独发布 npm 无需 Go 标签。不得在工作流、提交或聊天中写入长期密钥。
