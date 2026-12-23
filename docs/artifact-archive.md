# 本机制品归档：Go 申请、Python 提交与独立审批

**English summary.** Package the SDK as a local Host `.tgz` and install it in an isolated consumer, or use a built SDK checkout. Start the archive server on loopback with Node.js 22+ (the walkthrough uses host mode; DSH-backed components require Node.js `^24.22.3 || >=26.13.1`), a persistent SQLite file, and separate private applicant and reviewer sessions. Use Go to inspect and request archival, then submit the server-issued form once with the synchronous or asynchronous Python client. The reviewer reads `GET /v1/review` and explicitly confirms the artifact before approving. The applicant reads the receipt, checks it after a restart, and can use a fresh database to exercise cancellation before approval.

本手册使用本机 SQLite 归档。云模型路由、独立 OCI Registry、跨语言审批及延迟回执重启核验见[外部归档指引](artifact-registry.md)。

## 1. 准备 SDK 和真实制品

需要 Node.js **22+**（本流程使用宿主模式；DSH 支持的组件需要 Node.js `^24.22.3 || >=26.13.1`）、npm、Go 1.22+、Python 3.10+、`curl`、`sqlite3`、`openssl` 和 `uuidgen`。以下命令使用 macOS 的 zsh，也适用于 Bash。示例服务绑定 `127.0.0.1`，由固定指令的 Host 执行业务，不调用付费模型，仅供本机申请人和审批人双角色联调。启动前确认 Node 版本。业务命令逐条执行，每一步先核对返回，再执行下一步。源码入口见 [Node 服务](../examples/artifact-archive/server.mjs)、[Go 客户端](../clients/go/examples/conversations/main.go)和 [Python 客户端](../clients/python/examples/conversations.py)。

在 SDK 主仓根目录打开服务终端，关闭 shell 跟踪并创建私有目录。

```sh
set +x
umask 077
REPO="$PWD"
RUN_DIR="$(mktemp -d /tmp/dsh-artifact-archive.XXXXXXXX)"
```

下面两种 SDK 准备方式任选其一，然后进入第 2 节。

**独立消费目录。** 主仓已有本地构建依赖时，使用当前源码生成精简 Host 包。命令返回实际制品路径，由 `HOST_TGZ` 保存。

```sh
HOST_TGZ="$(npm run --silent pack:host -- --pack-destination "$RUN_DIR/pack")"
```

在本次私有目录创建消费项目，逐条执行初始化和安装。精简 Host 包无需 `--omit=optional`。仅当本机 npm 缓存已包含安装所需的全部依赖时，才给安装命令加 `--offline`。

```sh
mkdir "$RUN_DIR/consumer"
cd "$RUN_DIR/consumer"
npm init -y
npm install --ignore-scripts --no-audit --no-fund --save-exact "$HOST_TGZ"
```

把示例目录完整复制进消费目录，保留模块的相对路径。服务从刚安装的 Host 包解析 `@yuhangwu97/dsh-app-sdk/app`。用同一 `.tgz` 作为归档对象。

```sh
cp -R "$REPO/examples/artifact-archive" "$RUN_DIR/consumer/"
SERVER_ENTRY="$RUN_DIR/consumer/artifact-archive/server.mjs"
ARTIFACT_TGZ="$HOST_TGZ"
```

**已有主仓开发环境。** 从主仓根目录构建，使用仓内服务文件。执行 `read` 后输入已有的、非空普通 `.tgz` 文件的绝对路径。也可以用上面的打包命令生成真实制品，再把生成路径输入 `read`。

```sh
cd "$REPO"
npm run build:core
SERVER_ENTRY="$REPO/examples/artifact-archive/server.mjs"
read -r ARTIFACT_TGZ
```

申请和审批期间保持同一文件及内容。可先通过 `wc -c < "$ARTIFACT_TGZ"` 和 `shasum -a 256 "$ARTIFACT_TGZ"` 分别核对字节数和 SHA-256。

## 2. 建立两个私有会话并启动服务

在服务终端分别生成两个随机令牌。每个文件由 `umask 077` 保护，审批查询头也保存在同一私有目录。令牌只从文件注入进程环境或 HTTP 请求头。保持 shell 跟踪关闭，避免显示令牌、把令牌写进命令行或开启 HTTP 详细日志。

```sh
openssl rand -hex 32 > "$RUN_DIR/applicant.session"
openssl rand -hex 32 > "$RUN_DIR/reviewer.session"
sed 's/^/Authorization: Bearer /' "$RUN_DIR/reviewer.session" > "$RUN_DIR/reviewer.header"
```

