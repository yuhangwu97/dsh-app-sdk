// Static project source. The catalog never supplies file names, scripts or code.
const app = String.raw`import { readFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import {
  installCommunityPlugin, loadPlugins, describePluginTools, callPluginTool,
} from '@yuhangwu97/dsh-app-sdk'

const json = async file => JSON.parse(await readFile(new URL(file, import.meta.url), 'utf8'))
const { selector, config, contextIncludes } = await json('./plugin.json')
const options = { directory: import.meta.dirname, config, contextIncludes }
const [command, ...params] = process.argv.slice(2)
const sha = /^[a-f0-9]{40}$/i
const github = selector.startsWith('github:')
const needsCommit = github && !selector.includes('#')
const output = value => console.log(JSON.stringify(value, null, 2))

async function checkManifest(pin) {
  const rows = await json('./plugins.json')
  const row = rows[0]
  if (!Array.isArray(rows) || rows.length !== 1 ||
      (pin ? row.community !== pin :
        !row.community?.startsWith(selector + '#') || !sha.test(row.community.split('#')[1])) ||
      !isDeepStrictEqual(row.config, config) || row.contextIncludes !== contextIncludes) {
    throw Error('Review plugins.json and plugin.json. Use a fresh project for a different pin.')
  }
}

if (command === 'preview' && !params.length) {
  output(await installCommunityPlugin(selector, { ...options, dryRun: true }))
} else if (command === 'setup') {
  if (params[0] !== '--trust') throw Error('Review the source and dependencies before using --trust')
  if (needsCommit && !sha.test(params[1])) throw Error('Pass the reviewed 40-character commit after --trust')
  if (params.length !== (needsCommit ? 2 : 1)) throw Error('Unexpected setup arguments')
  const pin = needsCommit ? selector + '#' + params[1].toLowerCase() : selector
  if (!github && pin.lastIndexOf('@') <= 0) throw Error('Expected an exact npm version')
  try {
    await checkManifest(pin)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  output(await installCommunityPlugin(pin, { ...options, trust: true }))
} else if (command === 'tools' && !params.length || command === 'call' &&
           params.length === 2 && /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(params[0]) &&
           params[1] === 'args.json') {
  await checkManifest(needsCommit ? null : selector)
  const plugins = await loadPlugins(new URL('./plugins.json', import.meta.url))
  output(command === 'tools'
    ? await describePluginTools(plugins)
    : await callPluginTool(plugins, params[0], await json('./args.json')))
} else {
  throw Error('Use npm run preview, npm run setup, npm start or npm run call -- TOOL args.json')
}
`

// Follow the SDK's source grammar in the browser. DSH checks the downloaded
// package metadata, platform and runtime inventory again during installation.
const reserved = new Set(
  (
    'node_modules favicon.ico constructor prototype assert async_hooks buffer child_process ' +
    'cluster console constants crypto dgram diagnostics_channel dns domain events fs http http2 ' +
    'https inspector module net os path perf_hooks process punycode querystring readline repl ' +
    'sqlite stream string_decoder sys timers tls trace_events tty url util v8 vm wasi worker_threads zlib'
  ).split(' '),
)

