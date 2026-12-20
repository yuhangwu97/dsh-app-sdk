# 三台物理机上的 PostgreSQL 自动仲裁

配置参考 PostgreSQL 17、Patroni 4.1.6 和 etcd 3.6.5。两个模板面向新建空集群，尚未在三台物理机上验收。存量数据库另做备份恢复、迁移与回滚评审。不要把原数据目录指给新集群。

## 节点与身份

每个故障域部署一台 Linux 主机，分别命名为 `ha_a`、`ha_b`、`ha_c`。每台运行一个 etcd 投票成员、一个 Patroni 和一个 PostgreSQL 实例。分开电源和交换链路，etcd 与 PostgreSQL 各用独立持久磁盘。先核对主机身份、时钟、网络往返延迟、异机备份与带外控制通道。仅由 Patroni 启停 PostgreSQL，禁止系统服务另行拉起旧主库。

用受控的配置管理系统逐机渲染 [etcd](etcd.yml.example) 和 [Patroni](patroni.yml.example) 模板。服务不会自动替换占位符。

| 占位符 | 填写方法 |
| --- | --- |
| `__A__`、`__B__`、`__C__` | 三台主机各自的固定私网 IPv4，三份配置顺序一致。 |
| `__NODE__`、`__IP__` | 本机节点名与对应 IPv4。Patroni 名称、`dsh.ha_node` 和 SDK 节点映射一致。 |
| `__UNIQUE_CLUSTER_TOKEN__` | 此次初始化独有的随机集群标识，三机一致。 |
| `__APP_DB__`、`__APP_CIDR__`、`__OPS_CIDR__` | 应用数据库名、获准的应用来源网段和运维网段。多网段逐条列入。 |
| `__DCS_USER__`、`__DCS_PASSWORD__` | 本机 Patroni 专属 etcd 账号和口令，逐机独立。 |
| `__PG_ADMIN_PASSWORD__`、`__PG_REPL_PASSWORD__`、`__PG_REWIND_PASSWORD__`、`__REST_PASSWORD__` | 各用途独立生成，同用途在三机一致。 |

