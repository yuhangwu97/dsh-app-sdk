# DSH App SDK

[简体中文](README.zh-CN.md) · [Plugin checks](examples/plugins.json) · [Service example](examples/support.mjs) · [Knowledge example](examples/course.mjs) · [MIT](LICENSE)

Connect **DeepSeek Harness** to a Node.js application. Keep authorization and business logic in your service, check which plugins actually work, and validate citations against documents the current user can read.

Independent TypeScript developer preview. The source and local tarball use `@yuhangwu97/dsh-app-sdk`. No npm release yet.

## Try it without an API key

Use Node.js 24.9+ and npm. The tested setup is macOS arm64, Node.js 26.13.1, npm 11.20.0 and DSH 0.2.2-rc.5. Allow about 1 GB of disk space, subprocesses and loopback HTTP. Installation requires access to the npm registry.

```sh
git clone https://github.com/yuhangwu97/dsh-app-sdk.git
cd dsh-app-sdk
npm ci --ignore-scripts --no-audit --no-fund
npm run doctor
npm run plugins:verify
npm run demo
```

The examples run real DSH subprocesses with local scripted model responses. The support example checks a return policy and produces a `lookup_order` receipt. The course example searches as a student, excludes teacher-only notes and returns the reference `lab-1@3`.

## Use it in an existing service

Run `npm pack` in this repository. In a different Node.js project, install the resulting tarball. Use its actual path.

```sh
npm install --ignore-scripts /path/to/yuhangwu97-dsh-app-sdk-0.1.0-dev.1.tgz
npx --no-install dsh-app doctor
npx --no-install dsh-app init
node dsh-example.mjs
```

The CLI creates a standalone knowledge example and refuses to overwrite an existing file. To try a business tool, save the following as `order.mjs` and run `node order.mjs`.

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
  model: { script: scripted({ tool: 'lookup_order', args: { id: '41' } }, 'Shipped') }
})
await agent.ready()
const result = await agent.run('Where is order 41?', { tenant: 'shop', user: 'lin' })
console.log(result.receipts) // ['lookup_order']
```

In a service, derive the principal from the authenticated request. Check the target record in `authorize` and pass the supplied abort signal to downstream queries. The model sees only the schema-approved result. A required receipt confirms that the named handler succeeded. Your service must still validate the requested resource, business decision and response.

**Optional live run.** After building, explicitly set `DEEPSEEK_API_KEY` in the server environment and run `node examples/course.mjs --live`. This sends the synthetic question and course excerpt to DeepSeek and may incur charges. The live path has not been tested in this preview. The SDK does not load your personal DSH profile.

## Check plugins before use

Review the code of every plugin before running it. The CLI executes the installed plugins named in a JSON manifest. It never installs them. Use the [sample manifest](examples/plugins.json) with `node dist/cli.js plugins verify examples/plugins.json --json`. Packages resolve from the manifest directory. Use an exact version and a harmless probe.

| Tested plugin | Check on this configuration |
| --- | --- |
| `dsh-plugin-calculator@0.2.1` | Four tools advertised. The `evaluate_expression` probe must return `17*23 = 391` |
| `dsh-message-datetime@0.1.3` | The first request must include a clock marker |

A failed check returns a nonzero exit code. `PLUGIN_CAPABILITY_MISSING` means an expected package, version, tool or marker was unavailable. `UNEXPECTED_TOOL` means an undeclared tool appeared. `MISSING_RECEIPT` means a required business call or the configured probe result was absent. See [the CLI tests](test/cli.test.mjs) for failure cases.

`ready()` checks the aggregate tool list and message markers in a separate local run. It caches success on the agent instance. The CLI additionally exercises each declared probe. Recreate the agent after changing plugins. This preview supports single-entry plugins. The CLI requires Node-resolvable package entries and exported package metadata. Web-only and multi-service bundles are outside the tested scope.

## API and limits

| Entry point | Behavior |
| --- | --- |
| `createAgent` | Each run gets its own DSH process, temporary home, workspace and local tool bridge. Timeout defaults to 60 seconds per invocation. Slash commands are rejected. |
| `tool` | Scalar arguments, host-side Zod validation and an authorization callback. Results are limited to 64,000 JSON bytes. |
| `workflow<I>()` | Typed serial steps. Exceptions stop the sequence. No persistent checkpointing or automatic retries. |
| `textKnowledge` | Tenant and reader filters precede in-memory keyword ranking. Replace the `Knowledge` interface with an authorized search service for your own index. |
| `askKnowledge` | Checks the model's source numbers against retrieved passages, then rechecks access and revision. A valid citation does not prove every claim in the answer. |

Run `npm test` for the local suite. `npm run test:pack` installs the npm tarball in a temporary consumer project, type-checks the external API and runs the CLI and both examples.

### Trust boundary

Use trusted plugins and read-only data. Plugins run in the DSH child process and can access its environment, including model credentials and the local bridge token. Independent directories and tool filters provide no OS-level tenant isolation. Do not run untrusted plugins or serve mutually untrusted tenants with this preview. Review [upstream safety guidance](https://github.com/deepseek-ai/deepseek-harness/blob/master/SAFETY.md) before deployment.
