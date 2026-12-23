# Two-tenant isolation check · 双租户隔离验收

Use this check for the offline Linux workers in [the deployment guide](enterprise.md#exercise-worker-isolation). It runs an actual DSH tool inside each disposable container and then exercises a local gateway. The model is scripted. No provider credentials are required.

## Run from the checkout

Use Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+) and a local Docker Engine with Linux containers. Choose a fresh local image tag. Building may download the base image and npm dependencies. The test resolves the local image ID once and disables pulling during the run.

```sh
export DSH_ISOLATION_IMAGE="dsh-isolation:$(git rev-parse --short HEAD)-$$"
docker build -f deploy/tenant/Dockerfile -t "$DSH_ISOLATION_IMAGE" .
node scripts/isolation.mjs --json
```

Without an override the script uses the existing `dsh-app-gateway:local` image. Run `npm run test:isolation` for a human-readable summary. The test removes its workers and their temporary files. It leaves the selected image alone.

Require exit status zero and `passed: true`. Keep the source commit with the JSON report. The image ID identifies the tested build and the SDK version must match the checkout. Different builds can share a version. On failure, check the reported stage (`image`, `workers`, or `comparison`) and `workersReady`. Reports omit raw container logs, credentials, document text, and namespace identifiers.

| Check | Expected evidence |
| --- | --- |
| Processes and network | Workers use distinct PID, network and mount namespaces, UID 10001, no effective capabilities and no new privileges. Only loopback is visible. The plugin runs in a child process inside the corresponding worker namespaces. |
| Files and tool execution | Root is read-only. Both workers exclusively create `/tmp/product.json` at the same time on private tmpfs mounts. Each waits for the other before calling the reviewed `quote_order` plugin. At quantity 3, prices of 100 and 101 cents produce two verified receipts, 300 and 303 cents. |
| HTTP operations | Both editors write the same document ID with different synthetic text. Each reader receives its own cited answer and revision. A foreign editor cannot read or write. A reader cannot write or specify another tenant. After rotation the old token fails and the new token retrieves the original text and revision. |

The trusted fixture can read files accessible to its worker. This test covers tenant separation at the container boundary. It provides no sandbox for mutually untrusted plugins sharing one worker. The offline workers use in-memory data, role tokens and no external network. The [private stack](enterprise.md#private-deployment) has database connectivity and a different network policy. Check its user identities, storage, backup restore, TLS, egress and model access separately before serving customers.

## 中文说明

在仓库根目录按上方命令构建独立镜像，用 `node scripts/isolation.mjs --json` 生成报告。保留源码提交号和报告中的镜像 ID。退出码为 0 且 `passed` 为真时验收通过。脚本清理本轮测试容器，保留指定镜像。失败报告给出阶段及完成准备的容器数，省略原始日志、令牌、文档内容与命名空间标识。

- 两个租户同时在各自的临时文件系统独占创建同名商品文件。两个文件都创建成功后，实际调用 DSH 子进程中的可信合成插件。相同数量 3，单价分别为 100 分和 101 分，回执须分别为 300 分和 303 分。
- 检查只读根目录、非特权身份、仅回环网络及 PID、网络和挂载命名空间。插件须在对应租户容器的子进程中运行。分别检查编辑者写入、同名文档引用、跨租户读写拒绝、只读权限、租户覆盖拒绝，以及轮换前后新旧令牌的实际行为。
- 本轮使用内存知识库、角色令牌和脚本模型，验证的是容器之间的隔离。容器内运行的插件仍能访问所属工作进程可读的文件。接入互不信任的插件前需要额外隔离。私有化部署栈使用数据库和不同的网络策略，用户身份、出口控制、模型连接、TLS 和备份恢复须在实际部署环境单独验证。
