// Run only on the deployment host. Existing credentials never cross the browser boundary.
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, writeFileSync, renameSync, unlinkSync, openSync, closeSync, chmodSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { once } from 'node:events'
import { z, memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk'
import {
  checkKnowledgeReadiness,
  createEnterpriseConsole,
  parseStudioConnectorSettings,
  createStudioConnectors,
  designConnector,
} from '@yuhangwu97/dsh-app-studio'
import {
  knowledgeAccessDir, knowledgeAccessFile, knowledgeReaderCheck, maxRevocationsBytes, parseRevocations,
} from '../knowledge-access.mjs'
import { freshSessions, provision } from '../provision.mjs'
import { access, bindResources, stagingCredentials } from '../studio-access.mjs'
import { backupName, draftKnowledgeChange, manageResources } from './manage.mjs'

const dir = '.studio'
const sessionsFile = dir + '/sessions.json'
const settingsFile = dir + '/settings.json'
const stagingFile = dir + '/staging/credentials.json'
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const port = z.int().min(1024).max(65535)
const profile = z.strictObject({
  mode: z.enum(['local', 'production']), tenant: id, admin: id, port, appPort: port,
  origin: z.string(), publishOrigin: z.string(), sso: z.unknown().optional(),
  connectorOrigins: z.array(z.string().max(2048)).max(64).optional(),
  connectorDocumentOrigins: z.array(z.string().max(2048).refine(url =>
    url.startsWith('https://') && URL.parse(url)?.origin === url)).max(64).optional(),
  connectorIssuers: z.array(z.strictObject({ origin: z.string().max(2048), endpoint: z.string().max(1024) })).max(64).optional(),
})
const input = z.strictObject({
  app: id, user: id, onlineOnly: z.literal(true).optional(), profile: profile.optional(), source: z.record(z.string(), z.unknown()).optional(),
  route: z.record(z.string(), z.unknown()).optional(), existingRoute: id.optional(),
  budget: z.record(z.string(), z.unknown()).optional(),
  connector: z.record(z.string(), z.unknown()).optional(),
  stagingCredentials: stagingCredentials.optional(),
})
const secret = randomBytes(32).toString('hex')
const fail = message => { throw new UserError(message) }
class UserError extends Error {}
function readCurrent() {
  if (!existsSync(dir)) return
  const info = lstatSync(dir)
  if (!info.isDirectory() || (process.platform !== 'win32' && (info.mode & 0o077 || info.uid !== process.getuid())))
    fail('请核对 .studio 的所有者与目录权限。')
  for (const file of [settingsFile, sessionsFile, dir + '/config.env', dir + '/workflow', dir + '/postgres'])
    if (!lstatSync(file).isFile()) fail('部署配置不完整。')
  const config = readFileSync(settingsFile, 'utf8')
  const raw = readFileSync(sessionsFile, 'utf8')
  const settings = JSON.parse(config)
  const sessions = JSON.parse(raw)
  const resources = settings.mode === 'local' ? sessions.resources : sessions
  if (!resources) fail('已有本机演示实例。请在新解压的企业目录运行接入向导，原实例保持不变。')
  let staging
  if (settings.stagingFile === true) {
    if (!lstatSync(dir + '/staging').isDirectory() || resources.stagingCredentials !== undefined) fail('请检查测试凭据目录。')
    const file = lstatSync(stagingFile)
    if (!file.isFile() || file.nlink !== 1 || file.size > 2 * 1024 * 1024) fail('请检查测试凭据文件。')
    staging = readFileSync(stagingFile, 'utf8')
    resources.stagingCredentials = stagingCredentials.parse(JSON.parse(staging))
  }
  let revocations
  if (settings.knowledgeAccessFile === true || existsSync(knowledgeAccessDir)) {
    const folder = lstatSync(knowledgeAccessDir)
    const file = lstatSync(knowledgeAccessFile)
    if (!folder.isDirectory() || !file.isFile() || file.nlink !== 1 || file.size > maxRevocationsBytes ||
        (process.platform !== 'win32' && [folder, file].some(info => info.uid !== process.getuid() || info.mode & 0o022)))
      fail('请核对知识库撤权目录权限。')
    revocations = parseRevocations(readFileSync(knowledgeAccessFile, 'utf8'), settings.tenant)
  }
  return { config, raw, settings, sessions, resources, staging, revocations }
}

let current
try { current = readCurrent() }
catch (error) {
  console.error(error instanceof UserError ? error.message : '读取本机部署配置失败，请检查 .studio 文件和权限。')
  process.exit(1)
}

function overview() {
  if (!current) return { fresh: true, routes: [], refs: [], connectors: [], hasBudget: false }
  const { settings: { mode, tenant, admin }, resources } = current
  return {
    fresh: false, mode, tenant, admin,
    users: mode === 'local' ? ['employee'] : [...new Set(Object.values(resources.sso.app.users))],
    routes: (resources.routes ?? []).map(({ id, name, model, protocol, apps, rates }) => ({ id, name, model, protocol, apps, rates })),
    refs: (resources.knowledgeSources ?? []).map(({ ref }) => ref),
    connectors: (resources.connectors ?? []).map(({ id }) => id),
    stagingAliases: (resources.stagingCredentials ?? []).map(({ alias }) => alias),
    canStage: !!resources.modelManagement,
    hasBudget: resources.budget !== undefined,
  }
}

function prepare(value) {
  const { app, user, onlineOnly, profile: p, source, route, existingRoute, budget, connector, stagingCredentials: staging } = input.parse(value)
  if (!!current === !!p) fail('请重新打开向导，核对实例和路由。')
  if (onlineOnly) {
    if ((!p?.connectorOrigins?.length && !staging?.length) || source || route || existingRoute || budget || connector)
      fail('请配置可信业务来源或独立测试凭据。')
  } else if (staging || (source ? !!route === !!existingRoute : !connector || route || existingRoute || budget)) {
    fail('请重新打开向导，核对实例和路由。')
  }
  const { tenant, admin, mode } = current?.settings ?? p
  const local = mode === 'local'
  if (user === admin || (local && user !== 'employee') || admin === 'employee')
    fail('管理员与员工必须是不同账号。')
  if (p && p.port === p.appPort) fail('管理端与员工端不能使用同一端口。')
  const settings = current?.settings ?? {
    tenant, admin, mode,
    origin: local ? 'http://127.0.0.1:' + p.port : p.origin,
    publishOrigin: local ? 'http://127.0.0.1:' + p.appPort : p.publishOrigin,
    ...(!local && { firstMember: user }),
  }
  const sessions = current ? structuredClone(current.sessions) : freshSessions(mode, admin)
  if (!local && p) {
    const { console: manager, app: employee, ...identity } = p.sso
    if (!manager.subject?.trim() || !employee.subject?.trim()) fail('请填写两个身份映射。')
    const client = ({ clientId, clientSecret, subject }, member) =>
      ({ clientId, clientSecret, users: { [subject]: member } })
    sessions.sso = { ...identity, console: client(manager, admin), app: client(employee, user) }
  }
  if (local && !current) sessions.resources = { grants: {}, modelManagement: { key: randomBytes(32).toString('hex') } }
  const data = local ? sessions.resources : sessions
  if (current && !overview().users.includes(user)) fail('仅可为已有映射的员工新增配置。')
  if (staging?.length) {
    if (!data.modelManagement) fail('此实例尚未启用在线连接器，请先配置宿主密钥。')
    const rows = data.stagingCredentials ??= []
    if (rows.length + staging.length > 64 || staging.some(grant => rows.some(row => row.alias === grant.alias)))
      fail('请使用未占用的测试凭据别名，合计最多 64 个。')
    rows.push(...staging)
  }
  if (onlineOnly && current) {
    // Adding a testing grant must not create any employee or live application access.
    validate(settings, sessions)
    return { settings, sessions, result: { tenant, mode, stagingOnly: true } }
  }
  const scoped = row => Array.isArray(row.apps) && row.apps.length === 1 && row.apps[0] === app
  const oneUser = rows => Array.isArray(rows) && rows.length === 1 && rows[0]?.user === user
  if (source && (!scoped(source) || (source.scope === 'documents' ? !oneUser(source.grants)
      : source.readers?.length !== 1 || source.readers[0] !== user)))
    fail('知识来源必须只绑定当前应用和所选员工。')
  if (connector && (!['expense', 'order', 'openapi'].includes(connector.kind) || !scoped(connector) || !oneUser(connector.grants)))
    fail('业务查询必须只绑定当前应用和所选员工。')
  const routes = data.routes ??= []
  const sources = data.knowledgeSources ??= []
  const connectors = data.connectors ??= []
  if (route && (!scoped(route) || routes.some(r => r.id === route.id))) fail('请为当前应用使用独立的新路由 ID。')
  if (existingRoute && !routes.some(r => r.id === existingRoute && (!r.apps || r.apps.includes(app))))
    fail('此应用无权使用所选路由。')
  if (budget && (data.budget !== undefined || !route)) fail('已启用的账期不能通过向导覆盖。')
  if (source && sources.some(row => row.ref === source.ref)) fail('知识来源引用已存在，请更换引用。')
  if (connector && connectors.some(row => row.id === connector.id)) fail('连接器 ID 已存在，请更换 ID。')
  if (route) routes.push(route)
  if (budget) data.budget = budget
  if (source) sources.push(source)
  // Do not revive an old approval after a connector was removed and re-created.
  if (connector) connectors.push({ ...connector, revision: randomBytes(8).toString('hex') })
  if (data.modelManagement && (p?.connectorOrigins?.length || connector?.kind === 'openapi')) {
    data.modelManagement.connectorOrigins = [...new Set([
      ...(data.modelManagement.connectorOrigins ?? []), ...(p?.connectorOrigins ?? []),
      ...connectors.filter(row => row.kind === 'openapi').map(row => new URL(row.baseURL).origin),
    ])]
  }
  if (data.modelManagement && p?.connectorDocumentOrigins?.length)
    data.modelManagement.connectorDocumentOrigins = p.connectorDocumentOrigins
  if (data.modelManagement && p?.connectorIssuers?.length) {
    if (p.connectorIssuers.some(rule => !data.modelManagement.connectorOrigins?.includes(rule.origin)))
      fail('独立 OAuth2 服务的业务来源须先加入在线连接器许可范围。')
    data.modelManagement.connectorIssuers = p.connectorIssuers
  }
  const previous = Object.hasOwn(data.grants, user) ? data.grants[user] : []
  data.grants = { ...data.grants, [user]: [...new Set([...previous, app])] }
  validate(settings, sessions)
  return { settings, sessions, ports: p, result: {
    tenant, app, user, mode, onlineOnly, documentHosts: data.modelManagement?.connectorDocumentOrigins, issuers: data.modelManagement?.connectorIssuers, hosts: data.modelManagement?.connectorOrigins, ref: source?.ref, route: route?.id ?? existingRoute, connector: connector?.id,
  } }
}

function validate(settings, sessions) {
  const { tenant, mode } = settings
  const local = mode === 'local'
  const data = local ? sessions.resources : sessions
  const store = memoryCheckpointStore()
  const hooks = local ? bindResources({ ...data, tenant, store, recovery: sessions.recovery },
    [sessions.console, sessions.app, sessions.queueKey])
    : access({ ...settings, store, settings: sessions })
  // Use production parsers and registration rules. Nothing is published or invoked.
  createEnterpriseConsole({ tenant, store, studio: hooks.studio, providers: hooks.providers,
    connectors: hooks.connectors, modelManagement: hooks.modelManagement,
    connectorStagingSources: hooks.connectorStagingSources })
}

function save({ settings, sessions, ports }) {
  if (!current) {
    if (existsSync(dir)) fail('部署目录已创建，请重新打开向导。')
    return provision(settings, ports.port, ports.appPort, sessions)
  }
  const lock = dir + '/.configure.lock'
  const fd = openSync(lock, 'wx', 0o600)
  const tmp = dir + '/.sessions-' + randomBytes(12).toString('hex')
  try {
    const same = () => {
      const now = readCurrent()
      if (now?.raw !== current.raw || now.config !== current.config || now.staging !== current.staging)
        fail('部署文件已改变，请重新打开向导。')
    }
    same()
    const resources = settings.mode === 'local' ? sessions.resources : sessions
    const staging = resources.stagingCredentials
    if (current.staging) delete resources.stagingCredentials
    const changeStaging = current.staging && !isDeepStrictEqual(staging, current.resources.stagingCredentials)
    if (changeStaging && !isDeepStrictEqual(sessions, JSON.parse(current.raw)))
      fail('请分开保存测试凭据和其他资源。')
    const contents = changeStaging ? staging : sessions
    const target = changeStaging ? stagingFile : sessionsFile
    // Build outside the read-only mount. Never expose temporary files or
    // session backups to the credentials reader. Only the selected file moves.
    writeFileSync(tmp, JSON.stringify(contents, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    chmodSync(tmp, changeStaging ? 0o444 : lstatSync(sessionsFile).mode & 0o777)
    if (changeStaging) {
      const previous = current.resources.stagingCredentials.filter(row =>
        !staging.some(next => isDeepStrictEqual(row, next)))
      if (previous.length) {
        const backup = JSON.stringify(previous, null, 2) + '\n'
        writeFileSync(backupName(current, staging, backup), backup, { flag: 'wx', mode: 0o600 })
      }
    } else writeFileSync(backupName(current, sessions), current.raw, { flag: 'wx', mode: 0o600 })
    same()
    renameSync(tmp, target)
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp)
    closeSync(fd)
    unlinkSync(lock)
  }
}

const liveRevoke = z.strictObject({
  type: z.literal('revoke'), kind: z.literal('knowledge'), id, user: id, confirmed: z.literal(true),
})
function revokeKnowledge(body) {
  const { id: ref, user } = liveRevoke.parse(body)
  const lock = dir + '/.configure.lock'
  const fd = openSync(lock, 'wx', 0o600)
  const tmp = dir + '/.revocations-' + randomBytes(12).toString('hex')
  try {
    const latest = readCurrent()
    if (!latest?.revocations || latest.raw !== current.raw || latest.config !== current.config)
      fail('部署配置已变更，请重新打开向导。')
    const { revocations, resources } = latest
    const sources = resources.knowledgeSources ?? []
    const source = sources.find(row => row.ref === ref)
    const readers = source?.readers ?? source?.grants?.map(row => row.user)
    if (!readers?.includes(user)) fail('所选员工没有这项来源的授权。')
    if (!revocations.revoked.some(row => row.ref === ref && row.user === user)) {
      revocations.revoked.push({ ref, user })
      const raw = JSON.stringify(revocations) + '\n'
      parseRevocations(raw, latest.settings.tenant)
      writeFileSync(tmp, raw, { flag: 'wx', mode: 0o600 })
      chmodSync(tmp, 0o444)
      renameSync(tmp, knowledgeAccessFile)
    }
    return { saved: true, type: 'revoke', kind: 'knowledge', id: ref, liveKnowledge: true }
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp)
    closeSync(fd)
    unlinkSync(lock)
  }
}

async function diagnose(path, body, signal) {
  const tenant = current?.settings.tenant ?? id.parse(body.tenant)
  if (path === '/api/knowledge') {
    const { cases, source, sourceRef, change } = body
    if (!Array.isArray(cases) || cases.length < 1 || cases.length > 3 ||
        !cases.every(row => row?.sourceRef === (sourceRef ?? source?.ref)) ||
        (sourceRef !== undefined) === (source !== undefined) ||
        (change !== undefined && (change?.id !== sourceRef || sourceRef === undefined)))
      fail('请核对知识库核验条件。')
    let knowledgeSources = [source]
    if (sourceRef !== undefined) {
      if (!current) fail('没有可核验的已保存来源。')
      const latest = readCurrent()
      if (latest?.raw !== current.raw || latest.config !== current.config)
        fail('部署配置已变更，请重新打开向导。')
      knowledgeSources = change === undefined ? latest.resources.knowledgeSources ?? []
        : draftKnowledgeChange(latest, { ...change, confirmed: true },
          sessions => validate(latest.settings, sessions))
      if (!knowledgeSources.some(row => row.ref === sourceRef))
        fail('没有可核验的已保存来源。')
    }
    return checkKnowledgeReadiness({ tenant, knowledgeSources, cases }, signal,
      current?.revocations && knowledgeReaderCheck(tenant, knowledgeAccessFile))
  }
  const user = id.parse(body.user)
  const [entry] = parseStudioConnectorSettings([body.connector])
  if (!['order', 'expense', 'openapi'].includes(entry.kind) || entry.apps.length !== 1 ||
      await entry.authorize({ tenant, user }, body.id) !== true) fail('请选择已授权的单号。')
  const { plugins } = createStudioConnectors({ tenant, bindings: [entry] })
  await plugins[0].execute({
    principal: { tenant, user }, app: entry.apps[0], signal,
    input: entry.pageSize ? JSON.stringify({ page: 1,
      ...(entry.inputs.some(row => row.from === 'id') && { id: body.id }) }) : body.id,
    checkAccess: async () => signal.throwIfAborted(),
  })
  return { passed: true }
}

const files = new Map([['/', 'index.html'], ...['style.css', 'models.js', 'knowledge.js', 'main.js', 'designer.js', 'designer.css', 'preview.js', 'manage.js', 'manual-api.js'].map(f => ['/' + f, f])])
let consumed = false, probing = false
const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
  const reply = (status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(data))
  }
  try {
    const path = req.url
    if (req.headersDistinct.host?.length !== 1 || req.headers.host !== host || consumed)
      return reply(403, { error: '会话已失效。' })
    const file = files.get(path)
    if (file && req.method === 'GET') {
      res.setHeader('Content-Type', (file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'text/html') + '; charset=utf-8')
      return res.end(readFileSync(new URL(file, import.meta.url)))
    }
    if (req.method !== 'POST' || req.headersDistinct.origin?.length !== 1 || req.headers.origin !== 'http://' + host ||
        req.headersDistinct.authorization?.length !== 1 || req.headers.authorization !== 'Bearer ' + secret ||
        req.headers['content-type'] !== 'application/json') return reply(403, { error: '请使用终端显示的完整本机链接。' })
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > (path === '/api/openapi' ? 2 : 1) * 1024 * 1024) return reply(413, { error: '配置过大。' })
      chunks.push(chunk)
    }
    const body = JSON.parse(Buffer.concat(chunks).toString())
    if (consumed) return reply(403, { error: '会话已结束。' })
    if (path === '/api/info') return reply(200, { ...overview(), connectorOnly: process.argv.includes('--connectors') })
    if (['/api/openapi', '/api/sample', '/api/listSample', '/api/preview'].includes(path)) {
      try { return reply(200, designConnector(path.slice(5), body)) }
      catch (error) {
        fail(path === '/api/preview' ? '未通过样例核验。请检查返回路径、字段、企业、员工及单号是否匹配。'
          : error.code === 'QUOTA_EXCEEDED' ? '接口数量或规范体积超限，请拆分后导入。'
            : '请导入 OpenAPI 3.0 或 3.1 的 JSON / YAML 文件，去掉外部引用及别名。')
      }
    }
    if (probing) return reply(409, { error: '请等待当前核验完成。' })
    if (path === '/api/manage' && current) {
      const result = current.revocations && body.kind === 'knowledge' && body.type === 'revoke'
        ? revokeKnowledge(body)
        : manageResources({ current, action: body, save, validate: sessions => validate(current.settings, sessions) })
      if (result.saved) {
        consumed = true
        server.close()
      }
      return reply(200, result)
    }
    if (path === '/api/knowledge' || path === '/api/business') {
      probing = true
      const stop = new AbortController()
      res.on('close', () => stop.abort())
      try { return reply(200, await diagnose(path, body, AbortSignal.any([stop.signal, AbortSignal.timeout(60000)]))) }
      finally { probing = false }
    }
    if (path !== '/api/check' && path !== '/api/save') return reply(404, {})
    const draft = prepare(body)
    if (path === '/api/save') {
      save(draft)
      consumed = true
      server.close()
    }
    reply(200, draft.result)
  } catch (error) {
    reply(400, { error: error instanceof UserError ? error.message :
      req.url === '/api/manage' ? '操作未完成。请核对当前资源、授权或备份，配置有变动时请重新启动向导。'
        : req.url === '/api/business' ? '未通过。请核对只读凭据、单据归属、授权范围及响应字段。'
        : '配置未通过校验。请核对地址、身份映射、授权、模型费率及预算。' })
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const host = '127.0.0.1:' + server.address().port
console.log('打开本机接入向导（链接仅限本人使用，15 分钟内有效，保存后关闭）')
console.log('http://' + host + '/#' + secret)
setTimeout(() => { consumed = true; server.close() }, 15 * 60_000).unref()
