# Install the SDK · 安装与发布

[npm `@yuhangwu97/dsh-app-sdk@0.4.0`](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.4.0) · [GitHub Release v0.4.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.4.0) · [中文说明](#中文说明)

## Install from npm

Use Node.js 24.9+ in an existing npm project. The pinned install includes the [local debugger](dev-tools.en.md), [chat components](chat-ui.en.md) and [background scheduler](app-worker.en.md). Run the debugger to inspect a synthetic order without a model key.

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.4.0
npx --no-install dsh-app dev
```

To scaffold the enterprise workbench directly from the npm package:

```sh
npx --no-install dsh-app init enterprise my-service
```

Continue with the [enterprise workbench guide](../examples/templates/enterprise.md).

## Offline archives and main snapshot

For a fixed release, download the Node.js archive and checksum manifest from the same GitHub tag. The [Pages downloads](https://yuhangwu97.github.io/dsh-app-sdk/#install) are rolling builds of `main` with their own `SHA256SUMS` and `SOURCE_COMMIT`. Even if the filenames match, keep the two sets separate.

```sh
set -eu
base=https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.4.0
archive=yuhangwu97-dsh-app-sdk-0.4.0.tgz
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

## GitHub preview · 0.1.0-dev.11

Historical preview release `v0.1.0-dev.11` remains available on [GitHub Releases](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11) for pinned browser templates and offline archives. For new Node.js projects, install `@yuhangwu97/dsh-app-sdk@0.4.0` from npm above.

To verify the `v0.1.0-dev.11` archive before installing offline, download the [TGZ](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz) and [SHA256SUMS](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/SHA256SUMS) into the same directory:

```sh
grep '  yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz$' SHA256SUMS | shasum -a 256 -c -
npm install --ignore-scripts ./yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz
```

Keep each generated application’s runtime archive with the project.

## Enterprise template from source

To build an installable package from an approved Git checkout (such as tag `v0.4.0`), run the following from the repository root into a new sibling directory named `dsh-enterprise`. Keep the archive with your lockfile and record the source commit from `git rev-parse HEAD`.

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

Use the Go module tag for this release. Install Python from the root of the `v0.4.0` source tree in your virtual environment. This release does not publish to PyPI. See [client compatibility](client-compatibility.md) for the HTTP v1 contract.

```sh
go get github.com/yuhangwu97/dsh-app-sdk/clients/go@v0.4.0
python3 -m pip install ./clients/python
```

The [v0.1.0-dev.11 preview release](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11) also includes the [offline knowledge kit](../apps/knowledge-check/README.md), a plugin directory snapshot, the catalog compatibility report and the community test record from 2026-12-13.

## Verify the consumer before tagging

Run `npm ci --ignore-scripts`, `npm test` and `npm run test:pack` from a clean checkout. The package check installs the tarball and runs its bundled examples. It also compiles a TypeScript consumer. For previews, it installs each generated app in a separate directory outside the consumer, checks the local dependency, compares all compiled files and declarations with the checkout and runs the app offline. Installing dependencies may contact npm. Set `SDK_PACK_DIR` to an existing output directory to keep the exact tested tarball.

## Registry promotion for maintainers

1. Keep the npm manifest, lock, and OpenAPI versions in sync. Map `0.1.0-dev.N` to Python `0.1.0.devN`. Use `v<version>` for the stable npm release. Combined releases also require a matching `clients/go/v<version>` tag. Never move published tags.
2. For npm alone, follow [Prepare an npm-only release](#prepare-an-npm-only-release). For a combined release, run tests and package from a clean checkout. Use the tested npm tarball above and `python3 -m build clients/python`. Generate SHA256SUMS over the release assets. Build the Node.js SDK in this checkout before checking all npm payload files, including bundled examples and OpenAPI, in the directory with `python3 scripts/check-release.py <directory>` (Python 3.11+). Upload the reviewed files to the tagged GitHub preview.
3. Choose [Publish SDK packages](../.github/workflows/publish.yml) on the verified release tag. The default `check` verifies npm and Python archives. Use `check-npm` to verify just the npm archive on tags containing this workflow update. Both modes check the release tag, rebuild the SDK, compare the package contents and preview npm publication without publishing.
4. For a first upload, verify the npm identity with `npm whoami --registry=https://registry.npmjs.org/` and confirm permission to publish to the `@yuhangwu97` scope. Publish only the reviewed tarball using the commands below. Configure [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) in the package settings for later releases. Use GitHub owner `yuhangwu97`, repository `dsh-app-sdk`, workflow `publish.yml`, environment `npm` and direct publish permission. The npm CLI must be at least 11.5.1 on a GitHub-hosted runner.
5. For PyPI, bind the same repository and workflow to the `pypi` environment for project `dsh-app-sdk`. [Pending publishers](https://docs.pypi.org/trusted-publishers/creating-a-project-through-oidc/) can create the first release. Verify ownership before selecting a registry. Restrict GitHub environments to reviewed release tags and authorized maintainers.
6. Run the workflow on the same tag with `npm`, `pypi` or `both` only for destinations that still need an upload. It uses short-lived OIDC identities and the checked archives. Verify the exact npm and PyPI versions from a clean consumer before announcing registry availability. Use a new version for corrections.

### Prepare an npm-only release

From a clean release checkout, build with Node.js 24.9+ and check the archive with Python 3.11+. Use an empty output directory. The npm-only path still checks package and lock versions, Python project version, OpenAPI, the CLI, exported entry points and all bundled files. Supply the TGZ and SHA256SUMS. Python distribution archives are optional for this path.

```sh
set -eu
npm ci --ignore-scripts
npm run build
packages="$(mktemp -d)"
version="$(node -p 'require("./package.json").version')"
tag="$(node -p 'require("./package.json").publishConfig.tag')"
archive="yuhangwu97-dsh-app-sdk-$version.tgz"
npm pack --ignore-scripts --pack-destination "$packages"
(cd "$packages" && shasum -a 256 "$archive" > SHA256SUMS)
python3 scripts/check-release.py --npm-only "$packages"
npm publish "$packages/$archive" --access public --tag "$tag" --ignore-scripts --dry-run --registry=https://registry.npmjs.org/
```

Keep the same tarball after review. For a manual first upload, run the following command only with the authorized publisher identity. Subsequent trusted uploads can use the `npm` workflow destination with the same two files in the tagged GitHub release.

```sh
npm publish "$packages/$archive" --access public --tag "$tag" --ignore-scripts --registry=https://registry.npmjs.org/
```

After an upload or a lost response, use [npm view](https://docs.npmjs.com/cli/v11/commands/npm-view/) to check the version on the selected tag and compare the registry integrity with the original archive. Resolve mismatches before any retry. Stable releases use `latest`, development snapshots use `next`.

```sh
npm view "@yuhangwu97/dsh-app-sdk@$tag" version --registry=https://registry.npmjs.org/
npm view "@yuhangwu97/dsh-app-sdk@$version" dist.integrity --registry=https://registry.npmjs.org/
echo "sha512-$(openssl dgst -sha512 -binary "$packages/$archive" | openssl base64 -A)"
```

## 中文说明

在已有 Node.js 24.9+ 项目中安装 [npm 包 v0.4.0](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk/v/0.4.0)，用[本地调试器](dev-tools.md)体验订单助手，无需模型密钥。接下来可[嵌入聊天界面](chat-ui.md)或[启用后台自动调度](app-worker.md)。

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.4.0
npx --no-install dsh-app dev
```

创建企业工作台：

```sh
npx --no-install dsh-app init enterprise my-service
```

进入 `my-service` 后按[工作台说明](../examples/templates/enterprise.md)启动。需要固定版本时，从 [GitHub Release v0.4.0](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.4.0) 下载 TGZ 和同一版本的 SHA256SUMS，按[归档说明](#offline-archives-and-main-snapshot)校验。官网安装区的下载来自 `main` 滚动构建，即使文件同名也要使用各自的校验清单和源码提交号。

**多语言客户端与历史预览**

- **Go**：使用子模块标签 `clients/go/v0.4.0`，可执行 `go get github.com/yuhangwu97/dsh-app-sdk/clients/go@v0.4.0`。
- **Python**：在 `v0.4.0` 源码根目录执行 `python3 -m pip install ./clients/python`。本次不发布到 PyPI。
- **历史预览归档 `v0.1.0-dev.11`**：[GitHub 预览版 dev.11](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11) 仍保留用于在线模板及离线校验资产（含 [TGZ](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz)、[SHA256SUMS](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/SHA256SUMS)、[Python Wheel](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/dsh_app_sdk-0.1.0.dev11-py3-none-any.whl) 及 [知识库验收台](../apps/knowledge-check/README.md)离线页面）。校验命令见 [dev.11 章节](#github-preview--010-dev11)。

在干净源码目录依次执行 `npm ci --ignore-scripts`、`npm test` 和 `npm run test:pack`。最后一项安装实际打包的 SDK，运行包内示例，编译 TypeScript 使用方。预览版会另行比对模板运行包与编译产物。依赖安装可能访问 npm。将 `SDK_PACK_DIR` 指向已有输出目录，可保存通过验证的同一份压缩包。发布前的 `check-release.py` 会逐文件核对 npm 包，包含示例、插件清单与 OpenAPI。

[独立校验 npm 包](#prepare-an-npm-only-release)使用 `python3 scripts/check-release.py --npm-only <目录>`，目录中提供标准命名的 TGZ 和 SHA256SUMS。新标签可先选工作流 `check-npm` 只核对 npm 制品。正式上传前仍需确认发布权限，上传响应丢失时先核对目标标签指向的版本和 `dist.integrity`，不要直接重发。

GitHub 预览包与 npm 和 PyPI 的上架状态分别记录。Go 子模块有独立标签。发布流程默认选择 check，只核对标签、元数据、文件校验值、安装与打包结果。首次上传前核对账号和包归属，按上方说明配置可信发布。正式版使用 `latest`，开发预览版使用 `next`。单独发布 npm 无需 Go 标签。多仓库分发可能部分成功，只对未完成的目标重试。不得在工作流、提交或聊天中写入长期密钥。
