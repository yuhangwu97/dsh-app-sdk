# 三台物理机上的 PostgreSQL 自动仲裁

配置参考 PostgreSQL 17、Patroni 4.1.6 和 etcd 3.6.5。本目录模板面向新建空集群，尚未在三台物理机上验收。存量数据库另做备份恢复、迁移与回滚评审。不要把原数据目录指给新集群。

## 节点与身份

每个故障域部署一台 Linux 主机，分别命名为 `ha_a`、`ha_b`、`ha_c`。每台运行一个 etcd 投票成员、一个 Patroni 和一个 PostgreSQL 实例。分开电源和交换链路，etcd 与 PostgreSQL 各用独立持久磁盘。先核对主机身份、时钟、网络往返延迟、异机备份与带外控制通道。仅由 Patroni 启停 PostgreSQL，禁止系统服务另行拉起旧主库。

用受控的配置管理系统逐机渲染 [etcd](etcd.yml.example) 和 [Patroni](patroni.yml.example) 模板。服务不会自动替换占位符。

| 占位符 | 填写方法 |
| --- | --- |
| `__A__`、`__B__`、`__C__` | 三台主机各自的固定私网 IPv4，三份配置顺序一致。 |
| `__NODE__`、`__IP__` | 本机节点名与对应 IPv4。Patroni 名称、`dsh.ha_node` 和 SDK 节点映射一致。 |
| `__WATCHDOG__` | 本机已核准的编号硬件设备，如 `watchdog0`。不含目录，不使用 `/dev/watchdog` 别名。 |
| `__UNIQUE_CLUSTER_TOKEN__` | 此次初始化独有的随机集群标识，三机一致。 |
| `__APP_DB__`、`__APP_CIDR__`、`__OPS_CIDR__` | 应用数据库名、获准的应用来源网段和运维网段。多网段逐条列入。 |
| `__DCS_USER__`、`__DCS_PASSWORD__` | 本机 Patroni 专属 etcd 账号和口令，逐机独立。 |
| `__PG_ADMIN_PASSWORD__`、`__PG_REPL_PASSWORD__`、`__PG_REWIND_PASSWORD__`、`__REST_PASSWORD__` | 各用途独立生成，同用途在三机一致。 |

