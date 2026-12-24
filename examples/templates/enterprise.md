# 企业知识工作台 · Enterprise workbench

一个 Node.js 进程同时提供网页、企业知识检索和可选的 DeepSeek Harness Agent。默认仅在本机检索 `handbook.md`，不调用付费模型，不加载插件，不写入业务系统。

One Node.js process serves the UI and API. Start with local document search. Model calls, DSH plugins and the ticket connector are opt-in.

## 在线连接业务系统 · Visual connector setup

使用 Node.js `^24.22.3 || >=26.13.1`（DSH 0.3 引擎范围，Node 25 不支持；宿主模式支持 Node.js 22+）。交付包执行 `npm ci --ignore-scripts`，从源码生成且无锁文件的项目执行 `npm install --ignore-scripts`。只查询业务数据无需知识库或模型。

- **真实测试系统**　用 `npm run connectors` 打开本机向导，选择「在线设计 → 添加测试系统」。为各系统配置独立的 HTTPS 测试来源、凭据别名、只读令牌与授权连接器 ID。部署后在未保存的画布点「测试环境联调」，无需预填正式密钥。发现唯一可验证的新响应层级时，自动更正副本并严格复验。启用获权模型后可选择 AI 辅助处理 500、502、503，最多两次计费调用，核对回执后再应用到画布。
- **持续监测与灰度发布**　在已发布主连接器点「联调与灰度」。先选择核验员工、测试来源和样本，检查回归结果，再决定是否授权持续巡检与自动灰度。写入流程按最近最多五张原单及本地业务回执做离线回归。纯查询核对同一版本的运行结构。缺少历史、变更有歧义或回归不通过均不自动发布。灰度与全量观察期间可自动回滚，已完成的业务写入不受配置回滚影响。
- **测试写入与清理**　向导中为查询和写入使用独立测试账号。创建与清理别名同时授权一对操作，例如 `create_ticket,cancel_ticket`。有人值守时先确认主应用及所有子应用已授予测试成员。选择保存后的主草稿或在线版，点「测试写入与清理」，核对范围后提交。每阶段只创建一条，独立查回回执后逆序删除。回执暂缺时可授权后台只按原号补查并清理。通过「测试写入记录」核对实际结果。此操作在企业测试系统产生真实写入。
- **契约修复**　测试联调可识别唯一的同层字段大小写与分隔符变化，如 `displayName` 改成 `display_name`。输出别名保持不变。可在当前画布授权模型判断是否复验，复验通过才自动回填。模型看不到字段名、路径、数据及凭据。后台监测按已验证的规则运行，不自动调用模型。
- **多入口灰度**　先由同一管理员给每个入口配置持续监测，再在「整组发布」选 2 至 6 个独立入口。核对各自历史、统一灰度比例和每个入口的样本阈值。每个入口均达标并无在途审批后才整组切换。灰度或全量观察期间有入口发生可回滚故障时撤回整组，已经完成的业务写入仍保留。
- **测试凭据维护**　新安装把凭据放在私有目录 `.studio/staging/credentials.json`，只读挂载这个子目录。用「管理已有资源」更换同一别名的令牌或停用凭据，下次解析时生效。新增授权或旧部署迁移需更新宿主配置。业务配置在工作台核验后直接发布，不必重启。
- **首次接入跨系统写入**　在空白演示租户打开「连接器市场 → 从文档生成 → 载入跨系统写入示例」，同时读取三份查询和两份写入文档。点「填入多阶段示例 → 按需求编排」。也可以把需求中的撤销步骤简写为“失败时自动补偿”。核对四项写入与撤销、两个回执接口，确认业务规则后进入设计器。
- **沙箱与发布**　点「流程沙箱」，查看合成数据演练。模拟第 1 步响应改为 `result`、第 3 步改为 `data.items`，查看副本修复与复验。沙箱不会访问业务系统。真实服务要配置许可地址、凭据和授权，提供可查回的幂等回执。保存后在主草稿点「核验并发布整组」，用获权成员核验 GET，核对并确认发布选项。审批流程内的专用写操作不能单独调用。
- **接口变更**　可在 GET 设计器显式开启响应层级自动适配。唯一的新层级通过原有字段与归属校验后，在当次运行采用并记录。已发布连接器可用「核对新版文档」查看差异。核对后将修复带入草稿，核验并在线发布。授权或写入契约变化需人工确认。详见[连接器指南](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/http-actions.zh-CN.md)。
- **多文档生成流程**　运行 `npm run studio`，用演示管理员打开「连接器市场 → 从文档生成 → 载入多文档示例」。也可同时上传[客户](config-examples/crm-api.md)、[权益](config-examples/benefits-api.md)、[工单](config-examples/tickets-api-brief.md)三份资料。选择 `/priority`，核对客户和权益并行、工单列表汇合、逐条取详情。第三份文件的响应数组为空，请核对从字段说明恢复的列。
- **按业务需求生成审批流程**　在多文档示例中点击「填入示例需求 → 按需求编排」。核对未关闭的状态码、处理前 10 条、单条服务异常跳过及工单升级审批。点击「确认规则 → 在设计器中核对」。也可使用「模板市场 → 工单升级审批」。本例只记录审批决定。要在批准后调用写接口，请按下节准备动作及回执。
- **审批后写入和失败补偿**　如需复用独立写应用，请在另一空白演示租户的「连接器市场 → 准备审批续跑示例」确认创建并发布四个演示操作。载入多文档示例，点击「填入审批续跑示例 → 按需求编排」。核对 `title → 创建工单.title` 及 `成功回执.id → 撤销工单.id`，勾选确认并进入设计器。调试或完整核验只读。发布后由员工确认提交，管理员在「审批收件箱」核对每条参数并确认写入。每批最多 10 条，明确失败时逆序补偿已完成的记录。回执不明时由原管理员使用「核对并继续」，不得换号补发。
- **跨系统多阶段示例**　准备好四个演示操作后，打开「从文档生成 → 载入多文档示例 → 填入多阶段示例 → 按需求编排」。核对两级审批、工单创建回执传给任务系统、逆序撤销以及自动恢复。确认规则后进入设计器，可说「关闭自动恢复」或「改为两级审批」。保存、核验并发布后，员工提交申请，先用「审批员演示」通过初审，再用「管理员演示」终审。两条记录各执行两个阶段，预期 4 笔操作完成。演示数据仅保存在内存。
- **后台恢复**　实际接入时选择「中断恢复」中的自动选项，使用持久化检查点及稳定的管理密钥。企业模板启动后台任务后会查原单，最多自动恢复 5 次。应用或审批权限失效、恢复耗尽时，请在「审批收件箱」核对并处理。旧配置仍由原审批管理员手动继续。
- **调试修复与重试**　在「逐节点调试 → 自动调试全流程」设置 2–4 轮，选本地规则或获权模型。修复仅在草稿副本中进行，自动复验后需确认应用和保存。逐节点调试可预览修复建议。授权模型仅从已生成的安全候选选择，确认后可在设计器「保存并复验」。可对话输入「第4步异常重试 2 次」。仅 GET 的 500、502、503 可重试，写入不自动重发。生产环境需要先配置已发布的独立写入与补偿应用及可信回执。
- **业务规则和提审**　输入「第4步最多处理 2 条」，预览并应用，撤销并应用可恢复 10 条。单步调试与核验不会提审。保持 10 条上限并发布后，员工勾选同意才会提交 T1、T3。管理员或审批员在审批收件箱处理，员工按原号查进度。若有单条 500、502 或 503 被跳过，返回部分结果且不提审。修改配置并重新发布，无需重启服务。
- **修改、调试和发布**　在设计器展开「对话式修改」，输入「第4步只返回 title 和 channel」，预览并应用。保存草稿，点击「逐节点调试」。用成员 `yan` 调试第 2 步只查权益，调试第 3 步同时查客户和权益，再汇合。点击「核验完整流程」，空输入，确认立即发布并创建查询应用。员工打开 `customer_care` 可看到三条记录。将详情路径末尾 `priority` 改成 `standard` 后重新核验发布，刷新员工端即可切到普通通道。
- **上传 Word 或 PDF**　运行 `npm run studio`，在「连接器市场 → 从文档生成」选择 [示例 Word](config-examples/cross-system.docx)、[文字型 PDF](config-examples/cross-system.pdf) 或[文字版](config-examples/cross-system.md)。选择最后一步，核对客户系统的 Bearer、工单系统的 X-API-Key 及两条连线。用 `yan` 空输入核验，勾选「核验通过后立即发布」和「同时创建并发布查询应用」。在「调用 API」查看使用示例。改动配置后再次核验发布，无需重启服务。
- **粘贴文档网址或使用 AI**　真实环境首次运行 `npm run connectors`，分开填写业务和文档许可来源。允许匿名读取已授权的 HTTPS 静态文档。Word 与 PDF 由当前 Studio 提取文字，扫描件需先做文字识别。对非标准说明可选择「AI 识别非标准文档」，预览并授权发送路径模板和字段线索，AI 辅助编排另行确认。输入前移除机密和个人信息。
- **从文档生成**　运行 `npm run studio`，在「连接器市场 → 从文档生成」上传 `config-examples/oauth-tickets.openapi.json`、`config-examples/tickets.postman_collection.json` 或粘贴 `config-examples/tickets-api.md`。选择最后的工单详情，检查客户编号与工单编号两处绑定。在设计器确认 OAuth 路径和权限，演示 Client ID 填 `studio-demo`，用成员 `yan` 和空筛选核验。只读流程可勾选核验通过后立即发布并同步正式应用。单一新应用可在核验时同时创建发布。演示只用本地推断，正式模型须在已发布应用下授权，确认发送内容后才会调用。参见[生成和核验说明](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/http-actions.zh-CN.md)。
- **生成写操作**　导入 `config-examples/create-ticket.openapi.yaml`，核对 X-API-Key、工单标题和回执路径。保存草稿后可用成员 `yan` 与标题「打印机维修」核验。写入核验不提交业务申请。发布后仍需逐笔审批。
- **先体验**　运行 `npm run studio`，用演示管理员打开「连接器市场 → OpenAPI 查询」，载入列表示例。将 `status` 改名为 `progress`，勾选 `priority` 和 `customer.name`，每页 3 条。生成样例并预览。演示仅用合成数据。
- **配置 HTTP 接口**　「连接器市场 → 模板市场」提供十四个可编辑的业务模板、企业私有模板和 DSH 插件目录。试用「工单分级处理」，查看客户、工单列表和按优先级选择的详情接口。可在「企业认证」管理访问方式。「新建 HTTP 连接器」可导入 `config-examples/oauth-tickets.openapi.json`，识别 OAuth2 客户端凭据和多步查询。首次运行 `npm run connectors` 可以只填可信业务来源、选择在线设计，部署后再填写凭据。创建并发布独立业务应用后，在卡片的「调用 API」查看表单、运行及原申请查单示例。写操作必须满足[幂等和回执契约](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/http-actions.zh-CN.md)。
- **首次部署**　用 `npm run connectors` 打开本机向导，配置身份、员工和可用的应用 ID。可预先列出业务系统 HTTPS 来源。导入接口文档，或手动填写 GET 路径、查询参数和脱敏响应生成结构。核对归属字段，设置只读凭据和授权单号。确认业务核验会发起真实请求。确认宿主、数据库和备份后运行 `npm run deploy`。
- **日常修改**　到「连接器市场」编辑已接入的 OpenAPI 连接器，选择凭据、权限和字段，可按部门与角色取交集。草稿核验返回执行统计。核对差异，选择发布并明确同步批准和切换现有应用。也可分步批准，受影响版本会下线，重新发布后才可用。首次发布后点击「创建查询应用」并在发布中心发布给员工。应用执行权限须由宿主另行授予。
- **回滚与停用**　回滚使用前一版凭据和配置，先核对是否有效。在线发布后以在线配置为准，本机向导修改部署文件不会覆盖已在线托管的版本。在线更改不需要重启服务。更新许可来源、身份服务及宿主应用准入需修改部署配置。