function exactVersion(value) {
  if (typeof value !== 'string' || value.length > 256 || value.trim() !== value) return false
  const match =
    /^(\d+)\.(\d+)\.(\d+)(?:-([\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*))?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/.exec(
      value,
    )
  return (
    !!match &&
    match.slice(1, 4).every((n) => !/^0\d/.test(n) && Number.isSafeInteger(+n)) &&
    !match[4]?.split('.').some((n) => /^0\d+$/.test(n))
  )
}

function validSource(value) {
  if (typeof value !== 'string' || value.length > 1024 || value.trim() !== value) return false
  if (!value.startsWith('github:')) {
    const at = value.lastIndexOf('@')
    const name = value.slice(0, at)
    return (
      at > 0 &&
      at <= 214 &&
      !reserved.has(name) &&
      /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/.test(name) &&
      exactVersion(value.slice(at + 1))
    )
  }
  const [path, commit, ...extra] = value.slice(7).split('#')
  const [owner, repo, ...dirs] = path.split('/')
  const safe = (part) =>
    !part.endsWith('.') && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
  return (
    path.length <= 976 &&
    !extra.length &&
    (commit === undefined || /^[a-f\d]{40}$/i.test(commit)) &&
    /^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i.test(owner) &&
    !!repo &&
    /^[\w.-]{1,100}$/.test(repo) &&
    safe(repo) &&
    !/\.git$/i.test(repo) &&
    dirs.every(
      (part) =>
        part.length <= 255 &&
        safe(part) &&
        /^[@\w.+\p{L}\p{N}-]+$/u.test(part) &&
        !/^(?:\.git|\.npmrc|node_modules|package-lock\.json|npm-shrinkwrap\.json)$/i.test(part),
    )
  )
}

const zh = (needsCommit) => `# DSH 社区插件示例

在解压后的项目目录中使用 Node.js 24.9+ 和 npm。查看 plugin.json 中的来源和配置，再核对 package.json 中的 SDK 版本。package-lock.json 固定 SDK 及其运行依赖，插件由 setup 单独安装。

\`\`\`sh
npm ci --ignore-scripts
npm run preview
\`\`\`

预演只解析来源。${
  needsCommit
    ? '此项目会联网查询 GitHub 默认分支。审查预演返回的提交和依赖，把下方 SHA 替换为审查过的 40 位提交号。'
    : '请审查预演所示版本的源码和依赖。'
}

**信任边界**　setup 会下载并初始化插件，start 和 call 也会执行第三方代码。工作进程使用本机授予的文件和网络权限。请在受限环境执行，不要在项目文件里放凭据。

\`\`\`sh
npm run setup -- --trust${needsCommit ? ' SHA' : ''}
npm start
\`\`\`

setup 会在 plugins.json 记录版本和工具，npm start 显示工具参数定义。只注入上下文的插件可能返回空列表，检查 setup 输出的 contextChecked。

若 setup 提示 INSTALL_FAILED，先检查网络、npm 仓库或 GitHub 可用性，再核对版本和依赖。网络恢复后可对同一来源重新运行 setup。首次安装失败时无需手动创建 plugins.json。若插件要求单独配置，请先阅读插件文档，在 plugin.json 中填写 config。不要把密钥写入项目。

## 显式调用

核对工具名和权限后，确认命令中的工具名与实际注册名一致，并按工具定义编辑 args.json。若 plugin.json 包含 tool，args.json 提供对应调用示例。示例不会自动执行。

\`\`\`sh
npm run call -- TOOL args.json
\`\`\`

直接调用使用本地脚本模型。业务鉴权和审批由调用方负责。写操作超时后先核对业务状态。更换来源或配置时使用新的项目目录。
`

const en = (needsCommit) => `# DSH community plugin starter

Use Node.js 24.9+ and npm in the extracted directory. Inspect the source and settings in plugin.json and the SDK version in package.json. The lockfile pins the SDK and its runtime dependencies. Setup installs the plugin separately.

\`\`\`sh
npm ci --ignore-scripts
npm run preview
\`\`\`

Preview only resolves the source. ${
  needsCommit
    ? 'The preview contacts GitHub to resolve the default branch. Review that revision and its dependencies, then replace SHA below with the full 40-character commit you reviewed.'
    : 'Review the source and dependencies of the pinned release before continuing.'
}

**Trust boundary**　Setup downloads and initializes the plugin. Start and call also execute third-party code with the worker's file and network permissions. Use a restricted environment and keep credentials out of project files.

\`\`\`sh
npm run setup -- --trust${needsCommit ? ' SHA' : ''}
npm start
\`\`\`

Setup records the pin and tools in plugins.json. The start command shows tool schemas. For a context-only plugin the list can be empty. Check contextChecked in the setup output.

If setup reports INSTALL_FAILED, check connectivity to npm or GitHub and verify the selected version and dependencies. Once connectivity returns, retry setup for the same pin. Never create plugins.json by hand to bypass setup. For extensions requiring settings, follow their documentation and add config to plugin.json. Keep secrets out of the project.

## Call a tool explicitly

Check permissions and the registered tool name in the command. Edit args.json to match the schema. When plugin.json contains a tool field, args.json holds an example for that tool. Examples never run automatically.

\`\`\`sh
npm run call -- TOOL args.json
\`\`\`

Direct calls use a local scripted model. Your service handles business authorization and approval. Check business state before retrying a timed-out write. Use a fresh project when changing the source or settings.
`

const json = (value) => JSON.stringify(value, null, 2) + '\n'
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

export function starterPackage(version) {
  const release = 'https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v' + version
  return {
    name: 'dsh-plugin-starter',
    private: true,
    type: 'module',
    engines: { node: '>=24.9.0' },
    scripts: {
      preview: 'node app.mjs preview',
      setup: 'node app.mjs setup',
      start: 'node app.mjs tools',
      call: 'node app.mjs call',
    },
    dependencies: {
      '@yuhangwu97/dsh-app-sdk': release + '/yuhangwu97-dsh-app-sdk-' + version + '.tgz',
    },
  }
}

export function starterFiles({
  selector,
  version,
  lock,
  lang = 'zh',
  tool,
  args,
  config,
  contextIncludes,
}) {
  if (
    typeof lock !== 'string' ||
    !validSource(selector) ||
    !exactVersion(version) ||
    !['zh', 'en'].includes(lang)
  ) {
    throw Error('Invalid plugin source, SDK version or language')
  }
  if (tool !== undefined || args !== undefined) {
    if (
      typeof tool !== 'string' ||
      !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(tool) ||
      !record(args) ||
      new TextEncoder().encode(JSON.stringify(args)).length > 64000
    )
      throw Error('Invalid tool example')
  }
  if (config !== undefined && !record(config)) throw Error('Invalid plugin configuration')
  if (contextIncludes !== undefined && (typeof contextIncludes !== 'string' || !contextIncludes.trim()))
    throw Error('Invalid context marker')
  const pin = selector.replace(/#[a-f\d]{40}$/i, (hash) => hash.toLowerCase())
  let readme = (lang === 'zh' ? zh : en)(pin.startsWith('github:') && !pin.includes('#'))
  if (contextIncludes && !tool) readme = readme.split('\n## ')[0].trimEnd() + '\n'
  else if (tool) readme = readme.replace('TOOL', tool)
  else
    readme = readme
      .replace('## 显式调用', '## 显式调用\n\n将 TOOL 替换为 npm start 列出的工具名。')
      .replace(
        '## Call a tool explicitly',
        '## Call a tool explicitly\n\nReplace TOOL with a name returned by npm start.',
      )
  return {
    'package.json': json(starterPackage(version)),
    'package-lock.json': lock,
    'plugin.json': json({ selector: pin, tool, config, contextIncludes: contextIncludes?.trim() }),
    'args.json': json(args ?? {}),
    'app.mjs': app,
    'README.md': readme,
    '.gitignore': 'node_modules/\n.dsh-plugins/\n.dsh-app-install.lock\n.env*\n',
  }
}