- 用密钥管理器为每个用途分别生成至少 32 个随机字节的十六进制值。禁止把密码放入命令行、日志或代码库。渲染前设置 `umask 077`，配置和私钥归服务用户所有，权限 0600。确认没有未替换的占位符。按发行版核对二进制目录、套接字目录及服务账号写权限。
- 按模板路径分别签发节点证书。CA 证书启用关键扩展 `basicConstraints=critical,CA:TRUE` 及 `keyUsage=critical,keyCertSign,cRLSign`。服务端证书的 IP SAN 覆盖实际连接地址。SDK 通过域名连接时还要配置相应的 DNS SAN。etcd peer 使用独立 CA，证书同时允许服务端和客户端用途。etcd 客户端、Patroni REST 客户端、运维及 SDK 各用独立私钥和符合角色的证书。REST 的 `ctl` 部分也供 Patroni 节点间探活使用。PostgreSQL 客户端必须校验服务端证书及主机身份。
- 本次 etcd 3.6.5 联调中，启用 RBAC 后 gRPC 网关拒绝带 CN 的客户端证书。**仅对通过网关的 Patroni 与 SDK 客户端证书省略 CN**，改用 OU、SAN 和 `clientAuth`，另配用户名和口令。服务端、peer 及 `etcdctl` 管理证书分别按其用途配置。
- 防火墙仅允许三成员间访问 2380，仅向 Patroni、SDK 及获权运维开放 2379。8008 仅限成员和运维。5432 按复制、回卷和应用白名单开放。保留本地 postgres 用户的 Unix 套接字管理路径。
- 三台机器都需配置受支持的硬件看门狗，由 Patroni 独占。模板要求 40 秒租约、20 秒看门狗超时，按实测平台延迟核实驱动和重置能力。上线前在维护窗口验证带外断电隔离（STONITH）及其执行回执。模板不包含厂商电源管理指令。硬件不可用或重置时限不满足时暂停上线。参见 [Patroni 看门狗](https://patroni.readthedocs.io/en/latest/watchdog.html)。

## 硬件隔离与只读预检

本模板面向使用 systemd、Python 3.11+ 和 Linux [看门狗 sysfs 接口](https://www.kernel.org/doc/Documentation/ABI/testing/sysfs-class-watchdog)的物理机。主机预检和升主钩子只使用本机元数据与只读配置，不打开设备、不发电源命令、不请求网络。仅独立管理站显式调用 `live-on` 或 `live-off` 时发起一次带外读请求。只要核验失败，命令就以非零状态退出。首次引导前先完成以下步骤。

1. 由设备管理方实地核对三台物理机、电源故障域、上联交换链路、独立管理网络和 BMC 机箱映射。按 [physical.json.example](physical.json.example) 填写一份三机清单，三台主机与带外管理工作站使用同一受控版本。清单不得存放凭据。各字段的来源见下表。
2. 将清单部署为 `/etc/dsh-ha/physical.json`，目录和文件归 root 所有，组只允许运行身份读取，目录 0750、文件 0640，禁止软链接。将 [hardware_guard.py](hardware_guard.py) 部署到 `/usr/local/libexec/dsh-ha/hardware_guard.py`，脚本和上级目录仅 root 可写。运行身份为 postgres，管理站使用自己的只读组。
3. 以 root 在各主机运行下方 `chassis`，核对本机身份及 DMI。由设备管理员为 postgres 精确授予指定设备的写权限。排除系统管理器、固件或其他守护进程同时接管同一设备。按每台主机的渲染值，将 [启动前检查](patroni-guard.conf.example) 安装到实际 Patroni 服务的 systemd drop-in 目录，核对生效单元、运行用户和设备权限。若该单元已配置其他检查或隔离钩子，先合并并保留原有保护。
4. 在 Patroni 尚未启动时以 postgres 执行 `startup`。检查设备号、驱动、标识、未启用状态、可设置超时、支持关闭、`nowayout=0` 并拒绝仅报警设备。设备必须提供 `options`、`state`、`timeout`、`identity`、`nowayout` 和可解析的 `device/driver`。缺少接口、虚拟化检测不确定、设备为软件模拟或与清单不符时保持停用。不要用打开设备的方式探测可用性。
5. 对照实际渲染文件确认 `watchdog.mode=required`、默认 Linux 驱动、`safety_margin=-1`，设备路径和节点名与启动前检查相同。`postgresql.pre_promote` 由 Patroni 直接执行，不经 shell 包装。在 [Patroni 4.1.6 的提升顺序](https://github.com/patroni/patroni/blob/v4.1.6/patroni/ha.py#L1080-L1136) 中，激活看门狗后再执行[升主前检查](https://github.com/patroni/patroni/blob/v4.1.6/patroni/postgresql/__init__.py#L1210-L1222)。检查要求设备已启用、实际超时为 20 秒，且调用进程持有该设备。若服务沙箱不允许读取父进程文件描述符元数据，检查会拒绝提升。首次创建主库和重启已有主库不能只依赖该钩子，须在开流量前核对实际启用状态、超时、Patroni 日志及 DCS 生效配置。变更 TTL 或驱动需重新审核此配置与硬件时限。

| 字段 | 采集方式 |
| --- | --- |
| `address`、`bmc`、`systemPath` | 分别填业务侧节点 IPv4、带外管理 IPv4 和该机的 Redfish 路径，如 `/redfish/v1/Systems/1`。六个地址不得复用。 |
| `power`、`uplink` | 分别使用电源与上联故障域的唯一小写资产标识。三份不同字符串无法证明线路独立，需核对实际接线和上游共用设备。 |
| `machineSha256`、`uuid` | 前者为去除首尾空白后 `/etc/machine-id` 的 SHA-256 小写十六进制值，后者为 `/sys/class/dmi/id/product_uuid`。两者都必须逐机唯一。清单仅限内部运维使用。 |
| `watchdog`、`driver`、`identity` | 设备名与 `__WATCHDOG__` 相同。驱动取该设备 sysfs 下 `device/driver` 链接目标末段，标识取 `identity` 原文。先按硬件手册及固件配置核实具备整机复位能力，再填写。 |

```sh
# 仅在对应物理机上，用已核实的 NODE、IP 和 WATCHDOG 渲染值
guard=/usr/local/libexec/dsh-ha/hardware_guard.py
/usr/bin/python3 -I -B "$guard" chassis "$NODE" --address "$IP"
# 切换到 postgres 身份，确认 Patroni 尚未运行后执行
/usr/bin/python3 -I -B "$guard" startup "$NODE" --address "$IP" --device "/dev/$WATCHDOG"
```

### 带外复核

**管理站直接读取。** 在获权独立管理工作站将管理网专用 CA 证书安装到 `/etc/dsh-ha/bmc-ca.pem`，归 root 所有，禁止软链接及组或其他用户写入。先核对目标资产及维护范围。只读身份的短时 [Redfish 会话令牌](https://redfish.dmtf.org/schemas/DSP0266_1.15.1.html) 经标准输入传入，令牌一行，以 EOF 结束。使用密钥管理器管道或已授权的私有文件，限制文件权限为 0600。不要通过参数、环境值或交互终端直接传令牌。

`live-on` 只核验已开机，`live-off` 只核验已关机。分别在演练前和获批断电之后运行，两个命令均不控制电源。

```sh
guard=/usr/local/libexec/dsh-ha/hardware_guard.py
/usr/bin/python3 -I -B "$guard" live-on "$NODE" --address "$BMC_IP" < "$PRIVATE_TOKEN_FILE"
/usr/bin/python3 -I -B "$guard" live-off "$NODE" --address "$BMC_IP" < "$PRIVATE_TOKEN_FILE"
```

仅当 `--address` 与该节点清单的 BMC IPv4 一致，才直连该地址的 HTTPS 443，验证专用 CA 和 IP SAN，再发送单次带 `X-Auth-Token` 的 GET。路径固定取该节点的 `systemPath`。不经过代理，不重定向或重试。拒绝非 200、含 Location、非法 JSON、超出 1 MiB、机箱身份或电源状态不符的响应。只读权限由管理面授予并限制。

成功记录含节点、收到响应的 UTC 时间 `observedAt`、请求耗时 `elapsedMs`、回执摘要 `responseSha256`、身份匹配结果和电源状态。工具不记录令牌、响应头或原文。核对独立采集时间及 BMC 事件流水。请求耗时不代表故障恢复耗时。所有带外读回均独立于升主授权，禁止把它们接入 `pre_promote` 作为放行凭据。

**已有回执离线核对。** 在独立管理工作站用获权只读客户端校验 BMC 证书和目标地址，现场读取对应 [Redfish ComputerSystem](https://github.com/DMTF/Redfish-Publications/blob/main/csdl/ComputerSystem_v1.xml) 的 GET 响应。初验时用 `expect-on`。在获批的断电演练或隔离操作后重新读取，用 `expect-off`。保留请求目标、独立采集时间、操作单号、BMC 事件流水和原始回执，排除缓存及过期记录。以下两个命令分别在对应阶段使用。

```sh
guard=/usr/local/libexec/dsh-ha/hardware_guard.py
/usr/bin/python3 -I -B "$guard" expect-on "$NODE" --address "$BMC_IP" < "$BEFORE_JSON"
/usr/bin/python3 -I -B "$guard" expect-off "$NODE" --address "$BMC_IP" < "$AFTER_JSON"
```

离线模式比较声明的 BMC 地址、`@odata.id`、`UUID` 和 `PowerState`，`checkedAt` 为校验时间。它无法验证采集链路或证据新鲜度，也不会据此授予主锁。硬件看门狗复位可能立即重新上电，须另核对复位原因、前后启动标识、旧主失写时间和重新加入时的只读角色。断电隔离还须排除自动上电。设备状态不明、无法确认旧主失写或旧主仍有旁路写入口时，保持业务关闭。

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

3. 确认角色、账户和权限生效后再开放必要的业务来源。由三机已配置启动前检查的服务单元以 postgres 用户分别运行 `patroni /etc/patroni/dshha.yml`。检查 `patronictl -c /etc/patroni/dshha.yml list dshha` 和 `show-config dshha`，应有一个主库、一个同步备库和一个普通备库。首次引导后修改动态设置须经授权使用 `patronictl edit-config`，修改本地 `bootstrap.dcs` 不会更新现有集群。参见 [Patroni 配置](https://patroni.readthedocs.io/en/latest/yaml_configuration.html)。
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

### 恢复时间与数据丢失核对

- 先记录目标值。每次演练单独记故障真实生效时刻、最后成功、首次失败、旧主失写、升主、同步回放恢复、Go 与 Python 首次成功提交及跨端查回。使用同一观察端的单调时钟计算耗时，同时留 UTC 和各端时钟偏差。人工操作或轮询存在间隔时，把首次成功耗时标为观测上界，列出间隔。计划回切单列。
- 业务 RTO 按故障生效到原业务入口恢复提交并由另一端读到持久结果的时间报告，分列计量、审批、外部写入与回执。所有必需路径恢复用最晚一个时间点。单独报告数据库提升耗时。仅有健康检查、响应受理或只读查询时，业务写入恢复时间仍待确认。
- RPO 核对使用故障前已确认清单与恢复后的逐单数据。用同一业务号分别比对审批决定、模型供应商请求号及用量、外部幂等键、实际写入次数和回执摘要。保留时间线、可比的 WAL 位点及外部时间记录。全部已确认记录都能逐笔查回才报告该样本的已确认数据丢失为 0，并列出样本量和最后一次确认距故障的间隔。若存在缺口，列明缺失原号和最后连续可恢复点距故障的时间。未确认的在途操作单列，先查供应商或外部系统，不能只据本库记录判定丢失或直接重发。

## 故障恢复与计划回切

- 使用三机固定私网地址作为各成员的 `restapi.connect_address`，服务端证书应包含对应的 IP SAN。若计划回切报 412 且日志显示候选节点 TLS 握手失败，先核对 DCS 发布的管理地址、候选节点证书、节点间实际解析结果及可达性。部分网络在成员退出期间会把失效域名解析到代理地址，长驻进程可能仍保有旧结果。重新加载正确配置，确认唯一主库、同步状态及回放位点后再发起新请求。禁止关闭证书校验或直接强制提升。

- 失去多数派时暂停业务写入，保留原单号。先恢复仲裁，禁止强行新建单成员集群、关闭严格同步或绕过 Patroni 执行提升。若旧主库状态不明，由具备隔离权限的人员在独立管理面核实断电或执行隔离，记录节点、时间和结果，再开放业务流量。
- 旧主恢复前保留旧盘和 WAL。由 Patroni 判断是否能执行 `pg_rewind` 并以备库身份追平。回卷失败时保持隔离，核实备份后批准重建。检查时间线、同步状态、回放位置和旧主库只读状态。参见 [PostgreSQL 回卷要求](https://www.postgresql.org/docs/17/app-pgrewind.html)。
- 回切需维护窗口及明确批准。先核对目标已成为健康的同步备库，再从运维端运行下列命令。若目标仍是普通备库，先等待或按获准计划调整同步候选，禁止强推。保留交互确认。随后核对新一代授权、唯一主库及同步备库，并让 Go、Python 按原单交叉回读和续办，记录外部写入次数及账本金额。

```sh
patronictl -c /etc/patroni/dshha.yml list dshha
patronictl -c /etc/patroni/dshha.yml switchover dshha --leader "$CURRENT_PRIMARY" --candidate "$RETURN_TARGET"
patronictl -c /etc/patroni/dshha.yml list dshha
```