「OpenAPI 查询」支持 OpenAPI 3.0／3.1 的单条和列表 GET，单个动态筛选值，页码或偏移量分页，最多 50 条和 16 个标量字段。令牌由服务端注入。导出的映射草稿不含固定值、凭据和授权名单，请按内部资料保管。

Use `npm run studio` to try the in-memory ticket examples. Use `npm run connectors` for initial setup and approved HTTPS origins. Then edit, probe, publish and roll back online from **连接器市场**. Existing app drafts stay separate. For full instructions see the [connector guide](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/connector-market.md).

## 用向导创建企业应用 · Visual setup

使用 Node.js `^24.22.3 || >=26.13.1`（DSH 0.3 引擎范围，Node 25 不支持；宿主模式支持 Node.js 22+）。在全新的企业项目中先安装依赖。交付包带锁文件，运行 `npm ci --ignore-scripts`。从源码新生成的目录可用 `npm install --ignore-scripts`。然后运行 **`npm run configure`**，打开终端中的本机链接。链接 15 分钟内有效，请勿分享。保存后向导自动关闭。

1. 选本机私有模式，或为企业生产模式填写两个 HTTPS 域名、OIDC 配置、管理员和首位员工的身份映射。企业首次初始化会创建这两个成员。每个部署只服务一个租户。
2. 选择 Dify 整库，或 RAGFlow 整库、指定文档。填写 HTTPS 根地址、知识库 ID 和只读密钥。新来源只绑定所选应用和员工。按需核验命中、拒绝和引用重查。
3. 选择模型协议和模型 ID，按合同填每百万 Token 的人民币费率。可设置账期总额、每次预占及应用限额。向导按元输入，服务端保存为百万分之一元。
4. 可选本人订单、报销或上述 OpenAPI 查询，填写只读凭据与获准单号。OpenAPI 支持离线样例预览。点「核验单条或列表首页」并确认后会向所填业务地址发送凭据和首个单号。核对摘要后保存。保存不调用模型，不发布应用。
5. 确认 Docker Compose 目标环境和数据库后运行 `npm run deploy`。用管理员身份在「应用市场」安装「制度问答」，填写上面相同的应用 ID，在安装窗口选择知识来源和模型路由。可选查询须先在「连接器市场」批准，再到「Agent 编排」的「附加查询」选用。核对发布中心的检查项，手动发布并用员工身份验证。正式提问可能产生费用。

