# @yuhangwu97/dsh-app-studio

Studio companion package for [`@yuhangwu97/dsh-app-sdk`](https://github.com/yuhangwu97/dsh-app-sdk). It ships the loopback admin console, connector design and staged releases, model gateway/ledger helpers, queue/schedule/webhook tooling, and the enterprise/production verifiers.

The SDK core stays minimal. Studio code that previously lived under `@yuhangwu97/dsh-app-sdk/tooling` now lives here and is imported from this package root:

```js
import {
  createEnterpriseConsole,
  createConsoleHandler,
  verifyEnterprise,
  verifyProduction,
} from '@yuhangwu97/dsh-app-studio'
```

Install the core SDK from npm and the matching Studio 0.12.0 GitHub Release archive while first npm publication is pending.

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.12.0 https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-studio-0.12.0.tgz
```

Node.js requirements: core and Studio support Node.js 22+ for core/host-only use; the DSH-backed runtime (`scripted`/DeepSeek/OpenAI models, DSH plugins) requires Node.js 24.9+ and is recommended. On Node.js 22, npm skips the optional DSH packages with `EBADENGINE`.

These `dsh-app` commands require this package: `console`, `verify --enterprise`, `verify --production`, `diagnose knowledge|knowledge-access`, and `init enterprise`.

Related packages from the same repository: the core [`@yuhangwu97/dsh-app-sdk`](https://github.com/yuhangwu97/dsh-app-sdk) (runtime, tools, apps, knowledge, approvals, `dsh-app` CLI), [`@yuhangwu97/dsh-app-plugin-kit`](https://github.com/yuhangwu97/dsh-app-sdk/blob/main/docs/plugin-kit.md) (`dsh-plugin` CLI: test/report/badge/matrix for plugin authors and CI) and the standalone browser client `@yuhangwu97/dsh-app-client`.

This package is MIT licensed. See the repository [README](https://github.com/yuhangwu97/dsh-app-sdk#readme) and [docs](https://github.com/yuhangwu97/dsh-app-sdk/tree/main/docs) for the full guides.
