# 跨系统客户工单查询

从客户系统取得当前员工的客户编号，在工单系统查找该客户的工单，再逐条读取详情。
以下地址仅用于本机演示。接入真实系统时，请分别核对两个系统的地址和凭据。

## 01　查询当前客户

请求方式：GET

请求地址：https://crm.example.invalid/tenants/{tenantId}/employees/{employeeId}/current-customer

认证方式：Bearer

响应示例

```json
{"data":{"tenantId":"","employeeId":"","id":"","customerId":""}}
```

## 02　按客户编号查询工单

请求方式：GET

请求地址：https://tickets.example.invalid/tenants/{tenantId}/employees/{employeeId}/tickets?customerId={customerId}

认证方式：X-API-Key

Query 参数

- customerId (string, required)

响应示例

```json
{"data":{"records":[
  {"tenantId":"","employeeId":"","id":"","status":"","priority":"","customerId":""}
]}}
```

## 03　逐条读取工单详情

请求方式：GET

请求地址：https://tickets.example.invalid/tenants/{tenantId}/employees/{employeeId}/tickets/{id}/priority

认证方式：X-API-Key

响应示例

```json
{"data":{"tenantId":"","employeeId":"","id":"","title":"","channel":"","amount":0}}
```
