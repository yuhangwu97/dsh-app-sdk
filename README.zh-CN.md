# DSH App SDK

[English](README.md) · [插件验证清单](examples/plugins.json) · [售后服务示例](examples/support.mjs) · [课程问答示例](examples/course.mjs) · [MIT](LICENSE)

在已有 Node.js 服务中使用 DeepSeek Harness。把只读业务方法注册为工具，启动时核对插件能力，并从有权访问的文档中生成带来源的回答。

`@yuhangwu97/dsh-app-sdk` 当前版本为 `0.1.0-dev.1`。独立社区项目，尚未发布到 npm。使用 ESM，实测 macOS arm64、Node 26.13.1、npm 11.20.0、DSH 0.2.2-rc.5。需要能启动子进程和监听本机回环端口的环境。安装依赖需要网络及约 1 GB 磁盘空间。

## 从源码运行

```sh
git clone https://github.com/yuhangwu97/dsh-app-sdk.git
cd dsh-app-sdk
npm ci --ignore-scripts --no-audit --no-fund
npm run doctor
npm run plugins:verify
npm run demo
npm test
npm run test:pack
```

`demo` 无需密钥。售后示例加载两款真实插件和订单工具，预期看到 `eligible: true` 和 `receipts: ['lookup_order']`。课程示例分别演示纯检索、生成回答与校验引用。两个示例的模型响应由本机脚本指定，避免测试花费及随机结果。`test:pack` 将 tarball 安装到独立目录，运行外部 TypeScript 类型检查和两个示例，最后清理临时目录。

如果已在服务端单独配置 `DEEPSEEK_API_KEY`，可在构建后显式执行 `node examples/course.mjs --live`。此操作会将示例问题和合成课程片段发送给模型供应商，可能计费。在线路径尚未实测，模型若未返回约定 JSON，调用将失败。

## 将包引入现有应用

从源码目录执行 `npm pack`，在另一个项目中执行 `npm install --ignore-scripts /path/to/yuhangwu97-dsh-app-sdk-0.1.0-dev.1.tgz`。安装后运行以下命令生成独立的知识问答示例。初始化不会覆盖已有文件。

```sh
npx --no-install dsh-app doctor
npx --no-install dsh-app init
node dsh-example.mjs
```

如需验证业务工具，将以下代码保存在该项目的 `demo.mjs` 中即可运行。

```js
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const lookup = tool({
  name: 'lookup_order',
  description: 'Get the shipping status of an authorized order.',
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ status: z.string() }),
  authorize: (p, args) => p.tenant === 'shop' && p.user === 'lin' && args.id === '41',
  execute: async () => ({ status: 'shipped' })
})
const agent = createAgent({
  tools: [lookup],
  requiredTools: ['lookup_order'],
  model: { script: scripted({ tool: 'lookup_order', args: { id: '41' } }, '已发货') }
})
console.log(await agent.ready())
console.log(await agent.run('订单 41 发货了吗？', { tenant: 'shop', user: 'lin' }))
```

示例中的身份和授权条件是固定样本。实际接入时由认证后的宿主代码提供身份，并在数据源按此身份授权。`execute` 中使用 SDK 提供的 `signal` 取消在途请求。接入真实 DeepSeek 模型需要显式传 `model: { apiKey: process.env.DEEPSEEK_API_KEY }`。SDK 不自动读取现有 DSH 配置。

## 引入社区插件

在应用中额外安装 `npm install --ignore-scripts --save-exact dsh-plugin-calculator@0.2.1`。安装和运行前请审查来源。通过应用自身的模块解析器传入单入口插件，列出完整工具集合。

```js
const calculator = {
  id: 'calculator',
  entry: import.meta.resolve('dsh-plugin-calculator'),
  tools: ['basic_arithmetic', 'scientific_calculation', 'unit_conversion', 'evaluate_expression']
}
const report = await createAgent({ plugins: [calculator] }).ready()
```

参考 `examples/plugins.mjs` 的时间插件示例。`ready()` 在独立 DSH 进程中向模拟模型发送探针，不调用真实模型或业务函数。核对模型看到的工具名称集合及可选消息标记，不测试每个工具的具体行为。首次 `run()` 自动调用自检，成功报告在当前 Agent 对象中缓存。更新插件后重建对象。只支持指定入口和配置，复杂 bundle、UI 插件和依赖注入图未纳入兼容承诺。

## CLI 插件验证

`doctor` 启动无业务插件的 DSH 子进程，核对客户端和运行时版本。它不会验证在线模型账号。使用 `node dist/cli.js plugins verify examples/plugins.json --json` 可以从源码目录生成机器可读的兼容性结果。验证器只运行项目中已经安装的插件，调用前务必审查代码和探针行为。

| 依赖 | 本例检查内容 |
| --- | --- |
| `dsh-plugin-calculator@0.2.1` | 出现 4 个计算工具，且调用表达式工具得到 `17*23 = 391` |
| `dsh-message-datetime@0.1.3` | 首次模型请求的消息中包含时钟标记 |

清单从自身所在目录解析包，要求精确版本、可被 Node 解析的入口及可读取的 `package.json`。每项可指定一次只读探针。声明的工具集合和实际集合须完全相同。缺少插件、版本错误、出现额外工具或探针结果不符时，命令以非零状态退出。

## 接口边界

| 入口 | 已实现的行为 |
|---|---|
| `tool` | 字符串、数字、整数、布尔参数，宿主执行 Zod 校验与授权。返回 JSON 字节数上限 64000 |
| `createAgent` | 每次运行新建 DSH 进程、工作目录和本机工具通道，默认 60 秒超时。拒绝斜杠开头的输入。无跨次会话恢复 |
| `requiredTools` | 必须收到指定业务工具的成功回执。只约束工具名称，授权回调还需绑定目标资源与参数。不会校验自然语言结论 |
| `textKnowledge` | 内存文档按租户与用户过滤，再按空白切词的子串匹配数排序。无索引服务、向量和自动文件解析 |
| `askKnowledge` | 将可访问片段传给 Agent，要求返回 JSON，按本轮序号重建来源，二次检索确认权限和版本。不能保证片段支持每个事实 |
| `workflow<I>()` | TypeScript 串行步骤、业务代码分支、失败中断。不持久化，不自动重试 |

`AppError.code` 可区分 `PLUGIN_CAPABILITY_MISSING`、`UNEXPECTED_TOOL`、`MISSING_RECEIPT`、`DENIED`、`INSUFFICIENT_EVIDENCE` 等情况。`runtimeStatus` 只描述运行结果。工具回执不能替代业务事务和对账。检索或流程中自定义函数的错误由调用方处理。

## 适用范围

仅用于可信插件与只读开发试验。子进程里的插件能访问该进程的环境变量和桥接令牌。关闭部分内置工具、使用独立目录和按请求分配令牌，无法提供操作系统级隔离。不同客户不应共享本实验环境。部署前需另行验证网络出口、日志处理、容量、权限撤销、插件供应链、资源限制和模型质量。本项目采用 [MIT 许可证](LICENSE)。