再次运行向导可为已映射的员工追加新来源和授权，复用可用路由。追加前会备份原配置，变更后需重新部署。资源凭据和读取授权可在「管理已有资源」处理，账期变更请按下方运维说明处理。请将 `.studio/` 及其中的 `sessions.previous-*.json` 备份视作密钥文件保护。传统 `setup` 创建的本机演示实例保留原样，接入真实资源请使用全新目录。

Run `npm run configure` **before** `setup` or `deploy` for a fresh project. Open the private loopback link, review the identity, knowledge, pricing and optional read-only connector settings, then save. After deployment, install the policy template with the configured app ID, source and model. Review grants and publish explicitly. Keep the entire `.studio/` directory private, including backups.

## DSH 运行时包 · DSH runtime package

本模板的 `package.json` 在 `optionalDependencies` 中声明 `@yuhangwu97/dsh-app-runtime-dsh`（当前 `0.13.0`，尚未发布）：DSH 插件、项目技能、任务规划（`DSH_TRUST_*`/`DSH_ENABLE_*`）需要它。启用前请与 SDK 一并安装：`npm install --ignore-scripts @yuhangwu97/dsh-app-runtime-dsh@0.13.0`（发布前可使用 `dsh-runtime/` 本地 tarball）。默认的本机知识检索/工作台（不设置 `DSH_LIVE_MODEL=1` 和 DSH 开关）不需要运行时包；缺少运行时包的 DSH 模式会以 `NOT_CONFIGURED` 失败并提示安装。核心不再自动安装 `@deepseek-ai/*` 依赖。

