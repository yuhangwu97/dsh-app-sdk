# PostgreSQL 主从切换与旧主库隔离

`postgresHaPool` 将检查点、归档派发和成本事务交给当前获准写入的 PostgreSQL 主库。适用范围是一个物理复制集、一个指定的同步备库、一个独立的权威选主系统。节点不可确定时暂停业务，优先保留已确认写入。

**责任边界**　运维控制面负责选主、隔离旧主库、提升备库和发布新路由。SDK 不持有数据库管理员权限，不能单独隔离主机。不要根据一次探活超时自动提升备库。

## 配置数据库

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

## 接入宿主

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

## 切换顺序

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