在未设置 `DSH_ARCHIVE_ROUTES_FILE`、`DSH_ARCHIVE_RECEIPT_MODE` 和 `DSH_OCI_*` 的服务环境中启动本机流程。`DB_PATH` 使用独立的持久化 SQLite 文件。`PORT=0` 由系统分配端口，记录服务打印的 `http://127.0.0.1:<端口>` 和私有运行目录路径。

```sh
DB_PATH="$RUN_DIR/archive.sqlite"
```

```sh
DSH_ARTIFACT_FILE="$ARTIFACT_TGZ" DSH_ARTIFACT_DB="$DB_PATH" \
  DSH_APPLICANT_SESSION="$(cat "$RUN_DIR/applicant.session")" \
  DSH_REVIEWER_SESSION="$(cat "$RUN_DIR/reviewer.session")" \
  PORT=0 node "$SERVER_ENTRY"
```

`POST /v1/conversations` 使用 Bearer 会话。租户 `local` 中的 `applicant` 可以发起 `inspect` 和 `archive`，读取自己的会话和卡片，确认表单并取消尚未进入审批的回合。示例的 `GET /v1/review` 在服务端依赖本 SDK 的 v1 会话检查点格式，仅向 `reviewer` 提供当前制品元数据和待审批摘要。审批人用 `POST /v1/conversations` 的 `review` 操作为 `applicant` 的指定回合提交审批决定。审批响应中的 `turns` 为空，完整会话和归档回执由申请人回读。

## 3. 申请人用 Go 查卡片并发起归档

新开申请人终端，进入 SDK 主仓根目录。执行下列设置，两个 `read` 分别等待输入运行目录绝对路径及服务打印的回环地址。后续请求沿用这一申请人终端。

```sh
set +x
read -r RUN_DIR
read -r DSH_APP_URL
export DSH_APP_URL
export DSH_APP_SESSION="$(cat "$RUN_DIR/applicant.session")"
export GOTOOLCHAIN=local PYTHONDONTWRITEBYTECODE=1
```

生成并保留本次查验的 turn ID，再用 Go 发出 `inspect`。`--cards` 放在子命令之前，用于接收结构化卡片。

```sh
INSPECT_TURN="$(uuidgen)"
(cd clients/go && go run ./examples/conversations --cards send artifact-archive "$INSPECT_TURN" inspect)
```

手工回读并定位 `turns[].id` 为 `INSPECT_TURN` 的回合。若 `send` 或回读显示 `running`，稍后只回读。待状态为 `completed`，核对 `cards[].data` 中的 `name`、`bytes`、`sha256`、`archived` 和 `inspectionReceipt`（`CHK-…`）。新数据库首次查验时 `archived` 应为 `false`。

```sh
(cd clients/go && go run ./examples/conversations --cards read artifact-archive)
```

生成另一个 turn ID 并发出 `archive` 申请。

```sh
ARCHIVE_TURN="$(uuidgen)"
(cd clients/go && go run ./examples/conversations --cards send artifact-archive "$ARCHIVE_TURN" archive)
```

用上一步的 `read` 查看这个新回合，直到 `status` 为 `waiting_input`。核对表单标题及同回合卡片上的制品名、字节数和 SHA-256。记下返回的 `turns[].id`，它应等于 `ARCHIVE_TURN`。执行 `read -r QUESTION_ID`，输入该回合服务器下发的 `question.id`。提交时这个值用作 HTTP `questionId`。

可以在 `waiting_input` 时先按 `Ctrl+C` 停止服务，待其退出后用第 2 节的同一条命令重启，继续使用同一 SQLite 文件、同一制品和原会话文件。在原申请人终端用 `read -r DSH_APP_URL` 输入重启后打印的地址，再用上面的 Go `read` 回读原会话。确认原回合仍为 `waiting_input`，且 `question.id` 与已记录的 `QUESTION_ID` 相同后，再按第 4 节提交一次。

## 4. 申请人用 Python 提交表单一次

仍在申请人终端，用实际的 turn ID 和 question ID 提交。同步模式执行以下命令，异步模式在 `--cards` 后加 `--async`。两者选一个。将用途改为本次实际用途，范围使用 `local`，核对制品后以字符串 `"true"` 明确确认。

```sh
PYTHONPATH=clients/python python3 clients/python/examples/conversations.py --cards \
  answer artifact-archive "$ARCHIVE_TURN" "$QUESTION_ID" <<'JSON'
{"purpose":"保留本次 Host SDK 构建制品","scope":"local","confirm":"true"}
JSON
```

