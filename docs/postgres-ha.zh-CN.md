# PostgreSQL 主从切换与旧主库隔离

`postgresHaPool` 将检查点、归档派发和成本事务交给当前获准写入的 PostgreSQL 主库。适用范围是一个物理复制集、一个指定的同步备库、一个独立的权威选主系统。节点不可确定时暂停业务，优先保留已确认写入。

**责任边界**　运维控制面负责选主、隔离旧主库、提升备库和发布新路由。SDK 不持有数据库管理员权限，不能单独隔离主机。不要根据一次探活超时自动提升备库。

## 自动仲裁接入

按[物理机部署手册](../deploy/postgres-ha/README.zh-CN.md)配置三个故障域、Patroni、三成员 etcd 和独立硬件看门狗。Go 和 Python 只调用宿主的业务 API。选主由 Patroni 办理，SDK 只读 etcd。失联时能否物理隔离旧写入者，取决于实际部署的看门狗和带外控制。跨机验收前须验证真实断网、卡死、断电及回切。

### 安装数据库守卫

先部署[基础工作流表](artifact-registry.md#postgresql-跨节点归档)。每个节点在本机配置独立的 `dsh.ha_node`，与 Patroni 成员名相同。Patroni 管理同步备库名。迁移角色需要读取复制状态和执行 `pg_catalog.pg_control_system()` 的权限。连接应用库执行一次以下增量，给实际工作流角色授权。

```sh
node --input-type=module -e "import { postgresPatroniSchema } from '@yuhangwu97/dsh-app-sdk/postgres'; process.stdout.write(postgresPatroniSchema)" > patroni.sql
psql -X -v ON_ERROR_STOP=1 --single-transaction -f patroni.sql
```

```sql
GRANT EXECUTE ON FUNCTION dsh_app.patroni_writable(text,text,boolean,text) TO dshw;
SELECT system_identifier::text FROM pg_catalog.pg_control_system();
```

从可信管理端分别取得 PostgreSQL 系统标识和 `etcdctl endpoint status -w json` 中的 `Status.header.cluster_id`。两个标识都用原始十进制字符串保存，避免经过浮点数转换。核对三成员一致后固定到部署配置。切勿从未验证的业务请求或故障中的候选节点自动学习标识。

### 归档示例配置

`DSH_ARCHIVE_DATABASE_URL` 使用带 `sslmode=verify-full` 的 PostgreSQL 连接模板，示例为 `postgresql://dshw@db-a.internal/archive?sslmode=verify-full&sslrootcert=/run/dsh/pg-ca.pem`。通过私有环境注入数据库凭据。宿主会替换主机名，各节点的证书必须覆盖各自的连接地址。不要在查询参数中覆盖地址、TLS 校验与超时。将下面的 JSON 填入 `DSH_ARCHIVE_HA`，替换示例标识、地址、路径与账号。自动模式和文件模式互斥。

```json
{
  "nodes": {"ha_a": "db-a.internal", "ha_b": "db-b.internal", "ha_c": "db-c.internal"},
  "patroni": {
    "endpoints": ["https://db-a.internal:2379", "https://db-b.internal:2379", "https://db-c.internal:2379"],
    "prefix": "/service/dshha",
    "clusterId": "12345678901234567890",
    "systemIdentifier": "1234567890123456789",
    "timeoutMs": 3000,
    "tls": {"ca": "/run/dsh/ca.pem", "cert": "/run/dsh/client.pem", "key": "/run/dsh/client.key"},
    "auth": {"username": "dsh_route_reader", "passwordFile": "/run/dsh/etcd.password"}
  }
}
```

文件以绝对路径只读挂载，禁止软链接和组或其他用户写入。私钥和单行口令仅允许运行身份读取，使用 0400 或 0600。SDK 从启动时的配置读取凭据，轮换证书或口令后逐台重启宿主。隔离演练才可显式设置 `allowInsecure: true` 使用无凭据 HTTP，禁止用于跨机部署。

### 自定义宿主

```ts
import { patroniEtcdAuthority, postgresHaPool } from '@yuhangwu97/dsh-app-sdk/postgres'

const nodes = { ha_a: poolA, ha_b: poolB, ha_c: poolC }
const authority = patroniEtcdAuthority({
  nodes: Object.keys(nodes), endpoints, prefix: '/service/dshha',
  clusterId, systemIdentifier, timeoutMs: 3000,
  tls: { ca, cert, key }, // 从私有文件读取的 Buffer
  auth: { username: 'dsh_route_reader', password },
})
const pool = postgresHaPool({ nodes, authority })
```

将同一个池传给检查点和账本。每次授权用一次 [etcd v3 线性一致范围读取](https://etcd.io/docs/v3.6/dev-guide/api_grpc_gateway/)，核对集群、数据库、主锁租约、同步成员和策略。以主锁、同步状态和配置的最新修改版本标记代次。更换主锁租约、同步副本或策略会使旧事务失去授权。连接复用不会缓存选主结果。授权超时由所有端点分摊，仅在传输失败或网关不可用时切换端点。专用作用域最多 256 个键、响应最多 1 MiB。读取令牌在使用两分钟后刷新。部署时核对令牌有效期。

- 自动模式要求未暂停、关闭 `failsafe_mode`、严格同步且只有一个指定同步备库。仲裁无多数派、尚无同步备库、数据库身份或同步状态不符时，业务读写都暂停。出现 `TENANT_BUSY` 时应等待拓扑稳定，按原单号查回。提交结果未知时也须查回，禁止自动重放外部操作。
- 故障恢复及回切按[运维步骤](../deploy/postgres-ha/README.zh-CN.md#故障恢复与计划回切)办理。旧主重新上线后先以备库追平。计划回切通过 Patroni 发起。下文的手动提升流程仅用于自行实现控制面的部署。

## 自建控制面与手动切换

### 配置数据库

1. 使用独立的复制身份和受限的复制网络，为每个数据库实例设置不同的 `cluster_name`。备库以同名 `application_name` 连接主库。仅允许受信任的物理备库使用对应名称和凭据。
2. 主库示例为 `cluster_name='ha_a'`、`synchronous_commit='remote_apply'`、`synchronous_standby_names='FIRST 1 (ha_b)'`。节点名使用小写字母、数字、下划线，以字母开头。守卫按上述格式精确核对。为下一任主库预先配置它的同步备库名。复制状态上报间隔建议不超过一秒。
3. 安装[基础工作流表](artifact-registry.md#postgresql-跨节点归档)后，由能读取复制状态的迁移角色执行以下增量一次。函数固定搜索路径，应用角色只获执行权。保留工作流角色及行级隔离，禁止授予提升主库或更改复制配置的权限。

```sh
node --input-type=module -e "import { postgresHaSchema } from '@yuhangwu97/dsh-app-sdk/postgres'; process.stdout.write(postgresHaSchema)" > ha.sql
psql -X -v ON_ERROR_STOP=1 --single-transaction -f ha.sql
```

```sql
GRANT EXECUTE ON FUNCTION dsh_app.ha_writable(text,text,boolean) TO dshw;
-- 用 dshw 连接指定主库。返回值为同步备库的回放位置，NULL 表示暂停写入。
SELECT dsh_app.ha_writable('ha_a','ha_b',false);
```

### 接入宿主

```ts
import { postgresCheckpointStore, postgresHaPool } from '@yuhangwu97/dsh-app-sdk/postgres'
import { createPostgresModelLedger } from '@yuhangwu97/dsh-app-sdk/tooling'

const pool = postgresHaPool({
  nodes: { ha_a: poolA, ha_b: poolB, ha_c: poolC },
  authority: async () => {
    const lease = await controller.readCurrentWriter()
    if (!lease || !(Date.parse(lease.expiresAt) > Date.now())) return null
    return { epoch: lease.epoch, primary: lease.primary, standby: lease.standby }
  },
})
const checkpoints = postgresCheckpointStore({ tenant, pool })
const ledger = createPostgresModelLedger({ tenant, period, pool, settlement })
```

- `controller` 由宿主提供。每次调用都限时读取独立、强一致的授权源，校验归属、有效期和当前代次。失联或隔离未完成返回 `null`。不得缓存旧授权。每次变更拓扑必须分配更高的正整数 `epoch`。相同代次出现冲突时要以更高代次恢复。控制面必须持久保存代次下限，客户端进程重启会清空本地记录。
- 使用各节点的物理连接池，配置 TLS、连接超时、语句超时和空闲连接错误处理。由宿主关闭所有池。只把此包装用于 SDK 显式事务适配器。应用不应另持可直写旧库的连接。
- SDK 取得连接、开始事务、提交前都会复核写入授权和复制状态。写事务提交后再检查备库是否已回放到指定 WAL 位置。回执不明时先在当前主库查原单，切勿更换原单或账单号。即使返回 `RUNTIME_FAILED`，提交也可能已经完成。
- 归档示例可用 `DSH_ARCHIVE_DATABASE_URL` 作为连接模板，用 `DSH_ARCHIVE_HA` 传入下列 JSON。只读挂载受信任的控制目录，控制进程在同一文件系统内原子替换路由文件。文件不能是软链接或允许组及其他用户写入。生产跨机部署应直接接入独立控制面，示例文件只用于隔离演练。

```json
{"nodes":{"ha_a":"pg-a","ha_b":"pg-b","ha_c":"pg-c"},"authorityFile":"/control/route.json"}
```

路由文件只有 `epoch`、`primary`、`standby` 和 `expiresAt` 四项，最后一项为带时区的 ISO 时间。写入 JSON 值 `null` 可暂停该示例的授权。

### 切换顺序

| 阶段 | 必须核实的事实 |
| --- | --- |
| 暂停写入 | 撤销写主授权。保留最后一次确认的 WAL 位置、运行编号、账期和批次号。不能仅凭客户端断线判断事务失败。 |
| 隔离旧主库 | 由独立控制面停机或执行硬件隔离，禁止自动拉起。核对所有业务和复制网络均无法再访问旧写入者。单独切断复制网络不足以证明旧主库已隔离。 |
| 确认候选 | 核对同一复制集、时间线与最后同步备库身份。核查接收及回放位置，不低于最后确认的位置。来源不清、WAL 缺失或回放落后时暂停提升。 |
| 提升与补副本 | 经以上确认后，由运维角色执行提升。为新主库准备新的同步备库，核对 `streaming`、`sync`、同步名称及 `ha_writable` 非空。缺少同步副本期间保持暂停。 |
| 恢复 | 发布新代次。用 Go 和 Python 分别按原编号读取业务回执和批次，核对已办决定、成本总额、外部写入次数，再继续未完成动作。 |
| 旧节点重新加入 | 保留旧数据以供调查。从新主库将全量备份放到新数据目录，按备库启动，确认 `pg_is_in_recovery()` 为 true。切勿直接启动原主库旧数据目录。 |

运维核对可在各自角色授权范围内执行以下只读查询。

```sql
SELECT current_setting('cluster_name'), pg_is_in_recovery();
SELECT application_name, state, sync_state, flush_lsn, replay_lsn FROM pg_stat_replication;
SELECT pg_last_wal_receive_lsn(), pg_last_wal_replay_lsn();
```

另见 PostgreSQL 官方的[故障切换](https://www.postgresql.org/docs/17/warm-standby-failover.html)与[同步复制](https://www.postgresql.org/docs/17/warm-standby.html#SYNCHRONOUS-REPLICATION)说明。
