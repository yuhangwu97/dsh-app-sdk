# Install the SDK preview · 安装与发布

[GitHub dev.11 files](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11) · [中文说明](#中文说明)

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

1. Keep the npm manifest, lock, OpenAPI and Maven versions in sync. Map `0.1.0-dev.N` to Python `0.1.0.devN`. Tag the tested commit as both `v0.1.0-dev.N` and `clients/go/v0.1.0-dev.N`. Never move published tags.
2. Run tests and package from a clean checkout. Use the tested npm tarball above, `python3 -m build clients/python`, and `mvn -f clients/java/pom.xml install`. Generate SHA256SUMS over the release assets. Build the Node.js SDK in this checkout before checking all npm payload files, including bundled examples and OpenAPI, in the directory with `python3 scripts/check-release.py <directory>` (Python 3.11+). Upload the reviewed files to the tagged GitHub preview.
3. Run [Publish SDK packages](../.github/workflows/publish.yml) from the release tag with destination `check`. Use `gh workflow run publish.yml --ref "$RELEASE_TAG" -f destination=check` with the verified tag. The verification job checks both tags, metadata, hashes and sources. It runs npm publication in dry-run mode and checks the Python artifacts with Twine. This is independent of registry authorization.
4. For the first npm upload, verify ownership of the scope with `npm whoami --registry=https://registry.npmjs.org/` in an authenticated maintainer shell. Publish the verified tarball with `npm publish ./yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz --access public --tag next --ignore-scripts`. Configure [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) for subsequent uploads. Use the GitHub owner `yuhangwu97`, repo `dsh-app-sdk`, workflow `publish.yml`, environment `npm` and direct publish permission.
5. For PyPI, bind the same repository and workflow to the `pypi` environment for project `dsh-app-sdk`. [Pending publishers](https://docs.pypi.org/trusted-publishers/creating-a-project-through-oidc/) can create the first release. Verify ownership before selecting a registry. Restrict GitHub environments to reviewed release tags and authorized maintainers.
6. Run the workflow on the same tag with `npm`, `pypi` or `both` only for destinations that still need an upload. It uses short-lived OIDC identities and the checked archives. Verify the exact npm and PyPI versions from a clean consumer before announcing registry availability. Use a new version for corrections.

## 中文说明

**[GitHub 预览版 dev.11](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.1.0-dev.11) 已发布，npm 仍待发布。** 在 Node.js 24.9+ 的业务项目中，执行以下命令安装并启动本地演示。无需 npm 登录。

```sh
npm install --ignore-scripts https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz
npx --no-install dsh-app console --demo
```

如需先验包，请将 [TGZ](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/yuhangwu97-dsh-app-sdk-0.1.0-dev.11.tgz) 和 [SHA256SUMS](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/SHA256SUMS) 放入同一目录，执行页首的校验命令。Python 和 Go 的安装命令见上文。Java 17 用户可下载 [Maven 仓库压缩包](https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.1.0-dev.11/dsh-app-java-0.1.0-dev.11.zip)。

操作授权、答案校验、部分同步回执和工作流对账均需 dev.11。预览版 CLI 创建的应用会附带本次构建的运行包，复制或提交应用时请保留它。

**GitHub dev.11 文件**单独提供 [知识库验收台](../apps/knowledge-check/README.md)的离线页面、命令行工具和合成样例。Python 使用虚拟环境，Go 在已有模块中执行。Java 可按[源码说明](../clients/java/README.md)安装，或将发布页的 Java 压缩包解压到新的目录，把目录绝对路径传给 Maven 的 `-Dmaven.repo.local` 参数。第三方依赖仍从 Maven 仓库解析。

在干净源码目录依次执行 `npm ci --ignore-scripts`、`npm test` 和 `npm run test:pack`。最后一项安装实际打包的 SDK，运行包内示例，编译 TypeScript 使用方。四个基础模板和财务试点模板各自在独立目录安装附带的运行包，逐文件比对编译产物和类型声明，再离线启动。依赖安装可能访问 npm。将 `SDK_PACK_DIR` 指向已有输出目录，可保存通过验证的同一份压缩包。发布前的 `check-release.py` 会逐文件核对 npm 包，包含示例、插件清单与 OpenAPI。

GitHub 预览包与 npm、PyPI 和 Maven Central 的上架状态分别记录。Go 子模块有独立标签。发布流程默认选择 check，只核对标签、元数据、文件校验值、安装与打包结果。首次上传前核对账号和包归属，按上方说明配置可信发布。预览包使用 npm 的 next 标签。多仓库分发可能部分成功，只对未完成的目标重试。不得在工作流、提交或聊天中写入长期密钥。
