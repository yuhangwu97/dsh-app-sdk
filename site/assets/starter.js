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
           ['args.json', '-'].includes(params[1])) {
  await checkManifest(needsCommit ? null : selector)
  const plugins = await loadPlugins(new URL('./plugins.json', import.meta.url))
  if (command === 'tools') {
    output(await describePluginTools(plugins))
  } else {
    let args
    if (params[1] === '-') {
      let input = ''
      process.stdin.setEncoding('utf8')
      for await (const part of process.stdin) {
        input += part
        if (input.length > 512000) throw Error('Input too large')
      }
      args = JSON.parse(input)
    } else args = await json('./args.json')
    output(await callPluginTool(plugins, params[0], args))
  }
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

export function validSource(value) {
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

const json = (value) => JSON.stringify(value, null, 2) + '\n'
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

export const clients = {
  node: { label: 'Node.js', required: 'Node.js 24.9+', file: 'app.mjs', command: 'node app.mjs' },
  go: { label: 'Go', required: 'Go 1.20+', file: 'main.go', command: 'go run main.go' },
  python: { label: 'Python', required: 'Python 3.10+', file: 'main.py', command: 'python3 main.py' },
  java: { label: 'Java', required: 'JDK 17+', file: 'Main.java', command: 'java Main.java' },
}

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
  target = 'node',
  templates,
  sample,
  tool,
  args,
  config,
  contextIncludes,
}) {
  if (
    !Object.hasOwn(clients, target) ||
    !templates?.['verify.mjs'] ||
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
  const client = clients[target]
  const pkg = starterPackage(version)
  pkg.dshClient = target
  pkg.scripts.start = client.command + ' tools'
  pkg.scripts.call = client.command + ' call'
  pkg.scripts.verify = 'node verify.mjs'
  pkg.scripts.prequickstart = 'npm ci --ignore-scripts'
  pkg.scripts.quickstart = 'node verify.mjs'
  const fixture =
    sample && sample.selector === pin && sample.tool === tool && json(sample.args) === json(args)
      ? sample
      : null
  const readme = instructions({
    lang,
    client,
    tool,
    contextIncludes,
    needsSHA: pin.startsWith('github:') && !pin.includes('#'),
  })
  return {
    ...(target === 'node' ? {} : { [client.file]: templates[client.file] }),
    ...(target === 'go' ? { 'go.mod': 'module example.com/dsh-plugin-starter\n\ngo 1.20\n' } : {}),
    'package.json': json(pkg),
    'package-lock.json': lock,
    'plugin.json': json({ selector: pin, tool, config, contextIncludes: contextIncludes?.trim() }),
    'args.json': json(args ?? {}),
    'app.mjs': app,
    'verify.mjs': templates['verify.mjs'],
    'expected.json': json(fixture),
    'README.md': readme,
    '.gitignore': 'node_modules/\n.dsh-plugins/\n.dsh-app-install.lock\ncompatibility.json\n.env*\n',
  }
}

function instructions({ lang, client, tool, contextIncludes, needsSHA }) {
  const t = (zh, en) => (lang === 'zh' ? zh : en)
  const code = (text) => '```sh\n' + text + '\n```'
  const env = client.required + (client.file === 'app.mjs' ? '' : ' + Node.js 24.9+')
  const verify = ' -- --trust' + (needsSHA ? ' SHA' : '') + (tool ? ' --call' : '')
  const lines = [
    '# DSH · ' + client.label + ' ' + t('插件示例', 'plugin starter'),
    env + ' · npm · ' + client.file,
    t(
      '从项目根目录执行命令。插件通过本机的 Node.js 运行，无需网关或模型密钥。请先审查 plugin.json 中的来源、插件依赖和 args.json 中的参数。安装和运行插件会执行第三方代码，请使用受限环境，勿添加凭据。',
      'Use the project directory. Plugins run in a local Node.js process without a gateway or model key. Review plugin.json, dependencies and args.json. Installation and execution run third-party code. Use a restricted environment without credentials.',
    ),
    t(
      '只有 --call 会在检测时调用工具。请先确认权限，避免重复执行写操作。',
      'Only --call invokes a tool during verification. Review permissions and avoid duplicate writes.',
    ),
  ]
  if (!needsSHA)
    lines.push(
      t('## 一条命令运行', '## Quick start'),
      t(
        '确认信任后，在新解压的目录中执行。此命令会重装锁定的 SDK 依赖，安装插件并使用所选语言检测。',
        'After review, run this once in a fresh directory. It reinstalls the locked SDK dependencies, installs the plugin and checks it through the selected client.',
      ),
      code('npm run quickstart' + verify),
    )
  lines.push(
    t('## 分步预演和检测', '## Manual preview and verification'),
    t(
      '如需先查看来源与版本，可以按下列步骤操作。预演不会运行插件。',
      'Use these steps to preview the source and version before setup. Preview does not run the plugin.',
    ),
    code('npm ci --ignore-scripts\nnpm run preview'),
    needsSHA
      ? t(
          '预演会查询 GitHub 默认分支。审查提交及依赖，将 SHA 换成已核对的 40 位提交号。',
          'Preview resolves the GitHub default branch. Review its dependencies, then replace SHA with the reviewed 40-character commit.',
        )
      : t(
          '确认信任后运行。已完成快速启动时可跳过。',
          'Only proceed after review. Skip this if you already ran quick start.',
        ),
    code('npm run verify' + verify),
    t(
      '如只需安装，使用 npm run setup -- --trust' +
        (needsSHA ? ' SHA' : '') +
        '。安装记录保存在 plugins.json。安装失败时请检查 npm、GitHub 连通性与版本。需要非敏感配置时，在首次安装前按插件文档向 plugin.json 添加 config 对象。更换来源或配置时请使用新目录。',
      'For installation alone use npm run setup -- --trust' +
        (needsSHA ? ' SHA' : '') +
        '. Setup writes plugins.json. If installation fails, check npm, GitHub and the version. For non-sensitive settings, add config to plugin.json before setup. Use a fresh project after changing the source or settings.',
    ),
    t('## 查看工具', '## Inspect tools'),
    code(client.command + ' tools'),
  )
  if (contextIncludes)
    lines.push(
      t(
        '此插件只提供上下文，确认报告中的 contextChecked 为 true。',
        'For this context-only plugin check that contextChecked is true.',
      ),
    )
  else
    lines.push(
      t('## 单独调用', '## Direct invocation'),
      t(
        '根据实际工具定义编辑 args.json。如有 TOOL 占位符，将它替换为工具名。以下两种方式任选其一。',
        'Edit args.json to match the input schema. Replace TOOL with the registered name if needed. Choose one of these equivalent commands.',
      ),
      code(client.command + ' call ' + (tool || 'TOOL') + ' args.json'),
      code('npm run call -- ' + (tool || 'TOOL') + ' args.json'),
    )
  lines.push(
    t('## 核对报告', '## Inspect results'),
    t(
      '将 compatibility.json 放入[插件兼容性认证中心](https://yuhangwu97.github.io/dsh-app-sdk/preview/compatibility/)查看。文件仅在浏览器读取，不包含调用参数或返回正文。只有 expected.json 中的 selector、tool、args 匹配时，才按 text 逐字核对返回值。未提供基准时只记录执行状态。业务权限与审批由接入方负责。',
      'Open compatibility.json in the [compatibility center](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/compatibility/). The file stays in the browser and omits input and output text. If selector, tool and args in expected.json match, the check compares output with text exactly. Without a matching fixture it records execution only. Your application handles business permissions and approvals.',
    ),
  )
  return lines.join('\n\n') + '\n'
}
