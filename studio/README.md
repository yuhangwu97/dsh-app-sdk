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

Install both packages together when you use the console or enterprise checks:

```sh
npm install @yuhangwu97/dsh-app-sdk @yuhangwu97/dsh-app-studio
```

These `dsh-app` commands require this package: `console`, `verify --enterprise`, `verify --production`, `diagnose knowledge|knowledge-access`, and `init enterprise`.

This package is MIT licensed. See the repository [README](https://github.com/yuhangwu97/dsh-app-sdk#readme) and [docs](https://github.com/yuhangwu97/dsh-app-sdk/tree/main/docs) for the full guides.
