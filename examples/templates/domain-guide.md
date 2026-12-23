在本目录使用 Node.js `^24.22.3 || >=26.13.1`（DSH 0.3 引擎范围，Node 25 不支持；宿主模式支持 Node.js 22+）。首次安装需要访问 npm。示例无需模型密钥，每次启动从独立的合成数据开始。

Use Node.js `^24.22.3 || >=26.13.1`（DSH 0.3 引擎范围，Node 25 不支持；宿主模式支持 Node.js 22+） here. The first install needs npm access. Each demo run starts with fresh synthetic data and requires no model key.

```sh
npm install --ignore-scripts
npm start
npm start -- --reject
npm start -- --lost-reply
```

默认由模拟审批人批准。`--reject` 演示拒绝，记录不变。`--lost-reply` 在写入成功后模拟丢失响应，审批人按原单查回执。`fixture.json` 只提供本地数据和角色。可调整金额（整数分）、数量或日期，保留业务编号之间的关联。

The demo simulates an approval by a separate user. Declining leaves the record unchanged. Lost replies use the original key to find the committed receipt. Edit `fixture.json` for local records and roles. Keep business IDs consistent and use integer cents for money.

## 接入业务服务 · Connect a real service

修改 `agent.config.json` 的操作清单、路径和字段映射。只启用有权访问的操作。提供自己的 `host.mjs`，例如下方内容，其中 `company.mjs` 由宿主实现。业务凭据由服务端读取，切勿把令牌写入配置文件。

Set the allowed operations, paths and field mappings in `agent.config.json`. Supply a `host.mjs` like the example below. The host implements `company.mjs`. Read credentials on the server. Keep secrets out of the configuration file.

```js
import { tenant, authenticate, storage, model, token, authorize, reviewer } from './company.mjs'

export default {
  app: { tenant, authenticate, storage, model },
  gateway: { baseURL: process.env.ERP_URL, token, authorize, reviewer },
}
```

`npm start -- --serve` 只加载真实宿主配置，默认监听 127.0.0.1:4321。也可提供 `connector` 替代 `gateway`，使用已有本地业务函数。为每个应用和租户配置稳定的应用名与持久存储。上线前按业务身份复核权限，由独立获权用户决定审批，业务系统在同一事务内检查版本、写入并保存幂等回执。使用真实模型可能产生费用。

`npm start -- --serve` loads the host adapter only and listens on 127.0.0.1:4321 by default. Supply `connector` instead of `gateway` for local operation bindings. Set a stable app name and durable storage per tenant and app. Require separate authorized reviewers and validate permissions, version and idempotency in the same transaction as the business change and receipt. Real model calls may incur charges.

[接入指南](https://yuhangwu97.github.io/dsh-app-sdk/docs/business/) · [Integration guide](https://yuhangwu97.github.io/dsh-app-sdk/en/docs/business/)
