# 真实云模型与独立 OCI 制品库联调

**English summary.** Use an authorized cloud model through Codex CLI and archive a real Host tarball to a private OCI Distribution registry. A separate reviewer approves the original request before the write. Verify the manifest and downloaded tarball directly against the registry.

本文沿用本地手册的私有运行目录、`applicant`／`reviewer` 会话和 `artifact-archive` 线程。使用 Node.js **24.22.3**、Host SDK **0.9.0** 和包含外部归档适配器的示例。全程限获权的私有联调，禁止公开发布制品。参见[本地归档手册](artifact-archive.md)。

## 准备独立服务

按本地手册第 1 节打包并安装到独立消费目录，使用本次打包的 `.tgz` 作为制品。在同一服务终端复制整个示例目录，保留所有 `.mjs` 模块及模型 schema 的相对路径。

```sh
cp -R "$REPO/examples/artifact-archive" "$RUN_DIR/consumer/"
SERVER_ENTRY="$RUN_DIR/consumer/artifact-archive/server.mjs"
ARTIFACT_TGZ="$HOST_TGZ"
```

在服务终端确认 Docker context 指向当前受信本机。以下匿名 `registry:3` 容器仅供独占的本地演示，数据绑定到本次私有目录，端口随机分配且只监听回环地址。

```sh
REGISTRY_CONTEXT="$(docker context show)"
mkdir -m 700 "$RUN_DIR/registry-data"
REGISTRY_CONTAINER="$(docker --context "$REGISTRY_CONTEXT" run --detach --rm \
  --publish 127.0.0.1::5000 \
  --mount "type=bind,source=$RUN_DIR/registry-data,target=/var/lib/registry" \
  --env OTEL_TRACES_EXPORTER=none --env REGISTRY_HTTP_RELATIVEURLS=true registry:3)"
REGISTRY_ADDR="$(docker --context "$REGISTRY_CONTEXT" port "$REGISTRY_CONTAINER" 5000/tcp)"
DSH_OCI_REGISTRY="http://$REGISTRY_ADDR"
DSH_OCI_REPOSITORY="dsh-$(openssl rand -hex 8)/host"
curl --disable --noproxy '*' --fail --silent --show-error "$DSH_OCI_REGISTRY/v2/"
```

确认 `REGISTRY_ADDR` 为 `127.0.0.1:<端口>` 且 `GET /v2/` 成功后继续。容器尚在启动时，稍后查询同一地址。使用已获权的独立私有库时，`DSH_OCI_REGISTRY` 填该库的 HTTPS 地址。可选的 `DSH_OCI_BEARER` 只从服务端私有环境注入，禁止传给模型或申请、审批客户端。

提交归档表单后，服务在应答步骤调用 Codex CLI（`codex exec`）。独立 Node 服务的运行环境须能启动 `codex` 子进程、访问已获授权的模型网络，并具有有效的本机 Codex 登录态。联调在嵌套执行器内出现 `cli_exit_failed`，切换到独立 Node 服务后成功，具体原因尚未确认。开始前确认所选模型的调用权限和本次用量预算。只向模型发送可公开的文件名、字节数、SHA-256、范围和用途，填写用途时排除敏感信息。制品内容、文件路径与凭据留在各自的获权环境内。

按本地手册第 2 节生成两个私有会话。在同一服务终端执行 `read` 后输入获权的模型名，使用一份全新的 SQLite 文件启动。

```sh
read -r DSH_ARCHIVE_MODEL
DB_PATH="$RUN_DIR/archive-registry.sqlite"
DSH_OCI_REGISTRY="$DSH_OCI_REGISTRY" DSH_OCI_REPOSITORY="$DSH_OCI_REPOSITORY" \
  DSH_ARCHIVE_MODEL="$DSH_ARCHIVE_MODEL" \
  DSH_ARTIFACT_FILE="$ARTIFACT_TGZ" DSH_ARTIFACT_DB="$DB_PATH" \
  DSH_APPLICANT_SESSION="$(cat "$RUN_DIR/applicant.session")" \
  DSH_REVIEWER_SESSION="$(cat "$RUN_DIR/reviewer.session")" \
  PORT=0 node "$SERVER_ENTRY"
```

## Python 申请、Go 填表、Python 异步审批

按本地手册第 3 节配置申请人终端，使用这次启动的服务地址。先用 Python 发出 `inspect`，再用 Go `--cards read` 核对文件名、大小、SHA-256、查验回执和首次查验的 `archived: false`。然后发出 `archive`，继续按同一 Go 命令回读至 `waiting_input`。

```sh
INSPECT_TURN="$(uuidgen)"
PYTHONPATH=clients/python python3 clients/python/examples/conversations.py --cards \
  send artifact-archive "$INSPECT_TURN" inspect
(cd clients/go && go run ./examples/conversations --cards read artifact-archive)

ARCHIVE_TURN="$(uuidgen)"
PYTHONPATH=clients/python python3 clients/python/examples/conversations.py --cards \
  send artifact-archive "$ARCHIVE_TURN" archive
(cd clients/go && go run ./examples/conversations --cards read artifact-archive)
```

