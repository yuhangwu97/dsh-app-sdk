# 工单中心 · 查询有权查看的客户工单

GET https://tickets.example.invalid/tenants/{tenantId}/employees/{employeeId}/tickets?customerId={customerId}&planId={planId}
认证方式：X-API-Key

查询条件：客户编号（customerId） string 必填；权益方案（planId） string 必填；状态（status） string 可选
返回字段：data.records[].tenantId(string)、data.records[].employeeId(string)、data.records[].id(string)
data.records[].priority(string)、data.records[].status(string)

响应示例
{"data":{"records":[]}}

## 逐条读取工单详情

GET https://tickets.example.invalid/tenants/{tenantId}/employees/{employeeId}/tickets/{id}/priority
认证方式：X-API-Key

响应示例
{"data":{"tenantId":"","employeeId":"","id":"","title":"","channel":"","amount":0}}
