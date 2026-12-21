# 在私有市场复用受保护知识问答

企业管理员可将已保存的独立「受保护知识问答」编排制成 `dsh.studio/2` 模板，在本企业复用，也可定向分发给已配置的接收企业。每次安装都创建独立应用草稿，知识来源初始为空。

## 创建、收录与安装

1. 打开「私有市场」`/#exchange`，点击「从草稿创建」。选择仅含一个受保护知识问答节点的已保存应用，填写模板 ID 和名称。检查模板名称、节点名称和回答指令，移除其中手工填写的内部来源、地址、凭据或其他敏感信息。
2. 通过卡片上的「导出 JSON」下载模板，在目的企业通过「导入 JSON」收录。也可点击「分发」选择接收企业，由对方管理员在「其他企业共享」中点击「收录模板」。接收前展开「检查编排与摘要」，并向发送方核对内容与 SHA-256 摘要。摘要只校验内容完整性，来源身份应独立确认。
3. 在目的企业点击「安装草稿」，填写新应用 ID 和名称。页面初始预算为 0。进入新应用的画布，在节点的「知识来源」中明确选择已授权给该应用的来源，即使目的地存在同名来源也需要选择。核对目的应用的模型路由和预算，再试运行和发布。

## 模板格式与 SDK 接口

`packStudioTemplate({ name, steps })` 封装已保存的步骤。独立受保护节点生成 `dsh.studio/2`，其他可导出的编排继续使用原 `dsh.studio/1` 格式和摘要规则。`parseStudioTemplate(packet)` 校验结构、编排和摘要，校验失败抛出 `INVALID_INPUT`。

```js
import { packStudioTemplate, parseStudioTemplate } from '@yuhangwu97/dsh-app-sdk/tooling'

const packet = packStudioTemplate({
  name: '政策问答',
  steps: [{
    kind: 'knowledgeAnswer', knowledgeRef: 'example-source',
    label: '回答政策问题', instruction: '按查到的材料回答，并列出引用。',
  }],
})
const checked = parseStudioTemplate(JSON.parse(JSON.stringify(packet)))
console.log(checked.template.format, checked.template.steps[0].knowledgeRef)
```

`dsh.studio/2` 的 `template.steps` 恰好包含一个 `knowledgeAnswer`，且 `knowledgeRef` 必须为 `''`。只有节点名称、回答指令和可选的布局字段可以随节点传递。有布局时，导出将节点 ID 设为 `n1`，保留 `x`、`y` 和空连线 `next: []`。严格校验会拒绝非空 `knowledgeRef`、`lookup`、其他额外字段、混合编排和错误摘要。模板包不携带来源绑定、知识数据、模型或工具配置、授权、密钥、预算及发布状态。名称和指令由管理员审核。

管理端沿用 `saveTemplate`、`importTemplate`、`shareTemplate` 和 `installTemplate`。直接导出的旧画布 JSON `{ id, template, steps }` 仍按原规则收录普通编排。受保护编排通过私有市场生成带摘要的 `dsh.studio/2` 包后再收录。管理员权限、接收企业允许列表和撤回行为沿用私有市场规则。[私有市场与模板分发](exchange.zh-CN.md)
