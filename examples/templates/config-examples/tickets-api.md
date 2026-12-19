# 企业工单查询

认证方式：OAuth2 client_credentials
Token URL：/oauth/token
Scope：tickets.read

## GET /tenants/{tenantId}/employees/{employeeId}/current-customer

从当前员工的客户记录中取出 customerId。

响应示例

```json
{
  "data": {
    "tenantId": "",
    "employeeId": "",
    "id": "",
    "customerId": ""
  }
}
```

## GET /tenants/{tenantId}/employees/{employeeId}/tickets?customerId={customerId}&priority={priority}&status={status}

Query 参数

- customerId (string, required)
- priority (string, optional)
- status (string, optional)

响应示例

```json
{
  "data": {
    "records": [
      { "tenantId": "", "employeeId": "", "id": "", "status": "", "priority": "", "customerId": "" }
    ]
  }
}
```

## GET /tenants/{tenantId}/employees/{employeeId}/tickets/{id}/priority

对上一步的每条工单，根据 id 获取详情。

响应示例

```json
{
  "data": {
    "tenantId": "",
    "employeeId": "",
    "id": "",
    "title": "",
    "channel": "",
    "amount": 0
  }
}
```
