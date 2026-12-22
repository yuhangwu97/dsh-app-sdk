# 企业 API 连接器设计取舍

目标是让有接口权限的管理员在浏览器完成接入，日常修改不依赖重新构建。操作步骤见[连接器市场](connector-market.zh-CN.md)。

[HTTP 请求设计器与业务审批](http-actions.zh-CN.md)在此基础上复用 SDK 的 `createToolApprovals` 和 `createReceiptConnector`。模板市场内置业务契约，插件目录使用 [DSH format 1](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.md) 校验现有插件索引。两类资源分别审核。

## 参考项目和落地位置

| 来源 | 采用的做法 | 本仓落点 |
|---|---|---|
| [DeepSeek Harness 工具体系](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/tools/README.md) | 复用已有工具声明和执行边界。只给调用方公开所需业务参数，凭据与会话由宿主提供 | 沿用 `src/runtime/dsh-adapter/bridge.js` 的 DSH 工具桥接和 `src/runtime/tool.ts`。设计器生成的配置交给已有 OpenAPI 编译器。独立查询走 Studio 插件，可直接执行，无需启动模型 |
| [n8n HTTP Request](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.httprequest/) | 把认证与业务参数分开配置。输入表单显式区分身份、固定值和员工输入 | `examples/templates/configure/designer.js` 绑定来源，`src/connectors/mapped.ts` 在服务端注入指定凭据。未开放任意请求头 |
| [Airbyte 分页](https://docs.airbyte.com/platform/connector-development/connector-builder-ui/pagination) 与 [记录解析](https://docs.airbyte.com/platform/connector-development/connector-builder-ui/record-processing) | 分开处理记录所在位置、字段选择和分页。页码或偏移量按上游契约选择 | `src/connectors/openapi.ts` 识别常用响应包装、列表和标量子字段；`mapped.ts` 逐行复核归属。只请求员工选择的一页，避免自动扫描整个数据集 |
| [Dify 工具节点](https://docs.dify.ai/en/cloud/use-dify/nodes/tools) | 让管理员把授权后的工具放入工作流，复用既有认证和工具配置 | `studio/console/connectors.js` 直接生成查询应用草稿，已有应用也可选用插件节点。知识问答里的附加查询仅允许单条归属可核对的记录 |
| [Open Policy Agent 访问模型](https://www.openpolicyagent.org/docs/comparisons/access-control-systems) | 组合用户属性和对象归属。角色与部门取交集，和资源的实际归属分别检查 | `studio/src/console/connector-policy.ts` 读取 Studio 当前成员。映射器核对响应里的企业、员工和单号。没有引入新的策略服务 |
| [Apache APISIX Admin API](https://apisix.apache.org/docs/apisix/admin-api/) 与 [AWS AppConfig 回滚](https://docs.aws.amazon.com/appconfig/latest/userguide/appconfig-deploying-reverting.html) | 运行中修改配置，保留上一版，发布和回滚显式确认影响范围 | `connector-control.ts`、`connector-vault.ts` 与 `console.ts` 复用租户 CheckpointStore 和版本比较后写入机制。在同一事务更新配置、批准、发布依赖和审计。未增加网关、配置中心或云依赖 |

## 信任边界

1. 服务部署方指定允许出站的 HTTPS 来源和应用准入。OpenAPI 文档中的服务地址不能覆盖该范围。生产出口仍需限制网络目的地。禁止在固定值和样例中放置凭据。
2. 管理员只在目标企业内保存、比较、核验和发布。草稿与生效版本分开。核验会真实访问上游，页面只接收步骤编号、调用与记录数量等统计。离线样例预览不发起上游请求。
3. 当前员工的身份由服务端会话提供。每个请求基于已读到的租户版本构建绑定，提交前复核授权。变更版本不会在单个请求中混用两个配置。上游已收到的请求无法撤回。
4. 执行面继续使用 DSH 生态与已有 SDK。外部项目仅借鉴交互和架构，未新增第三方运行服务。写入操作仍应走[工具审批](tool-approval.md)、业务幂等和回执核验流程。

## 需要另行验证的生产条件

同进程内演示可覆盖草稿隔离、字段变化和回滚。生产接入还要用实际业务域名、凭据和员工复核允许与拒绝，验证共享存储下的副本一致性、超时和密钥轮换。[HTTP 设计器](http-actions.zh-CN.md)已支持客户端凭据换票、标准 HMAC 签名、条件过滤和独立审批写入。游标翻页、用户授权码、厂商签名和多步写操作编排仍需单独适配。

## 认证和流程复用边界

- [DSH Credentials](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/credentials/credentials/README.md) 提供引用校验和按操作取值。宿主把提供者和授权别名绑定到租户、连接器 ID、服务和认证配置，管理端不接触 DSH 引用的原值。手工凭据继续走原有加密版本库。
- [DSH Workflow](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/workflow/workflow/README.zh.md) 面向 JavaScript 子智能体任务。API 设计器只执行受限的声明式 GET 步骤，用原有的业务归属、字段投影和访问权限检查，不向配置开放脚本执行。
- [oauth4webapi](https://github.com/panva/oauth4webapi) 处理客户端凭据请求和响应。外部身份服务按业务来源和完整令牌 URL 配对，不能借换票配置扩大业务调用范围。企业模板与 DSH 插件索引分别校验。