This template declares `@yuhangwu97/dsh-app-runtime-dsh` (`0.13.0`, not yet published) in `optionalDependencies`: DSH plugins, project skills and task planning (`DSH_TRUST_*`/`DSH_ENABLE_*`) require it. Install it beside the SDK before enabling DSH mode: `npm install --ignore-scripts @yuhangwu97/dsh-app-runtime-dsh@0.13.0` (or a local `dsh-runtime/` tarball before publication). The default local knowledge/workbench mode without DSH flags works without it; DSH mode without the package fails closed with `NOT_CONFIGURED` and an install hint. The core no longer installs the optional `@deepseek-ai/*` packages.

## 选择启动方式 · Choose a service

| 命令 | 用途 | 存储 |
| --- | --- | --- |
| `npm run connectors` | 可视化配置查询、测试写入凭据和管理资源 · Visual connector setup | 私有 `.studio/` 目录 |
| `npm run configure` | 在浏览器中配置身份、知识库、模型、预算和可选业务查询 · Local wizard | 私有 `.studio/` 目录 |
| `npm run studio` | 体验预置企业、应用市场、插件和多 Agent · Explore the demo | 内存，重启清空 |
| `npm run deploy` | 在本机启动 Docker 控制台与员工应用 · Deploy a local stack | PostgreSQL 数据卷 |
| `npm start` | 运行下方手册工作台 · Run the handbook workspace | 本机手册文件 |

