# 办公智能体的组织身份与权限

员工说“我还有几天假”，模型只需提出 `getLeaveBalance({})`。服务端从已登录员工的目录记录补齐 `employeeId`。如果同一员工可访问两个仓库，查询库存时仍须明确选择仓库。

## enterpriseIdentity

从包含本功能的源码构建 SDK。已有应用保留 `authenticate`，它负责验证会话并返回 `{ tenant, user }`。下例中的 `directory`、`token`、`storage`、`model` 和 `authenticate` 由宿主提供。

```ts
import { createApp, enterpriseIdentity } from '@yuhangwu97/dsh-app-sdk/app'

const identity = enterpriseIdentity({
  directory: ({ tenant, user }, signal) => directory.lookup(tenant, user, signal),
  grants: {
    getLeaveBalance: ['employee'],
    getBudget: ['employee'],
    getStock: ['employee'],
    reserveStock: ['employee'],
  },
  reviewers: { reserveStock: ['keeper'] },
})

const app = await createApp({
  preset: 'office', name: 'travel', tenant: 'shop',
  authenticate, storage, model, identity,
  business: {
    baseURL: 'https://erp.example.com/ai', token,
    operations: ['getLeaveBalance', 'getBudget', 'getStock', 'reserveStock'],
  },
})
```

身份策略可直接为[统一网关](business.md)提供操作权限和审批资格。若网关或自定义操作已有 `authorize`、`reviewer`，两套规则均须通过。也可在服务端调用 `businessTools(options, identity)`。只传 `business` 的旧应用沿用原来的显式授权方式。

## 目录返回值

```json
{
  "tenant": "shop",
  "user": "lin",
  "active": true,
  "employeeId": "E01",
  "department": "sales",
  "roles": ["employee"],
  "costCenters": ["SALES"],
  "warehouses": ["WH01", "WH02"]
}
```

- 目录按租户和账号查询。每次校验重新读取，查不到成员时返回 `null`。租户或账号不符、已停用、目录异常和超时均拒绝。默认超时 3000 毫秒，可设置 `timeoutMs` 为 1 到 60000 的整数。
- `department` 可选。没有仓库或成本中心权限时对应字段传空数组。角色取自可信目录。角色和归属规则还可与已有的[组织策略](organization.md)结合。
- `grants` 按操作列出允许发起的角色，`reviewers` 按写操作列出可审批角色。命中数组中任一角色即可通过角色检查。未配置则拒绝。审批人须为同租户的另一员工，账号和员工编号都须与申请人不同，且有对应仓库及成本中心权限。
- `employeeId` 只能为申请人本人编号。成本中心 `costCenter` 和源仓 `warehouseId` 仅在目录中对应列表只有一项时自动补齐。调入仓 `targetWarehouseId` 始终显式提供，两个仓库分别验权。传入无权编号会被拒绝。
- 身份绑定仅在初次提交前补齐参数。审批时保留原快照并重新校验范围，目录改变不会把旧申请发往另一个仓库。订单、报销单、发票和工单等具体记录的归属仍需宿主或下游服务按当前身份检查。业务提交时还须核对单据版本及幂等键。

## 本地体验

在已安装依赖的源码目录执行下列命令。[请假示例](../examples/business/identity.mjs)使用模拟会话和脚本模型，无需密钥。每次启动有五天假，批准后剩四天，拒绝后保留五天。上线前用真实的审批人会话和明确决定替换演示逻辑。

```sh
npm run build:core
node examples/business/identity.mjs
node examples/business/identity.mjs --reject
```