- 用密钥管理器为每个用途分别生成至少 32 个随机字节的十六进制值。禁止把密码放入命令行、日志或代码库。渲染前设置 `umask 077`，配置和私钥归服务用户所有，权限 0600。确认没有未替换的占位符。按发行版核对二进制目录、套接字目录及服务账号写权限。
- 按模板路径分别签发节点证书。CA 证书启用关键扩展 `basicConstraints=critical,CA:TRUE` 及 `keyUsage=critical,keyCertSign,cRLSign`。服务端证书的 IP SAN 覆盖实际连接地址。SDK 通过域名连接时还要配置相应的 DNS SAN。etcd peer 使用独立 CA，证书同时允许服务端和客户端用途。etcd 客户端、Patroni REST 客户端、运维及 SDK 各用独立私钥和符合角色的证书。REST 的 `ctl` 部分也供 Patroni 节点间探活使用。PostgreSQL 客户端必须校验服务端证书及主机身份。
- 本次 etcd 3.6.5 联调中，启用 RBAC 后 gRPC 网关拒绝带 CN 的客户端证书。**仅对通过网关的 Patroni 与 SDK 客户端证书省略 CN**，改用 OU、SAN 和 `clientAuth`，另配用户名和口令。服务端、peer 及 `etcdctl` 管理证书分别按其用途配置。
- 防火墙仅允许三成员间访问 2380，仅向 Patroni、SDK 及获权运维开放 2379。8008 仅限成员和运维。5432 按复制、回卷和应用白名单开放。保留本地 postgres 用户的 Unix 套接字管理路径。
- 三台机器都需配置受支持的硬件看门狗，由 Patroni 独占。模板要求 40 秒租约、20 秒看门狗超时，按实测平台延迟核实驱动和重置能力。上线前在维护窗口验证带外断电隔离（STONITH）及其执行回执。模板不包含厂商电源管理指令。硬件不可用或重置时限不满足时暂停上线。参见 [Patroni 看门狗](https://patroni.readthedocs.io/en/latest/watchdog.html)。

## 首次启动

1. 首装期间仅向管理机开放 etcd 客户端端口。三台以 etcd 专用用户运行 `etcd --config-file /etc/etcd/dshha.yml`。使用具备管理员客户端证书的 `etcdctl`，通过 `ETCDCTL_ENDPOINTS` 配置三个 HTTPS 地址，另设置 `ETCDCTL_CACERT`、`ETCDCTL_CERT`、`ETCDCTL_KEY`。核对 `etcdctl member list` 和 `etcdctl endpoint status --write-out=table`，应为同一集群的三个投票成员且只有一个 etcd 领导者。集群建成后的成员变更要按 [etcd 运维流程](https://etcd.io/docs/v3.6/op-guide/runtime-configuration/) 办理。
2. 依次执行以下交互命令，任一步失败时先停止并处理错误。创建账户并开启 [etcd 授权](https://etcd.io/docs/v3.6/op-guide/authentication/)。按提示从密钥管理器输入口令，用户名称与渲染值保持一致。HTTP 网关需使用独立的用户名和密码验证身份，不能仅凭客户端证书的 CN 区分写入与只读角色。

```sh
set -e
etcdctl user add root
etcdctl user grant-role root root
etcdctl role add patroni_dshha
etcdctl role grant-permission patroni_dshha readwrite /service/dshha/ --prefix
for user in patroni_a patroni_b patroni_c
do
  etcdctl user add "$user"
  etcdctl user grant-role "$user" patroni_dshha
done
etcdctl role add dsh_route
etcdctl role grant-permission dsh_route read /service/dshha/ --prefix
etcdctl user add dsh_route_reader
etcdctl user grant-role dsh_route_reader dsh_route
etcdctl auth enable
```

3. 确认角色、账户和权限生效后再开放必要的业务来源。以 postgres 用户在三机分别启动 `patroni /etc/patroni/dshha.yml`。检查 `patronictl -c /etc/patroni/dshha.yml list dshha` 和 `show-config dshha`，应有一个主库、一个同步备库和一个普通备库。首次引导后修改动态设置须经授权使用 `patronictl edit-config`，修改本地 `bootstrap.dcs` 不会更新现有集群。参见 [Patroni 配置](https://patroni.readthedocs.io/en/latest/yaml_configuration.html)。
4. 在主库按 [SDK 高可用接入](../../docs/postgres-ha.zh-CN.md) 部署基础表及守卫。核对 etcd 集群 ID、数据库系统标识和三个物理节点的映射，用原始十进制字符串固定两个标识。SDK 只持有 `dsh_route_reader` 和租户绑定的 `dshw` 权限。不得下发 etcd root、Patroni 管理、数据库管理员、复制、回卷或带外管理凭据。

## 上线前的三机验收

先记录主机和带外管理身份、节点映射、维护窗口、恢复责任人、备份位置和回滚条件。用两处独立业务入口运行 [Go 与 Python 归档示例](../../docs/artifact-registry.md#postgresql-跨节点归档)。在每次切换前留一张待填表单，保存原编号、表单、历史回执与账本摘要。记录故障发生、旧主失写、新主提升、同步恢复和首次成功办理五个时间点。提升完成后仍可能短时没有合格同步备库。

| 演练 | 放行条件 |
| --- | --- |
| 停一个 etcd 投票成员 | 其余两成员选出领导者，业务可继续，数据库主锁仍唯一。 |
| 失去多数派 | 两端都不能继续写。恢复原集群后查回原单，确认没有重复派发。 |
| 将旧主、一个 etcd 成员和一个业务入口隔在少数派 | 保留少数派内部连通，确认其无法通过备用路由联系多数派。少数派请求失败，旧主只读或停机。多数派只在新主与同步备库都就绪后办理。交换 Go、Python 两端的入口再核对。 |
| 主机断电与进程卡死 | 分开演练，带外确认隔离生效，核对硬件看门狗重置事件及旧写入者失效时间。无法证实只有一个写入者时保持业务暂停。 |
| 旧主回归与回切 | 确认三机数据、时间线和回放位置，按下节操作。用另一种语言续办原单，核对原申请、派发次数、模型用量和回执。 |

保留命令结果、集群历史、实际 WAL 水位以及业务读回记录。容器联调只能验证软件行为，不能替代跨交换机分区和硬件复位验收。

## 故障恢复与计划回切

- 失去多数派时暂停业务写入，保留原单号。先恢复仲裁，禁止强行新建单成员集群、关闭严格同步或绕过 Patroni 执行提升。若旧主库状态不明，由具备隔离权限的人员在独立管理面核实断电或执行隔离，记录节点、时间和结果，再开放业务流量。
- 旧主恢复前保留旧盘和 WAL。由 Patroni 判断是否能执行 `pg_rewind` 并以备库身份追平。回卷失败时保持隔离，核实备份后批准重建。检查时间线、同步状态、回放位置和旧主库只读状态。参见 [PostgreSQL 回卷要求](https://www.postgresql.org/docs/17/app-pgrewind.html)。
- 回切需维护窗口及明确批准。先核对目标已成为健康的同步备库，再从运维端运行下列命令。若目标仍是普通备库，先等待或按获准计划调整同步候选，禁止强推。保留交互确认。随后核对新一代授权、唯一主库及同步备库，并让 Go、Python 按原单交叉回读和续办，记录外部写入次数及账本金额。

```sh
patronictl -c /etc/patroni/dshha.yml list dshha
patronictl -c /etc/patroni/dshha.yml switchover dshha --leader "$CURRENT_PRIMARY" --candidate "$RETURN_TARGET"
patronictl -c /etc/patroni/dshha.yml list dshha
```
