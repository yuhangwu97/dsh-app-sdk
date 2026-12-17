# Install the SDK · 安装与发布

[GitHub dev.11 files](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11) · [中文说明](#中文说明)

## Enterprise SDK from the main snapshot

The Pages build provides a snapshot of `main` with the enterprise template. It uses Node.js 24.9+ and npm. The URL can serve a newer build of the same version after another deployment. For a repeatable install, keep the archive, SHA256SUMS, SOURCE_COMMIT and lockfile together. This download is independent of npm registry publication and the GitHub release below.

To install the 0.1.0 candidate directly in an npm project after the Pages deployment, use the following commands.

```sh
npm install --ignore-scripts https://yuhangwu97.github.io/dsh-app-sdk/downloads/yuhangwu97-dsh-app-sdk-0.1.0.tgz
npx --no-install dsh-app init enterprise my-service
```

For a reviewed install, use a fresh directory and compare SOURCE_COMMIT with your approved Git revision. The checksum detects mismatched downloads. Keep an independently approved hash when verifying provenance.

```sh
set -eu
base=https://yuhangwu97.github.io/dsh-app-sdk/downloads
archive=yuhangwu97-dsh-app-sdk-0.1.0.tgz
for file in "$archive" SHA256SUMS SOURCE_COMMIT; do
  curl -fsSL "$base/$file" -o "$file"
done
shasum -a 256 "$archive" | cmp - SHA256SUMS
cat SOURCE_COMMIT
```

After approving the revision and digest, install the local archive in the same shell.

```sh
npm install --ignore-scripts "./$archive"
npx --no-install dsh-app init enterprise my-service
```

Continue with the [enterprise workbench guide](../examples/templates/enterprise.md). If the deployed snapshot changes, [build from a reviewed checkout](#enterprise-template-from-source) to reproduce the required version.

## GitHub preview · 0.1.0-dev.11

**npm publication is pending.** Install the versioned archive directly from GitHub with Node.js 24.9+. No npm account is needed. Use the printed loopback address for the [enterprise console](console.md). Stop the demo with Ctrl+C.

```sh
npm install --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz
npx --no-install dsh-app doctor
npx --no-install dsh-app console --demo
```

To verify the archive before installing, download the [TGZ](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz) and [SHA256SUMS](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/SHA256SUMS) into the same directory. On macOS or Linux with shasum, run the following commands.

```sh
grep '  yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz$' SHA256SUMS | shasum -a 256 -c -
npm install --ignore-scripts ./yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz
```

Each generated application includes a runtime archive. Keep that file with the project. For a source build, check out the release tag and run `npm ci --ignore-scripts` followed by `npm pack`.

## Enterprise template from source

The dev.11 archive predates the enterprise template. Use an approved checkout of `main` for the 0.1.0 candidate. From its root, build an installable package for a new sibling directory named `dsh-enterprise`. Keep the archive with your lockfile and record the source commit from `git rev-parse HEAD`.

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

Install the Python wheel in a virtual environment and use the Go command in a module.

```sh
python3 -m pip install https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/dsh_app_sdk-0.1.0.dev11-py3-none-any.whl
go get github.com/yuhangwu97/dsh-app-sdk/clients/go@v0.1.0-dev.11
```

Unpack the [Java 17 archive](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/dsh-app-java-0.1.0-dev.11.zip) into a fresh directory. Pass the unpacked Maven repository path to Maven with `-Dmaven.repo.local=/absolute/path` when building the [example](../clients/java/README.md). Third-party dependencies still come from your configured repositories.

The [release](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11) also includes the [offline knowledge kit](../apps/knowledge-check/README.md), a plugin directory snapshot, the catalog compatibility report and the community test record from 2026-12-13.

## Verify the consumer before tagging

Run `npm ci --ignore-scripts`, `npm test` and `npm run test:pack` from a clean checkout. The package check installs the tarball and runs its bundled examples. It also compiles a TypeScript consumer. For previews, it installs each generated app in a separate directory outside the consumer, checks the local dependency, compares all compiled files and declarations with the checkout and runs the app offline. Installing dependencies may contact npm. Set `SDK_PACK_DIR` to an existing output directory to keep the exact tested tarball.

## Registry promotion for maintainers

1. Keep the npm manifest, lock, OpenAPI and Maven versions in sync. Map `0.1.0-dev.N` to Python `0.1.0.devN`. Use `v0.1.0` for the stable npm release. Combined releases also require a matching `clients/go/v<version>` tag. Never move published tags.
2. For npm alone, follow [Prepare an npm-only release](#prepare-an-npm-only-release). For a combined release, run tests and package from a clean checkout. Use the tested npm tarball above, `python3 -m build clients/python`, and `mvn -f clients/java/pom.xml install`. Generate SHA256SUMS over the release assets. Build the Node.js SDK in this checkout before checking all npm payload files, including bundled examples and OpenAPI, in the directory with `python3 scripts/check-release.py <directory>` (Python 3.11+). Upload the reviewed files to the tagged GitHub preview.
3. Choose [Publish SDK packages](../.github/workflows/publish.yml) on the verified release tag. The default `check` verifies npm and Python archives. Use `check-npm` to verify just the npm archive on tags containing this workflow update. Both modes check the release tag, rebuild the SDK, compare the package contents and preview npm publication without publishing.
4. For a first upload, verify the npm identity with `npm whoami --registry=https://registry.npmjs.org/` and confirm permission to publish to the `@yuhangwu97` scope. Publish only the reviewed tarball using the commands below. Configure [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) in the package settings for later releases. Use GitHub owner `yuhangwu97`, repository `dsh-app-sdk`, workflow `publish.yml`, environment `npm` and direct publish permission. The npm CLI must be at least 11.5.1 on a GitHub-hosted runner.
5. For PyPI, bind the same repository and workflow to the `pypi` environment for project `dsh-app-sdk`. [Pending publishers](https://docs.pypi.org/trusted-publishers/creating-a-project-through-oidc/) can create the first release. Verify ownership before selecting a registry. Restrict GitHub environments to reviewed release tags and authorized maintainers.
6. Run the workflow on the same tag with `npm`, `pypi` or `both` only for destinations that still need an upload. It uses short-lived OIDC identities and the checked archives. Verify the exact npm and PyPI versions from a clean consumer before announcing registry availability. Use a new version for corrections.

### Prepare an npm-only release

From a clean release checkout, build with Node.js 24.9+ and check the archive with Python 3.11+. Use an empty output directory. The npm-only path still checks package and lock versions, Python and Maven project versions, OpenAPI, the CLI, exported entry points and all bundled files. Supply the TGZ and SHA256SUMS. Python distribution archives are optional for this path.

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

**企业工作台**使用带 `enterprise` 模板的 0.1.0 候选包。官网发布后，可用 Node.js 24.9+ 在项目里安装 [main 快照](#enterprise-sdk-from-the-main-snapshot)。快照随官网更新，同一版本号下的内容可能变化。企业内部使用前请核对 SHA256SUMS、SOURCE_COMMIT 和独立审定的摘要，保存归档及锁文件。

```sh
npm install --ignore-scripts https://yuhangwu97.github.io/dsh-app-sdk/downloads/yuhangwu97-dsh-app-sdk-0.1.0.tgz
npx --no-install dsh-app init enterprise my-service
```

进入 `my-service` 后按[工作台说明](../examples/templates/enterprise.md)启动。快照版本变化时，可按[从源码生成企业项目](#enterprise-template-from-source)的说明从指定提交重新打包。

**[GitHub 预览版 dev.11](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11) 已发布，npm 仍待发布。** 在 Node.js 24.9+ 的业务项目中，执行以下命令安装并启动本地演示。无需 npm 登录。

```sh
npm install --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz
npx --no-install dsh-app console --demo
```

如需先验包，请将 [TGZ](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz) 和 [SHA256SUMS](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/SHA256SUMS) 放入同一目录，执行 [dev.11 章节](#github-preview--010-dev11)中的校验命令。Python 和 Go 的安装命令见上文。Java 17 用户可下载 [Maven 仓库压缩包](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/dsh-app-java-0.1.0-dev.11.zip)。

dev.11 未包含企业工作台。操作授权、答案校验、部分同步回执和工作流对账均需 dev.11 或更新版本。预览版 CLI 创建的应用会附带本次构建的运行包，复制或提交应用时请保留它。

**GitHub dev.11 文件**单独提供 [知识库验收台](../apps/knowledge-check/README.md)的离线页面、命令行工具和合成样例。Python 使用虚拟环境，Go 在已有模块中执行。Java 可按[源码说明](../clients/java/README.md)安装，或将发布页的 Java 压缩包解压到新的目录，把目录绝对路径传给 Maven 的 `-Dmaven.repo.local` 参数。第三方依赖仍从 Maven 仓库解析。

在干净源码目录依次执行 `npm ci --ignore-scripts`、`npm test` 和 `npm run test:pack`。最后一项安装实际打包的 SDK，运行包内示例，编译 TypeScript 使用方。预览版会另行比对模板运行包与编译产物。依赖安装可能访问 npm。将 `SDK_PACK_DIR` 指向已有输出目录，可保存通过验证的同一份压缩包。发布前的 `check-release.py` 会逐文件核对 npm 包，包含示例、插件清单与 OpenAPI。

[独立校验 npm 包](#prepare-an-npm-only-release)使用 `python3 scripts/check-release.py --npm-only <目录>`，目录中提供标准命名的 TGZ 和 SHA256SUMS。新标签可先选工作流 `check-npm` 只核对 npm 制品。正式上传前仍需确认发布权限，上传响应丢失时先核对目标标签指向的版本和 `dist.integrity`，不要直接重发。

GitHub 预览包与 npm、PyPI 和 Maven Central 的上架状态分别记录。Go 子模块有独立标签。发布流程默认选择 check，只核对标签、元数据、文件校验值、安装与打包结果。首次上传前核对账号和包归属，按上方说明配置可信发布。正式版 0.1.0 使用 `latest`，开发预览版使用 `next`。单独发布 npm 无需 Go 标签。多仓库分发可能部分成功，只对未完成的目标重试。不得在工作流、提交或聊天中写入长期密钥。
