# 云模型与独立 OCI Registry 手工联调

**English summary.** Use the freshly built Host SDK to route a cloud model assessment, then archive the actual Host package to a private OCI registry. Go and Python can submit, approve, and reconcile the same request. The deferred receipt flow verifies the original manifest and downloadable artifact after a service restart.

## 1. 准备 Host 包和独立 Registry

按[本机归档手册](artifact-archive.md)第 1 节的「独立消费目录」打包并安装当前源码生成的 Host `.tgz`，保留 `SERVER_ENTRY` 和 `ARTIFACT_TGZ`。示例从 `@yuhangwu97/dsh-app-sdk/tooling` 导入 `createModelGateway`，从 `@yuhangwu97/dsh-app-sdk/app` 导入 [`createBusinessReceiptConnector`](business-receipt-connector.md)。精简 Host 包为兼容现有用法，额外提供 `@yuhangwu97/dsh-app-sdk/model-gateway` 快捷入口。

接入时将连接器的 `execute` 和 `readReceipt` 用于审批工具。`journal` 以原单 `idempotencyKey` 和 `runId` 精确读写，用持久、原子的 `compareAndSwap`（CAS）抢占派发和更新回执，保留终态。`request` 从原审批生成不可变快照，固定原 `turnId`、目标库、制品、用途、路由及绑定。`preflight` 只读检查并准备输入，只有取得 CAS 派发权才调用一次 `dispatch`。`lookup` 回查原单，`verify` 对照快照和绑定验证外部回执。并发预检期间 journal 可以为空。默认只查原单，不能据此判失败。派发后外部查询返回 HTTP `404` 时，结果仍未知，保留原单并继续核对，禁止自动重发。

确认 Docker context 指向受信本机。以下 `registry:3` 容器仅监听回环地址，数据留在本次私有目录。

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

确认 `REGISTRY_ADDR` 为 `127.0.0.1:<端口>` 且 `GET /v2/` 成功。也可使用已获权的私有 HTTPS Registry 和独占仓库，将可选的 `DSH_OCI_BEARER` 从私有环境注入服务。联调制品仅存放于私有库。

## 2. 配置模型并启动服务

`flash` 和 `pro` 是两个路由 ID，分别对应 `deepseek-flash` 和 `deepseek-v4-pro`。两条路由均访问 DeepSeek，`pro` 使用该供应商的 OpenAI 兼容协议。其他协议见[模型网关](model-gateway.zh-CN.md)。

```sh
cat > "$RUN_DIR/archive-routes.json" <<'JSON'
{
  "routes": [
    {
      "id": "flash", "name": "DeepSeek Flash", "protocol": "deepseek",
      "model": "deepseek-flash", "apiKeyEnv": "DSH_MODEL_KEY_DEEPSEEK",
      "responseModels": ["deepseek-flash", "deepseek-v4.1-flash", "deepseek-v4.1-flash-1214"]
    },
    {
      "id": "pro", "name": "DeepSeek Pro", "protocol": "openai",
      "model": "deepseek-v4-pro", "apiKeyEnv": "DSH_MODEL_KEY_DEEPSEEK",
      "baseURL": "https://api.deepseek.com", "tokenField": "max_tokens", "knowledgeJsonMode": true
    }
  ]
}
JSON
chmod 600 "$RUN_DIR/archive-routes.json"
DSH_ARCHIVE_ROUTES_FILE="$(realpath "$RUN_DIR/archive-routes.json")"
```

路由文件须归服务运行用户所有，`DSH_ARCHIVE_ROUTES_FILE` 须为绝对规范路径。`apiKeyEnv` 写变量名。由私有运行环境向服务进程注入获权的 `DSH_MODEL_KEY_DEEPSEEK`，禁止在命令行粘贴密钥、回显凭据或写入路由文件。模型只接收制品文件名、公开用途和范围。提交表单前确认这三项可发送且云模型调用已获授权。

示例的 `responseModels` 限定服务接受的响应模型标识。部署时请按获准路由核实并替换。需要启用预算时，在路由文件顶层增加 `"budget": {"period":"archive-01","ceiling":20000,"reserve":20000}`，并在每个路由上配置 `"rates": {"inputPerMillion":2,"outputPerMillion":4,"cachedInputPerMillion":1}`。这里使用演示费率，单位为元／百万 Token。周期额度和单次预占为百万分之一元。相同周期固定额度策略，原单恢复沿用原周期和同一数据库。