核对归档回合的卡片和原制品，输入该回合的 `question.id`。把 `purpose` 改为可发给模型的实际用途，按表单提交一次。继续用 Go 回读原回合，等待模型返回。只有有效评估且 `action=request_review` 才进入待审。`action=hold` 时显示「申请暂缓」，到此结束。回合为 `failed` 时按下文核对原单和制品库。进入 `pending_approval` 后记下 `runId`。

```sh
read -r QUESTION_ID
(cd clients/go && go run ./examples/conversations --cards \
  answer artifact-archive "$ARCHIVE_TURN" "$QUESTION_ID") <<'JSON'
{"purpose":"保留本次 Host SDK 联调制品","scope":"registry","confirm":"true"}
JSON
```

仅由获权负责人使用独立的 `reviewer` 会话，按本地手册第 5 节读取 `GET /v1/review`。在同一 `pending[]` 条目查看模型建议 `summary`、`model`、`threadId` 和 `usage`，核对 `turnId`、`runId`、制品元数据、用途、`registry` 范围及目标仓库。确认状态为 `pending_approval`，并按下一节独立确认目标 manifest 返回 HTTP `404`。由同一负责人决定是否批准。确认批准时输入原回合的 `turnId`，执行一次审批。

```sh
read -r APPROVAL_TURN
PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=clients/python python3 clients/python/examples/conversations.py \
  --async review artifact-archive "$APPROVAL_TURN" applicant approve
```

回到原申请人终端，用上面的 Go `--cards read` 回查原回合，确认 `completed` 并记下归档回执。失败或结果未知时，先按原 `turnId` 和已有的 `runId` 核对原单、审批状态及独立制品库的实际内容，禁止重放写入。负责人确认原执行已经结束且原审批仍为 `running` 时，可将原 `review` 命令末尾的 `approve` 换成 `reconcile`，根据已存在的制品回执恢复原单状态。

## 从 Registry 独立验收

在独立终端对 Registry 直接执行 GET。以下示例针对本机匿名库。逐条执行 `read`，每次等待输入后粘贴实际值。先输入服务终端已有的 `RUN_DIR` 绝对路径（直接粘贴路径文本），看到 `RUN_DIR 已导入` 后再继续。

```sh
umask 077
IFS= read -r RUN_DIR
test "${RUN_DIR#/}" != "$RUN_DIR" && test -d "$RUN_DIR" && export RUN_DIR && \
  printf '%s\n' 'RUN_DIR 已导入'
```

再输入 `<Registry 地址>/v2/<仓库名>` 和查验卡片中的 64 位十六进制 SHA-256。审批前按标签查询 manifest，保存响应头并确认返回 HTTP `404` 后再审批。

```sh
IFS= read -r REGISTRY_BASE
IFS= read -r ARTIFACT_SHA256
MANIFEST_URL="$REGISTRY_BASE/manifests/sha256-$ARTIFACT_SHA256"
curl --disable --noproxy '*' --silent --show-error \
  --header 'Accept: application/vnd.oci.image.manifest.v1+json' \
  --dump-header "$RUN_DIR/registry-manifest-before.headers" \
  --output /dev/null --write-out '%{http_code}\n' "$MANIFEST_URL"
```

审批完成后，在同一独立终端 GET 同一标签，确认返回 HTTP `200` 并保存响应头和原始 manifest JSON。另按制品摘要 GET blob。

```sh
curl --disable --noproxy '*' --fail --silent --show-error \
  --header 'Accept: application/vnd.oci.image.manifest.v1+json' \
  --dump-header "$RUN_DIR/registry-manifest-after.headers" \
  --output "$RUN_DIR/registry-manifest.json" \
  --write-out '%{http_code}\n' "$MANIFEST_URL"
curl --disable --noproxy '*' --fail --silent --show-error \
  --output "$RUN_DIR/registry-artifact.tgz" \
  "$REGISTRY_BASE/blobs/sha256:$ARTIFACT_SHA256"
shasum -a 256 "$RUN_DIR/registry-manifest.json" "$RUN_DIR/registry-artifact.tgz"
python3 -m json.tool "$RUN_DIR/registry-manifest.json"
wc -c < "$RUN_DIR/registry-artifact.tgz"
```

对保存下来的原始 manifest JSON 文件字节计算 SHA-256，加上 `sha256:` 前缀后与归档回执中的 manifest digest 比对。核对 `layers` 中 `.tgz` 描述符的 `digest`、`size`，并确认下载 blob 的 SHA-256 和字节数都与描述符、申请卡片及原文件一致。

摘要绑定内容。独立库中，同一审批人的原单审批记录、同一回合的回执与前后 HTTP 记录可用于核对写入归属。共享库中相同摘要只表明内容一致，写入归属须另查仓库审计记录。同一标签的并发写入和覆盖须由仓库端策略约束。

结束时在服务终端按 `Ctrl+C`，在两个角色终端各执行 `unset DSH_APP_SESSION`。只用 `docker --context "$REGISTRY_CONTEXT" stop "$REGISTRY_CONTAINER"` 停止本次容器。保留私有目录中的 SQLite、Registry 数据、原制品和回读证据。
