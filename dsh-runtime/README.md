# @yuhangwu97/dsh-app-runtime-dsh

DSH runtime adapter for [`@yuhangwu97/dsh-app-sdk`](https://www.npmjs.com/package/@yuhangwu97/dsh-app-sdk).

The core SDK works without this package for host mode: `createAgent({ protocol: 'host' })`,
host tools, knowledge, durable workflows, the HTTP gateway and most Studio features.
Install this package only when you need DSH mode.

## Install

```sh
npm install @yuhangwu97/dsh-app-sdk @yuhangwu97/dsh-app-runtime-dsh
```

Keep the core SDK and this adapter on compatible releases. The adapter moves the
eight pinned `@deepseek-ai/*` packages out of the core install into an explicit
dependency so host-only installations no longer download the DeepSeek Harness
runtime.

## What DSH mode enables

- DSH-backed models, including legacy scripted/DeepSeek/OpenAI model adapters
- DSH plugins and plugin workers
- The capability worker and DSH capability providers
- `dsh-app doctor` DSH version resolution and `dsh-app plugins` DSH probe tools

## Node.js requirements

DSH mode requires Node.js `^24.22.3 || >=26.13.1` (the engine range of the pinned
DeepSeek Harness packages). Host-only mode of the core SDK still supports
Node.js 22 or newer. Installing this package on an older Node.js version may
print an `EBADENGINE` warning and DSH mode is not supported there.

## Pinned packages

Installing this adapter adds these `@deepseek-ai/*` packages at `0.3.0-rc.4`:

`dsh-app-boot`, `dsh-credentials`, `dsh-llm-pi-ai`, `dsh-plugin-market-index`,
`dsh-sdk-client`, `dsh-tool-web`, `dsh-tools`, `dsh-web-fetch-http`.

No credentials, API keys or model settings belong in this package; configure
models and secrets in the host application. Missing DSH dependencies fail closed
with `NOT_CONFIGURED` and the core error message names this package.