使用 Go 的 `read` 手工回读，直到原申请进入 `pending_approval`。记下它的 `runId`，用于待审批摘要和 SQLite 回执核对。`review` 命令仍然使用 turn ID。若表单已经失效，或写请求超时、断线、返回 `QUESTION_MISMATCH` 或 `REVISION_CONFLICT`，按原 turn ID 只读核对当前状态，遇到可能已执行的写入再看 SQLite 回执。过期写入和结果不明的写入均不重试。

## 5. 审批人先查看摘要，再明确批准

另开审批人终端并进入 SDK 主仓根目录。输入同一运行目录和服务地址，加载独立的 `reviewer` 会话。

```sh
set +x
read -r RUN_DIR
read -r DSH_APP_URL
export DSH_APP_URL
export DSH_APP_SESSION="$(cat "$RUN_DIR/reviewer.session")"
export GOTOOLCHAIN=local
```

先执行只读请求。

```sh
curl --disable --noproxy '*' --silent --show-error --fail-with-body \
  --header "@$RUN_DIR/reviewer.header" "$DSH_APP_URL/v1/review"
```

在 `pending` 中找到 `thread` 为 `artifact-archive`、`owner` 为 `applicant` 且 `turnId`、`runId` 与申请一致的条目。核对其状态为 `pending_approval`，用途和范围符合预期，`pending[].artifact` 的文件名、字节数及 SHA-256 与申请卡片和响应顶层的当前 `artifact` 相符。空队列、`running` 或摘要不符时停在只读核对。明确同意归档后，执行 `read -r APPROVAL_TURN` 并输入该条目的 `turnId`，再执行一次审批。

```sh
(cd clients/go && go run ./examples/conversations review artifact-archive "$APPROVAL_TURN" applicant approve)
```

## 6. 原申请人回读并重启复核

回到申请人终端，用申请时保存的 `ARCHIVE_TURN` 查该笔原单。下列两条命令使用支持会话契约 1.1 的同版客户端和服务，任选一条或交叉核对。看到 `completed` 后，核对 `receipt.reference`、`receipt.digest` 及 SQLite 中的 `runId`、用途、范围和制品字节数。若返回 `null`，保留原编号排查，不能据此重发。`length(content)` 是实际入库 BLOB 的字节数，应与 `bytes` 和查验卡片一致。

```sh
(cd clients/go && go run ./examples/conversations turn artifact-archive "$ARCHIVE_TURN")
PYTHONPATH=clients/python python3 clients/python/examples/conversations.py --async turn artifact-archive "$ARCHIVE_TURN"
```

```sh
sqlite3 -readonly -header -column "$RUN_DIR/archive.sqlite" '
SELECT runId, receipt, name, sha256, purpose, scope, recordedAt,
       bytes AS declared_bytes, length(content) AS stored_bytes
FROM archive_results
WHERE receipt IS NOT NULL
'
```

在服务终端按 `Ctrl+C`，待其退出后，用第 2 节的同一条启动命令重启，继续使用原制品、原 SQLite 和原会话文件。在申请人终端通过 `read -r DSH_APP_URL` 输入重启后打印的地址。再次执行 `turn` 和 SQLite 查询，核对同一轮的状态、`runId`、回执及字节数与重启前一致。

## 7. 单独演练取消

归档数据库只允许写入一份制品。保留上一步的数据库和回执，停止服务，在服务终端设置 `DB_PATH="$RUN_DIR/cancel.sqlite"`，再用第 2 节的启动命令启动。在原申请人终端通过 `read -r DSH_APP_URL` 切换到新的回环地址。

用新的 turn ID 发起 `archive`。用 `read` 等到该回合显示 `waiting_input`，保持表单未提交。再对这一回合发出一次取消。

```sh
CANCEL_TURN="$(uuidgen)"
(cd clients/go && go run ./examples/conversations --cards send artifact-archive "$CANCEL_TURN" archive)
```

```sh
(cd clients/go && go run ./examples/conversations --cards read artifact-archive)
```

```sh
(cd clients/go && go run ./examples/conversations cancel artifact-archive "$CANCEL_TURN")
```

原申请人再次用 `read` 核对该 turn 为 `cancelled`。用下面的只读 SQL 确认实际归档数为 `0`。如果原回合已进入 `pending_approval`，由审批人核对摘要后决定是否 `reject`。

```sh
sqlite3 -readonly -header -column "$RUN_DIR/cancel.sqlite" \
  'SELECT count(*) AS archived_count FROM archive_results WHERE receipt IS NOT NULL'
```

结束时在服务终端按 `Ctrl+C`，在两个客户端终端各执行 `unset DSH_APP_SESSION`。保留需要复核的 SQLite 和制品，只清理本次私有目录中已用完的令牌文件、请求头文件和安装目录。