只体验本机演示栈可直接执行 `npm run deploy`。希望手工维护配置时可先运行 `npm run setup`。本机私有模式的管理与员工凭据分别保存在 `.studio/sessions.json` 的 `console` 和 `app` 字段，切勿公开。运行 `npm run stop` 停止服务并保留数据。管理控制台与内存演示共用默认端口，请先停止演示或在向导里修改端口。[部署指南](https://yuhangwu97.github.io/dsh-app-sdk/docs/studio-deploy/)

For local Docker deployment, use `npm run deploy`. Run `npm run setup` first to choose production mode or change ports. Keep `.studio` private and use `npm run stop` to preserve the volume. [Production setup](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/studio-deploy/)

## 企业生产接入 · Production setup

若使用命令行 `npm run setup` 手动选择 `production`，请按[企业 SSO](https://yuhangwu97.github.io/dsh-app-sdk/docs/sso/) 填写 `.studio/sessions.json`，绑定首位管理员，配置员工和应用授权。业务系统需要调用应用时启用 [API Key](https://yuhangwu97.github.io/dsh-app-sdk/docs/api-keys/)。模型服务的凭据另行配置在 [模型网关](https://yuhangwu97.github.io/dsh-app-sdk/docs/model-gateway/) 的 `routes`。执行 `npm run deploy` 后在「模型与成本」选择模型。修改部署文件后重新部署，原浏览器会话失效。在线连接器版本在管理端直接发布。

Configure [OIDC](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/sso/), employee grants, [application API keys](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/api-keys/) and [provider routes](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/model-gateway/) in the protected `.studio/sessions.json`. Deploy and select the tenant model. Redeployment replaces the service and ends browser sessions.

## 直接接入已有知识库 · Dify and RAGFlow

在内存演示的应用市场安装「制度问答」，应用 ID 填 `policy`。在「Agent 编排」切换为受保护知识问答，选择员工制度样例并发布。在发布中心打开员工页，使用演示成员询问“差旅报销”，检查引用。演示只摘录本机资料。

手工配置示例使用 `npm run setup` 生成的私有 `.studio/sessions.json`。沿用已配置的身份映射、员工应用授权与模型路由。在顶层 `knowledgeSources` 数组中登记来源。下例的 `employee-17` 须是映射后的成员 ID，填入的每个读者都能阅读完整数据集。密钥仅保存在服务端。需要限制文档时，使用 RAGFlow 的文档授权方式。

```json
{
  "knowledgeSources": [{
    "ref": "staff-policy", "name": "员工制度", "revision": 1,
    "apps": ["policy"], "provider": "dify", "baseURL": "https://kb.example.org",
    "datasetId": "staff", "apiKey": "<read-only-key>",
    "scope": "dataset", "readers": ["employee-17"]
  }]
}
```

For RAGFlow, replace the provider, endpoint, dataset and key. For document-level grants, choose `"scope": "documents"` and replace `readers` with `"grants": [{"user":"employee-17","documents":["doc-1"]}]`. Use a trusted HTTPS root without an API version suffix. Confirm the default model is authorized to receive the retrieved passages. Increment `revision` after changing the source or policy, redeploy and republish. The designer preview is local. A published app uses the employee's permissions and can incur provider charges.

## 同时查制度和报销进度 · Policy answers and expense status

**本机演示**　运行 `npm run studio`，在「连接器市场」批准本机单据查询。按上节安装 `policy`，在受保护知识问答的「附加查询」选 `connector-demo`，发布并打开员工页。选演示成员，输入“差旅报销”，在专用单号框填 `A41`。查看回答、引用和单独显示的进度。留空则只查询知识。此演示使用内存数据，不会访问企业系统。

**手工配置**　先用 `npm run setup` 选择 `production`。保留生成的独立 `sharedSso.key` 和 `recovery`，补全两个 OIDC 客户端、成员映射及企业授权。参考 `config-examples/` 合并所需字段到私有的 `.studio/sessions.json`，不要整份覆盖。请在私有目录内替换占位值，勿把密钥写回样例。

- `dify.json` 与 `ragflow.json` 二选一。示例分别按整库和文档授权。上传、解析、分块和索引由上游负责。
- `claims.json` 提供模型、员工应用授权、可选财务查询和可选预算。模型与费率按合同填，预算单位为百万分之一元。没有财务接口时移除 `connectors`，没有预算策略时移除 `budget`。示例应用为 `policy`，成员为 `employee-17`。登录映射及工作台内的活跃成员也须使用该 ID。
- 订单接口使用 `GET /tenants/{tenant}/users/{user}/orders/{orderId}`。要求返回真实归属 `tenant`、`user` 和 `orderId`，以及 `status`、正整数 `revision`、`reference`。选择向导中的「本人订单状态」并按实际连接器 ID 批准，专用单号和回执不进入模型。
- 财务接口按 `GET /tenants/{tenant}/users/{user}/expenses/{expenseId}` 查询。要求返回实际归属 `tenant`、`user` 和 `expenseId`，以及 `status`、正整数 `revision`、`reference`。发布前先批准连接器，再在受保护节点选择 `connector-expense`。仅单号和服务端身份用于查单。模型仅读取员工问题和获权资料。
- 把 `access-cases.json` 复制到私有目录，用真实成员、拒绝对照成员、问题和原始文档 ID 替换示例。部署后可在授权运维终端针对当前挂载的配置执行下面的只读核验，它会调用知识平台。检查三项分别命中、明确拒绝及重查成功。上线前还需从员工页实测权限和实际费用。

```sh
docker compose --env-file .studio/config.env exec -T studio node serve-studio.mjs knowledge-access < .studio/access-cases.json
```

The sample files are configuration fragments. Keep the generated OIDC settings and independent keys, choose a knowledge source, then merge only the required fields from `claims.json`. Review rates and scopes before enabling a paid route. The optional expense ID goes in `lookupId`. The employee response keeps `businessReceipt` separate from the answer and citations.

## 异步处理申请 · Async requests

在 `npm run studio` 中发布「申请金额分流」为 `intake`。管理员从[任务队列](https://yuhangwu97.github.io/dsh-app-sdk/docs/queue/)为 `yan` 提交 `{"amount":1800}`，按请求号到[可观测性中心](https://yuhangwu97.github.io/dsh-app-sdk/docs/operations/)查看结果。接入真实制度和单据请参阅[文档导入](https://yuhangwu97.github.io/dsh-app-sdk/docs/library-import/)与[企业连接器](https://yuhangwu97.github.io/dsh-app-sdk/docs/connector-market/)。

Publish [amount routing](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/flow-controls/) as `intake` in Studio. Submit a [queued job](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/queue/) for `yan` with `{"amount":1800}`. Locate the request in the [observability center](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/operations/). Production workers need a shared workflow store and separate `queue.key` and `recovery` secrets.

## 知识与自动化 · Retrieval and automation

本机发布 ID 为 `summary` 的「会议纪要」。在员工页选「首层后暂停」，用原请求号、输入和凭据恢复。管理员创建定时任务，立即运行后到 Webhook 集成刷新回执。内存演示成员为 `yan`，本机 Docker 为 `employee`。生产部署按[配置指南](https://yuhangwu97.github.io/dsh-app-sdk/docs/studio-deploy/)设置 `vectors`、`recovery`、`schedules` 和 `webhooks`。

Use the [library](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/vectors/) to compare retrieval modes. Publish `summary`, [resume an employee run](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/recovery/), then [schedule it](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/schedules/) and match its request ID to a [signed receipt](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/webhooks/). Local notifications stay in-process. If embedding the host yourself, call `const stop = host.startWorkers()` and await `stop()` before shutdown.

## 启动 · Start

在生成目录使用 Node.js `^24.22.3 || >=26.13.1`（DSH 0.3 引擎范围，Node 25 不支持；宿主模式支持 Node.js 22+）。可直接从 npm 安装或升级 SDK（`npm install @yuhangwu97/dsh-app-sdk`），或在脚手架目录执行 `npm install --ignore-scripts`（如需离线安装，请保留附带的 `dsh-app-sdk-*.tgz`、核对 SHA-256 校验值及 `package-lock.json`）。使用密码管理器生成独立的 64 位十六进制随机令牌，保留它供页面登录。不要把模型密钥当作登录令牌。

Use Node.js `^24.22.3 || >=26.13.1`（DSH 0.3 引擎范围，Node 25 不支持；宿主模式支持 Node.js 22+） in the generated directory. Install or upgrade directly from npm (`npm install @yuhangwu97/dsh-app-sdk`), or run `npm install --ignore-scripts` inside the scaffolded directory (for offline installs, keep the bundled `dsh-app-sdk-*.tgz` archive with its SHA-256 checksum and lockfile). Generate a separate random 64-character hex token in a password manager. In Bash, paste it at the hidden prompt, then enter the same token in the workbench. Never enter the model key in the browser.

```bash
npm install --ignore-scripts
read -rs -p "Local workbench token: " DSH_SESSION_TOKEN
export DSH_SESSION_TOKEN
npm start
```

打开 `http://127.0.0.1:8787/`，输入同一个令牌，搜索 **报销** 或 **休假**。应看到 30 天内提交发票或提前 3 个工作日申请的示例条款。替换 `handbook.md` 后重启服务。端口占用时设置 `PORT` 并使用终端打印的地址。

Open [the local workbench](http://127.0.0.1:8787/) and search for **expenses** or **leave**. Expect the 30-day receipt deadline or the three-working-day leave rule. Replace `handbook.md` and restart to rebuild the in-memory index. Override `PORT` if necessary. Use the printed 127.0.0.1 origin.

## 发布一个应用 · Publish an app

安装依赖后执行 `npm run studio -- --port 18874 --app-port 18875`。管理端和员工应用使用不同来源，两个端口均只监听本机。

1. 打开 `http://127.0.0.1:18874/#market`，选择示例租户 A 管理员，安装「工单分流」。
2. 在画布上试运行「申请退款」和「查物流」，核对分支后发布。通过「发布中心」打开应用。
3. 点击「使用演示成员」，运行后在管理端刷新并查看审批收件箱。进入「企业与租户」调整配额或暂停业务。

4. 修改 Agent 的循环次数，保存草稿，在发布中心设置灰度。全量发布后，可从历史快照回滚。
5. 打开「模型与成本」，按应用查看本机模拟用量。切换到「本机简报」后，再从员工页运行并刷新。打开「组织目录」，按部门筛选成员。

[知识库](https://yuhangwu97.github.io/dsh-app-sdk/docs/library/) · [受信插件](https://yuhangwu97.github.io/dsh-app-sdk/docs/extensions/) · [私有模板分发](https://yuhangwu97.github.io/dsh-app-sdk/docs/exchange/) · [协作与回放](https://yuhangwu97.github.io/dsh-app-sdk/docs/runs/)

企业接入可从 [onboarding.mjs](onboarding.mjs) 开始。首次开户用 `onboard`，重启后用 `openEnterpriseHost` 复用 PostgreSQL 存储。按[开户指引](https://yuhangwu97.github.io/dsh-app-sdk/docs/onboarding/)提供已验证会话，再通过 [modelProvider](https://yuhangwu97.github.io/dsh-app-sdk/docs/model-center/) 注册受信模型。请在服务端保管凭据。

演示使用内存和提示词回显，无模型费用，重启清空。此演示与 `npm start` 启动的知识工作台独立。上线前根据[发布与租户指南](https://yuhangwu97.github.io/dsh-app-sdk/docs/publishing/)将 `studio-host.mjs` 的 `handler` 和 `publishedHandler` 分别挂载到管理与员工来源，并提供真实会话和持久化存储。

For production, start with [tenant provisioning](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/onboarding/) in `onboarding.mjs`. Configure [model providers](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/model-center/) in the server process. Save workflow changes as drafts to start a canary and use release history to roll back.

After installing dependencies, run `npm run studio -- --port 18874 --app-port 18875`. Install 工单分流 in the console, preview `申请退款`, publish and open the employee app. The local demo echoes prompts and resets on restart. Use [the publication guide](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/publishing/) to mount both handlers in `studio-host.mjs` with trusted sessions and persistent storage.

## 使用工作台 · Using the workbench

左侧可以新建或搜索对话、浏览知识库和工具、回看历史。主区可选择快捷任务或输入问题，回答下方可查看引用来源。右侧面板展示手册资料和已启用的工具，窄屏可从知识库或工具入口打开。刷新页面或断开连接会清空本页对话，历史不会自动发送给模型。

Use the left sidebar to start or search conversations, browse the knowledge base and tools, or revisit history. In the main area, pick a quick task or type a question, then review the sources cited below the answer. The right panel shows handbook passages and enabled tools. On narrow screens, open it from the knowledge base or tools menu. Refreshing or disconnecting clears this tab’s conversations. Requests omit previous turns.

登录后，`GET /session` 返回可用模式 `modes`、已启用的工具名 `tools`（`string[]`，可包含 `calc`、`ticket_status`、`todo_write`）、可选的技能名 `skills` 及手册片段 `chapters`（`{title, text}[]`）。工具已启用不代表已执行，实际调用以 `/v1/run` 的结果为准。此模板仅适用于获准阅读整本 `handbook.md` 的本机单用户。上线前，服务端应在每次请求时按当前用户身份和权限筛选模式、工具及资料。

After sign-in, `GET /session` returns available `modes`, enabled tool names in `tools` (`string[]`, optionally including `calc`, `ticket_status`, and `todo_write`), optional skill names in `skills`, and handbook passages in `chapters` (`{title, text}[]`). Check the `/v1/run` response for actual tool calls. The local operator has access to the entire handbook. Before deployment, filter modes, tools and passages on the server for each request using the caller’s current identity and permissions.

## 改造工作台 · Customize the UI

生成目录中的 `web/` 包含已编译页面和可编辑源码。在 `web/workbench.jsx` 调整会话与结果组件，在 `web/workspace.jsx` 修改品牌、快捷任务和资料面板，调整 `web/theme.css` 中的颜色和排版。只在开发时安装前端依赖，构建后重启 Node.js 服务。

The bundled UI uses the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) AppFrame, responsive sidebar, conversation layout and message clock. It uses the SDK HTTP gateway for search, answers and agent calls. No desktop shell or filesystem access is exposed. Rebuild from the project root after editing the JSX or theme, then restart the server.

```bash
npm install --prefix web --ignore-scripts
npm run build --prefix web
```

再分发时保留 `web/NOTICE.txt` 中的上游许可。Keep the upstream notices in `web/NOTICE.txt` when redistributing.

## 服务接入 · API

| Route | Request | Result |
| --- | --- | --- |
| GET `/session` | Bearer token | Available `modes`, enabled `tools` and visible `chapters` |
| GET `/healthz`, `/readyz` | No credentials | Process health and local startup only |
| POST `/v1/search` | `{"query":"报销","limit":5}` | Visible passages with IDs and revisions |
| POST `/v1/ask` | `{"query":"expenses","question":"When are receipts due?"}` | Live answer with citations |
| POST `/v1/run` | `{"input":"Check ticket A41"}` | Live agent response, executed tools and usage |

业务请求使用 `Content-Type: application/json` 和 `Authorization: Bearer <DSH_SESSION_TOKEN>`。缺少凭据返回 401，错误凭据或未授权操作返回 403。仅登录令牌传给客户端。不要在 URL、日志或源码中保存凭据。

All POST requests require JSON and an authenticated Bearer session. Missing credentials return 401, invalid credentials and disabled operations return 403. The client never needs provider or service keys. Keep credentials out of URLs, logs and source control.

## 选择要接入的能力 · Optional integrations

1. **在线模型 · Live model** — 仅在获准发送问题、命中文档和工具输出后，从服务端注入 `DEEPSEEK_API_KEY` 并设置 `DSH_LIVE_MODEL=1`。重启后开启 `ask` 和 `run`，可能产生费用。Only enable these settings when permitted to send data to DeepSeek and incur charges. Startup probes do not verify provider access.
2. **只读业务 API · Ticket lookup** — 在线模式下在服务端配置 `DSH_ENABLE_TICKETS=1`、`DSH_TICKET_API`（HTTPS 根地址）、只读 `DSH_TICKET_TOKEN` 和一个获准的 `DSH_TICKET_ID`。修改 `business.mjs` 对接自己的路径、授权函数与字段。The sample allows a single ID. The service must return HTTP 200 and JSON such as `{"id":"A41","status":"open"}` from `GET /tickets/A41`. The connector checks the ID and exposes only `status` (open, pending or closed). The upstream service must enforce access as well.
3. **DSH 插件 · Plugins** — 在独立、无密钥的安装环境中先运行 `npx --no-install dsh-app plugins install dsh-calc-tool@0.1.0 --dry-run`。审核源码、配置和依赖后，使用受限工作进程将 `--dry-run` 换成 `--trust` 安装。将插件与清单置于生成项目目录，复核 `plugins.json`，在线模式下设置 `DSH_TRUST_CALC=1`。安装和运行可能执行第三方代码。Review code and dependencies before installation, which can execute third-party code. Restrict file and network access. Change the exact pin and entire tool list in `business.mjs` for other reviewed packages.

4. **项目技能 · Project skills** — 先审核 `.dsh/skills/` 下的三份 `SKILL.md`。在线模式下，设置 `DSH_ENABLE_SKILLS=1` 并重启。工具页会显示 `policy-review`、`case-handoff`、`review-plan`。在 `business.mjs` 的 `loadSkillSet` 调用中调整名单。只加载列出的指令，不授予额外权限。Review these instructions before they are sent to the model. No filesystem tools are granted.
5. **任务规划 · Task planning** — 审查后，安装 `npm install --save-exact --ignore-scripts @deepseek-ai/dsh-tool-todo@0.3.0-rc.4`。在线模式下设置 `DSH_TRUST_TODO=1` 并重启。用智能体整理一份多步骤审核计划，按响应的 `executedTools` 查看是否调用了 `todo_write`。The checklist belongs to one run. It does not create a persistent business task.

**工作上下文 → 用量** 汇总本次连接中已返回的结果。知识问答不提供用量明细，智能体缺失的用量也不会折算成零。Usage covers this tab’s connected session and may be partial. Check the provider’s ledger for billing.

## 上线前 · Before deployment

此项目的单个本地令牌只映射一个操作者。接入真实用户前，替换 `app.mjs` 中的会话验证、租户和操作权限，重新核定资料读者及工单授权，配置 TLS、限流、预算和审计。不要直接将本机端口暴露到公网。

The local token identifies a single operator. Replace authentication with a revocable session validator, configure per-tenant policies, enforce document and ticket grants, and provision TLS, rate limits, budgets and audit storage. Keep the loopback service private. Only index.html, workbench.js, workbench.css and NOTICE.txt are served.
