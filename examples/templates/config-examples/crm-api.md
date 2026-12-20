# 客户中心 · 获取当前客户

请求方式：GET
请求地址：https://crm.example.invalid/tenants/{tenantId}/employees/{employeeId}/current-customer
认证方式：Bearer

返回字段

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| data.tenantId | string | 企业标识 |
| data.employeeId | string | 员工编号 |
| data.id | string | 记录编号 |
| data.customerId | string | 客户编号 |