如只记模型成本，在顶层设置 `"ledgerPeriod":"archive-01"`，与 `budget` 二选一。无单价的路由只保存用量，估算额为空。两项都省略时保留原有用量展示，不启用独立账本。使用任一账本模式后，可为两个实例注入相同的独立 `DSH_ACCOUNTING_SESSION`，启用第 6 节的后台接口。使用至少 32 个字符的随机 Bearer 凭据，禁止复用申请人、审批人会话。

申请人用 Go 或 Python 读取会话的 `turn.metering`。预算与审批结果分别记录。模型请求尚未派发且确认失败时，预算会从 `held` 结为 `billed`，金额为 0，保留原请求号。可先在未注入模型密钥时提交一笔，再在同一数据库、同一周期配置密钥提交新申请，核对后一笔能预占全部额度。收到有效用量时按配置费率转为 `estimated`，实际结算以供应商账单为准。已经派发但结果不确定的请求保留待核金额。制品库拒绝归档不影响已经消耗的模型用量。

按本机手册第 2 节生成两个会话文件和审批查询头。为本流程选定一个空闲的固定回环端口，执行 `read` 后输入该端口。以下命令使用独立 SQLite 文件。跨节点运行请改用[PostgreSQL 配置](#postgresql-跨节点归档)。

```sh
read -r ARCHIVE_PORT
DB_PATH="$RUN_DIR/archive-registry.sqlite"
DSH_OCI_REGISTRY="$DSH_OCI_REGISTRY" DSH_OCI_REPOSITORY="$DSH_OCI_REPOSITORY" \
  DSH_ARCHIVE_ROUTES_FILE="$DSH_ARCHIVE_ROUTES_FILE" DSH_ARCHIVE_RECEIPT_MODE=deferred \
  DSH_ARTIFACT_FILE="$ARTIFACT_TGZ" DSH_ARTIFACT_DB="$DB_PATH" \
  DSH_APPLICANT_SESSION="$(cat "$RUN_DIR/applicant.session")" \
  DSH_REVIEWER_SESSION="$(cat "$RUN_DIR/reviewer.session")" \
  PORT="$ARCHIVE_PORT" node "$SERVER_ENTRY"
```

`DSH_ARCHIVE_RECEIPT_MODE` 默认 `inline`，写入后立即回读和校验。以下使用 `deferred`，`publish` 提交写入后返回，业务完成由随后对原单的 `reconcile` 确认。

升级时移除旧的 `DSH_ARCHIVE_MODEL`，改用 `DSH_ARCHIVE_ROUTES_FILE`。缺少路由绑定的旧待填表单由申请人取消，旧未审批单取消或由审批人拒绝，再发起新申请。已审批且执行中的单先回查原单和 Registry，再核验回执。已完成的旧回执继续保留。

## 3. Go 和 Python 交叉申请

按本机手册第 3、5 节分别打开申请人和审批人终端，两边均在 SDK 仓库根目录使用同一个服务入口。两边定义以下手工命令。第二组从第 1 节重新准备私有运行目录、独立数据库和独占目标仓库。每组从查验到重启复核都保留该组的原配置和标识。

```sh
goconv() (cd clients/go && go run ./examples/conversations --cards "$@")
pyconv() {
  PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=clients/python \
    python3 clients/python/examples/conversations.py --cards --async "$@"
}
```

第一组由 Python 申请、Go 读卡及填表。逐条执行，先用 `read` 等到查验回合 `completed`，确认卡片的名称、字节数、SHA-256、`inspectionReceipt` 和 `archived: false`。再发起归档，回读到原归档回合 `waiting_input`，核对制品和模型选项，输入该回合的 `question.id`。

```sh
INSPECT_TURN="$(uuidgen)"
pyconv send artifact-archive "$INSPECT_TURN" inspect
goconv read artifact-archive

ARCHIVE_TURN="$(uuidgen)"
pyconv send artifact-archive "$ARCHIVE_TURN" archive
goconv read artifact-archive
read -r QUESTION_ID
goconv answer artifact-archive "$ARCHIVE_TURN" "$QUESTION_ID" <<'JSON'
{"purpose":"保留 Host SDK 联调制品","scope":"registry","model":"flash","confirm":"true"}
JSON
```

第二组交换 `send` 和 `read` 所用客户端，由 Go 申请、Python 读卡及填表。`QUESTION_ID` 输入本组原回合的 `question.id`。

```sh
pyconv answer artifact-archive "$ARCHIVE_TURN" "$QUESTION_ID" <<'JSON'
{"purpose":"保留 Host SDK 联调制品","scope":"registry","model":"pro","confirm":"true"}
JSON
```

每组只提交一次。`model` 填服务器下发的 `question.fields` 中 `name` 为 `model` 的字段所列的 `options[].value`，业务卡片用于核对制品。继续用 `read` 回查原回合。模型建议 `request_review` 时等待 `pending_approval` 并记下 `runId`。显示「申请暂缓」时结束该单。失败、超时或状态未知时先回查原单和 Registry，禁止重发写请求。

## 4. 审批、重启和回执复核

1. 按本机手册第 5 节以 `reviewer` 请求 `GET /v1/review`。在同一 `pending[]` 条目核对 `pending_approval`、`turnId`、`runId`、目标仓库、制品、用途、范围，以及 `summary`、`routeId`、`protocol`、`model`、`requestId` 和 `usage`。`usage` 来自供应商响应，`requestId` 是服务本地生成的关联 ID。供应商请求号和费用以供应商记录为准。按第 5 节确认目标 manifest 返回 HTTP `404` 后，由同一审批人决定是否批准。
2. 在审批人终端执行 `read -r APPROVAL_TURN`，输入原 `turnId`。第一组执行 `pyconv review artifact-archive "$APPROVAL_TURN" applicant approve`，第二组使用 `goconv` 执行同一命令。审批接口返回的 `turns` 为空。手工回查 `/v1/review` 中原审批为 `running`，原申请仍为 `pending_approval`，尚未生成完成回执。按第 5 节确认同一 manifest 已可读取，数据库中该派发为 `unknown`。
3. 等审批调用结束后，在服务终端按 `Ctrl+C`，退出后按第 2 节重启。保留同一数据库、Registry 仓库和数据、路由文件、原 `.tgz`、会话文件和固定端口。仅恢复回执时无需模型密钥。通过原入口回读同一 `turnId` 与 `runId`，确认审批仍为 `running`，再用原 `reviewer` 核对回执。第一组执行 `goconv review artifact-archive "$APPROVAL_TURN" applicant reconcile`，第二组使用 `pyconv`。核验读取原 manifest，校验绑定、配置 blob 和制品 blob。缺少匹配证据时先核对原单和库，保留未结状态。
4. 用原申请人会话回读，确认同一回合为 `completed`，对照回执及第 5 节独立下载。完成后，用本组另一个客户端以同一审批人再发一次 `reconcile`，然后对同一原单重复 `approve`。再次回读，核对仍只有一条派发记录，幂等键、`runId`、`recordedAt`、绑定及 manifest 摘要均相同。

### 两个实例并发执行

用不同端口启动两个 Host 进程，使用同一台机器上的同一个 SQLite 文件、制品、路由、账期、会话和 Registry。每个客户端将 `DSH_APP_URL` 指向不同实例。生产多机部署须使用跨实例强一致读取和原子 CAS 存储。独立数据库、进程内锁或异步复制的只读库无法保证唯一派发。

1. Go 和 Python 提交相同的线程、回合号和输入，读取同一表单。相同问题和答案只执行一次，字段顺序可不同，多选数组顺序须一致。示例 CLI 在提交前会重新读取当前问题，若另一端已经提交，直接读原会话。
2. 同一审批人从两个实例同时批准同一回合。以原申请人回查进度，核对相同的 `runId`、幂等键和业务绑定。审批响应中空的 `turns` 只表示命令已被接受。
3. 在延迟回执模式下，确认 Registry 已接收清单后停止两个 Host。重启后并发 `reconcile`，对照第 5 节。可写库应只有一笔清单 PUT，两个 blob 分别对应配置和制品。失败库按实际拒绝记录核对。使用原审批人重放已完成的决定不能增加写入。

### PostgreSQL 跨节点归档

需要在数据库切换期间保留模型用量时，配置[计量暂存与恢复](postgres-model-ledger.zh-CN.md#供应商回包期间切换主库)。需要自动选主时，先按[三机部署手册](../deploy/postgres-ha/README.zh-CN.md)配置 Patroni 和 etcd，再为两个宿主配置[同步复制守卫与仲裁读取](postgres-ha.zh-CN.md)。Go 和 Python 沿用原业务地址与会话。对接真实供应商原件时配置[独立制单与财务复核](postgres-model-ledger.zh-CN.md#正式结算)，此时下文单笔核销命令不可用。

这一模式将申请、审批、原单索引和派发回执保存在同一个 PostgreSQL 主库。两个 Host 可分别运行在不同机器或容器上，各自从同一版本的 SDK 和 [归档示例](../examples/artifact-archive/server.mjs) 启动。两个客户端分别设置各自的 `DSH_APP_URL`。无需共享 SQLite 文件或在节点间复制会话数据库。

**准备数据库。** 在独立消费目录安装 `pg`，保留完整示例目录，包括 [postgres-store.mjs](../examples/artifact-archive/postgres-store.mjs)。空库使用下列脚本导出工作流表结构，管理员审阅后在目标库单独执行一次。已有 `dsh_app.bindings` 和 `dsh_app.checkpoints` 的实例先复核表结构、权限和行级安全策略，不要覆盖原表。

```sh
npm install --ignore-scripts --save-exact pg@8.23.1
node --input-type=module -e "import { postgresConsoleSchema } from '@yuhangwu97/dsh-app-sdk/postgres'; process.stdout.write(postgresConsoleSchema)" > "$RUN_DIR/workflow.sql"
```

按[数据库权限说明](postgres.md#provision-a-database)配置工作流专用登录角色。本示例租户固定为 `local`，用途为 `workflow`。该角色需具备 `dsh_app` 的 USAGE、`bindings` 的 SELECT 及 `checkpoints` 的 SELECT、INSERT、UPDATE 权限。不要使用表所有者、超级用户、BYPASSRLS 或 SET ROLE。要按明细批量对账，选用第 2 节的 `ledgerPeriod`，按[PostgreSQL 成本与批量对账](postgres-model-ledger.zh-CN.md)部署账务表并授权。配置 `budget` 时仍使用原预算检查点。

**启动两个节点。** 用私有环境分别注入 `DSH_ARCHIVE_DATABASE_URL`（含数据库名的 PostgreSQL 连接串）。沿用第 2 节的模型、制品及会话配置，两个节点提供同名同摘要的制品、相同的模型路由、账期、Registry 地址和仓库。不同节点须能访问同一个 Registry，跨主机访问使用受信任的 HTTPS 地址。第一次启动会绑定该租户的归档目标，目标不一致时拒绝启动。请使用专用数据库，不要为更换目标清除旧绑定。

```sh
unset DSH_ARTIFACT_DB
export DSH_OCI_REGISTRY DSH_OCI_REPOSITORY DSH_ARCHIVE_ROUTES_FILE
export DSH_ARTIFACT_FILE="$ARTIFACT_TGZ" DSH_ARCHIVE_RECEIPT_MODE=deferred
export DSH_APPLICANT_SESSION="$(cat "$RUN_DIR/applicant.session")"
export DSH_REVIEWER_SESSION="$(cat "$RUN_DIR/reviewer.session")"
# 在第一个节点执行
DSH_ARCHIVE_NODE_ID=archive-a PORT=8101 node "$SERVER_ENTRY"
# 在第二个节点的独立终端完成相同环境配置后执行
DSH_ARCHIVE_NODE_ID=archive-b PORT=8102 node "$SERVER_ENTRY"
```

两个数据库变量互斥。PostgreSQL 模式要求外部 Registry，连接失败不会回退到 SQLite。节点 ID 仅使用 1 至 48 位字母、数字、下划线或短横线，省略时随机生成。响应头 `X-DSH-Node` 便于核实请求落点。服务默认监听 `127.0.0.1`。隔离容器若需监听 `0.0.0.0`，设置 `DSH_ARCHIVE_LISTEN_HOST=0.0.0.0`，仅通过受控内网或 TLS 反向代理访问。

**故障恢复。** 按第 3、4 节用原会话和原回合交叉申请、读卡、审批。确认 Registry 收到清单后停止派发节点。在存活节点先读原单，再用原审批人的 `reconcile` 核对，最后恢复原节点并复读。使用工作流角色在 `psql` 输入原 `turnId` 核对本次派发。

```sql
\prompt 'turnId ' turn_id
SELECT value::jsonb AS dispatch
FROM dsh_app.checkpoints
WHERE tenant = 'local' AND key = 'artifact-archive.dispatch.v1.' || :'turn_id';
```

- `claimedBy` 和 `settledBy` 标明领取、核对节点。检查 `runId`、`idempotencyKey`、`dispatchBinding` 和 `recordedAt` 保持不变。在第 5 节用 `dispatchBinding` 核对清单绑定，并按外部日志确认只有一次清单 PUT。
- PostgreSQL 模式由 `createWithBindings` 在同一事务内写入派发记录、`runId` 索引和幂等键索引。新示例和含该方法的 SDK 配套升级。只有确认取得派发权后才能开始上传。恢复时核对双向索引，用原制品、原审批绑定重新计算清单摘要。持久化索引只能绑定原单，不能单独证明已经发起或完成写入。查无派发记录时仍按下节排查预检。状态为 `unknown` 时只查外部回执，不能因节点失联或超时重新上传。
- 这一保障依赖数据库保留已确认的写入。切换主库时须先隔离旧主库并确认新库没有丢失原单。多个独立数据库、异步副本或外部写入者不受同一个派发记录约束。
- 联调结束后停止两个 Host，清除本次专用的数据库 URL、会话、模型及 Registry 凭据，保留检查点和回执。只清退本次创建且已无引用的容器，不删除共享数据库、数据卷或仍待核对的原单。

### 中断和明确拒绝

申请人从 `turn.approval` 读取进度。审批人可从 `GET /v1/review` 查看同一原单的 `nextAction` 和 `canResume`。查看状态不会触发执行。操作仍使用原审批人自己的会话和原 `turnId`。

| 状态 | 处理 |
| --- | --- |
| `approved` | 已记录批准、尚未领取执行权。原审批人发送 `reconcile` 或再次 `approve`，重新验权后领取执行权。 |
| `reconciling` | 已领取执行权。用 `reconcile` 核对原回执，不会重新上传。 |
| `completed` | 读取 `turn.receipt.reference`、`digest` 和 `target`，分别核对清单摘要、制品摘要和目标仓库。 |
| `failed_final` | 读取 `turn.receipt.code`（如果有）。失败终态不可重派。 |

若审批处于 `reconciling` 且没有派发记录，先排查各实例是否仍在预检。只有确认原执行进程及其在途操作都已停止，且持久日志完好时，才可将单笔原审批 UUID 设为 `DSH_ARCHIVE_STOPPED_RUN_ID`，在恢复实例上执行一次原单 `reconcile`。此时 `findUnclaimed` 可原子锁定未派发失败，随后移除该变量。已有派发日志时仍只核验原回执。

使用只读的独立 Registry 时，若第一次申请上传会话的 POST 返回 405 并给出 Registry v2 标头和只读的 Allow 列表，示例将这次确定拒绝与当前派发绑定，记录 `REGISTRY_READ_ONLY`。业务侧尚未发送任何 blob 或清单。若此时进程在保存审批状态前退出，重启后用 `reconcile` 即可从派发记录恢复失败。超时、404、后续上传中断等都不会被这个分支判为只读拒绝。

## 5. 独立核对 Registry 和 SQLite

在独立终端依次输入本组 `RUN_DIR` 的绝对路径、`<Registry 地址>/v2/<仓库名>` 和查验卡片的 SHA-256。以下 GET 适用于匿名回环库。私有 HTTPS 库使用获权的独立读取凭据，通过受保护的请求头文件注入。

```sh
umask 077
IFS= read -r RUN_DIR
IFS= read -r REGISTRY_BASE
IFS= read -r ARTIFACT_SHA256
MANIFEST_URL="$REGISTRY_BASE/manifests/sha256-$ARTIFACT_SHA256"
curl --disable --noproxy '*' --silent --show-error \
  --header 'Accept: application/vnd.oci.image.manifest.v1+json' \
  --dump-header "$RUN_DIR/registry-manifest-before.headers" \
  --output /dev/null --write-out '%{http_code}\n' "$MANIFEST_URL"
```

审批前应为 HTTP `404`。提交后和回执复核完成后，对同一标签 GET 并确认 HTTP `200`，下载同一制品 blob。重启与幂等复查时比对原始 manifest 摘要。

```sh
curl --disable --noproxy '*' --fail --silent --show-error \
  --header 'Accept: application/vnd.oci.image.manifest.v1+json' \
  --dump-header "$RUN_DIR/registry-manifest-after.headers" \
  --output "$RUN_DIR/registry-manifest.json" \
  --write-out '%{http_code}\n' "$MANIFEST_URL"
curl --disable --noproxy '*' --fail --silent --show-error \
  --output "$RUN_DIR/registry-artifact.tgz" "$REGISTRY_BASE/blobs/sha256:$ARTIFACT_SHA256"
shasum -a 256 "$RUN_DIR/registry-manifest.json" "$RUN_DIR/registry-artifact.tgz"
python3 -m json.tool "$RUN_DIR/registry-manifest.json"
wc -c < "$RUN_DIR/registry-artifact.tgz"
```

PostgreSQL 使用第 4 节的[派发查询](#postgresql-跨节点归档)。SQLite 则在有本组文件的终端输入服务使用的 `DB_PATH` 后只读查询。

```sh
IFS= read -r DB_PATH
sqlite3 -readonly -header -column "$DB_PATH" '
SELECT d.turnId, d.runId, d.idempotencyKey, d.recordedAt, r.routeId, r.sha256,
       d.state, d.binding, d.manifestDigest
FROM registry_dispatches d JOIN registry_requests r USING (turnId)
'
```

核对 manifest 的 `annotations["io.dsh.dispatch.sha256"]` 等于原派发的 `binding`（PostgreSQL 为 `dispatchBinding`）。`reconcile` 后，派发应为 `completed`，原始 manifest 字节的 SHA-256 加 `sha256:` 前缀应与数据库和申请人回执的 manifest digest 一致。核对 `layers` 中制品的 `digest`、`size`，将下载件的 SHA-256 和字节数与卡片及原文件比对。

共享库中，制品摘要用于核对内容，写入归属须结合原单绑定与 Registry 审计记录确认。数据库的 CAS 只协调共享同一 journal 的执行者。同一标签的并发写入和覆盖须由 Registry 侧策略约束，例如按仓库隔离写入方并启用标签不可变策略。

## 6. 独立账务会话

在受信任后台从私有环境读取 `DSH_ACCOUNTING_SESSION`，设置 `DSH_APP_URL` 指向任一 Host。在仓库根目录执行以下命令，`REQUEST_ID` 取 `turn.metering.requestId`。示例固定应用 `artifact-archive`、修订号 `1` 和节点 `archive-assessment`，请将 `PERIOD` 设置为实际账期。

```sh
(cd clients/go && go run ./examples/model-costs receipt "$PERIOD" artifact-archive "$REQUEST_ID" 1 archive-assessment)
PYTHONPATH=clients/python python3 clients/python/examples/model_costs.py --async summary "$PERIOD" artifact-archive
```

逐笔核对返回的路由、模型、`providerRequestId` 和用量。只有已取得供应商逐笔明细时，才在正式账本使用真实明细号和微元金额核销。原回执无供应商请求号时省略最后一个参数。演示金额只用于隔离副本，避免污染原账。

```sh
PYTHONPATH=clients/python python3 clients/python/examples/model_costs.py reconcile \
  "$PERIOD" artifact-archive "$REQUEST_ID" 1 archive-assessment "$BILL_ID" "$BILLED" "$PROVIDER_REQUEST_ID"
(cd clients/go && go run ./examples/model-costs summary "$PERIOD" artifact-archive)
```

重复核销同一凭据只返回原记录。汇总时金额由估算转入已记账，用量保持不变。写入结果不明先按原引用查回，勿更换账单号。详见[账本与中断处理](model-ledger.zh-CN.md)及[跨语言协议](model-costs.openapi.json)。

结束后停止本次服务，在两端执行 `unset DSH_APP_SESSION DSH_ACCOUNTING_SESSION`。用 `docker --context "$REGISTRY_CONTEXT" stop "$REGISTRY_CONTAINER"` 停止本次演示容器。保留 SQLite、Registry 数据、原制品及回读证据，清理已用完的会话和请求头文件。
