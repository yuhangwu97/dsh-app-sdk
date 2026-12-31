// Run from the generated enterprise workspace. No credentials in argv or console output.
import { execFileSync } from 'node:child_process'
import { provisionKnowledgeAccess, knowledgeAccessFile } from './knowledge-access.mjs'
import { provision } from './provision.mjs'
import { existsSync, readFileSync, lstatSync, readdirSync, mkdirSync, chmodSync, writeFileSync, renameSync, unlinkSync } from 'node:fs'
import { createInterface } from 'node:readline'

const dir = '.studio'
const file = dir + '/config.env'
const args = process.argv.slice(2)
const deploy = args.includes('--deploy')
const interactive = !deploy && !args.includes('--defaults') && process.stdin.isTTY
function validateOrigin(value) {
  const url = new URL(value)
  if (url.origin !== value || url.protocol !== 'https:') throw Error('请输入完整的 HTTPS 来源，不含路径和末尾斜线。')
  return value
}
async function configure() {
  const rl = interactive && createInterface({ input: process.stdin, output: process.stdout })
  const ask = (label, fallback) => !rl ? fallback :
    new Promise(resolve => rl.question(label + ' [' + fallback + '] ', value => resolve(value.trim() || fallback)))
  try {
    const mode = await ask('部署方式 local 本机私有实例 / production 生产接入', 'local')
    if (!['local', 'production'].includes(mode)) throw Error('请选择 local 或 production。')
    const tenant = await ask('租户 ID', 'company')
    const admin = await ask('首位管理员 ID', 'admin')
    if (![tenant, admin].every(id => /^[a-zA-Z0-9_-]{1,64}$/.test(id)) || admin === 'employee')
      throw Error('请使用合法的租户和管理员 ID，employee 为保留 ID。')
    const port = Number(await ask('控制台本机端口', process.env.STUDIO_PORT || '18874'))
    const appPort = Number(await ask('员工应用本机端口', process.env.STUDIO_APP_PORT || '18875'))
    if (port === appPort || ![port, appPort].every(n => Number.isInteger(n) && n >= 1024 && n <= 65535))
      throw Error('请使用 1024 至 65535 之间两个不同的端口。')
    const local = mode === 'local'
    const origin = local ? 'http://127.0.0.1:' + port : validateOrigin(await ask('管理端 HTTPS 来源', ''))
    const publishOrigin = local ? 'http://127.0.0.1:' + appPort : validateOrigin(await ask('员工端 HTTPS 来源', ''))
    if (origin === publishOrigin || (!local && new URL(origin).hostname === new URL(publishOrigin).hostname))
      throw Error('本机使用不同端口，企业 SSO 请使用不同主机名。')
    provision({ mode, tenant, admin, origin, publishOrigin }, port, appPort)
  } finally { if (rl) rl.close() }
}

if (!existsSync(dir)) await configure()
const info = lstatSync(dir)
if (!info.isDirectory() || (process.platform !== 'win32' && (info.mode & 0o077 || info.uid !== process.getuid())))
  throw Error('请保护 .studio 目录，仅允许当前用户访问。')
for (const key of ['config.env', 'settings.json', 'sessions.json', 'workflow', 'postgres'])
  if (!lstatSync(dir + '/' + key).isFile()) throw Error('部署配置不完整，请恢复原配置。')
const config = JSON.parse(readFileSync(dir + '/settings.json', 'utf8'))
if (deploy) {
  if (config.knowledgeAccessFile !== true) provisionKnowledgeAccess(config.tenant)
  const knowledgeAccess = lstatSync(knowledgeAccessFile)
  if (!knowledgeAccess.isFile() || knowledgeAccess.nlink !== 1 ||
      (process.platform !== 'win32' && (knowledgeAccess.uid !== process.getuid() || knowledgeAccess.mode & 0o022)))
    throw Error('请核对知识库撤权文件。')
  if (config.knowledgeAccessFile !== true) {
    // Record the migration so a later missing policy fails closed on deployment.
    const pending = dir + '/.knowledge-settings-next'
    writeFileSync(pending, JSON.stringify({ ...config, knowledgeAccessFile: true }, null, 2) + '\n',
      { flag: 'wx', mode: 0o444 })
    try {
      chmodSync(pending, 0o444)
      renameSync(pending, dir + '/settings.json')
    }
    finally { if (existsSync(pending)) unlinkSync(pending) }
  }
  // Legacy instances have no separate staging file. Provision an empty bind
  // target instead of allowing Docker to create a directory as root.
  const staging = dir + '/staging'
  if (!existsSync(staging) && config.stagingFile !== true) mkdirSync(staging, { mode: 0o755 })
  const folder = lstatSync(staging)
  if (!folder.isDirectory() || (process.platform !== 'win32' &&
      (folder.uid !== process.getuid() || folder.mode & 0o022))) throw Error('请核对测试凭据目录及其所有者。')
  const names = readdirSync(staging)
  if (config.stagingFile === true) {
    if (names.length !== 1 || names[0] !== 'credentials.json') throw Error('测试凭据目录只允许 credentials.json。')
    const file = lstatSync(staging + '/credentials.json')
    if (!file.isFile() || file.nlink !== 1 || (process.platform !== 'win32' &&
        (file.uid !== process.getuid() || file.mode & 0o022))) throw Error('请核对测试凭据文件及其所有者。')
  } else if (names.length) throw Error('旧版配置需要空的测试凭据目录。')
  const compose = (...params) => execFileSync('docker', ['compose', '--env-file', file, '-f', 'compose.yaml', ...params],
    { stdio: 'inherit' })
  compose('config', '--quiet')
  compose('build', 'studio')
  compose('run', '--rm', '--no-deps', '-T', 'studio', 'node', 'serve-studio.mjs', 'check')
  compose('up', '-d', '--wait', '--wait-timeout', '120', 'db')
  compose('run', '--rm', '--no-deps', '-T', 'bootstrap')
  compose('run', '--rm', '--no-deps', '-T', 'studio', 'node', 'serve-studio.mjs', 'directory')
  // A changed bind-mounted secret does not change the image digest.
  compose('up', '-d', '--no-deps', '--force-recreate', '--wait', '--wait-timeout', '120', 'studio')
}
console.log(config.mode, config.tenant, config.origin, config.publishOrigin)
console.log(config.mode === 'local' ? '独立会话令牌保存在 .studio/sessions.json，仅限本机。' :
  '生产模式需要两个独立 HTTPS 主机。请按部署指南配置 .studio/sessions.json 中的企业 SSO、授权与模型。')
if (!deploy) console.log('已保留配置。运行 npm run deploy 启动服务。')
