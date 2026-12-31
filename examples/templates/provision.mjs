// One file layout for the interactive installer and the loopback configurator.
import { provisionKnowledgeAccess } from './knowledge-access.mjs'
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'

const hex = () => randomBytes(32).toString('hex')
export function freshSessions(mode, admin) {
  if (mode === 'local') return { console: hex(), app: hex(), recovery: hex(), queueKey: hex() }
  return {
    sharedSso: { key: hex() }, recovery: hex(), modelManagement: { key: hex() },
    sso: {
      issuer: '', authorizationEndpoint: '', tokenEndpoint: '', jwksUri: '',
      console: { clientId: '', clientSecret: '', users: { '': admin } },
      app: { clientId: '', clientSecret: '', users: {} },
      sessionSeconds: 900,
    },
    grants: {}, apiKeys: false, routes: [], connectors: [], knowledgeSources: [], schedules: false, webhooks: { sources: [], targets: [] },
  }
}

export function provision(settings, port, appPort, sessions = freshSessions(settings.mode, settings.admin)) {
  const dir = '.studio'
  mkdirSync(dir, { mode: 0o700 })
  provisionKnowledgeAccess(settings.tenant)
  function save(name, data, mode = 0o444) {
    const path = dir + '/' + name
    writeFileSync(path, data + '\n', { flag: 'wx', mode })
    chmodSync(path, mode)
  }
  save('postgres', hex())
  save('workflow', hex())
  // Keep the parent 0700. Only this subdirectory is mounted read-only for
  // the unprivileged Studio container, so replacement by rename stays visible.
  mkdirSync(dir + '/staging', { mode: 0o755 })
  chmodSync(dir + '/staging', 0o755)
  const data = settings.mode === 'local' ? sessions.resources : sessions
  if (data?.modelManagement) {
    sessions = structuredClone(sessions)
    const resources = settings.mode === 'local' ? sessions.resources : sessions
    save('staging/credentials.json', JSON.stringify(resources.stagingCredentials ?? [], null, 2))
    delete resources.stagingCredentials
    settings = { ...settings, stagingFile: true }
  }
  save('sessions.json', JSON.stringify(sessions, null, 2), settings.mode === 'local' ? 0o444 : 0o644)
  save('settings.json', JSON.stringify({ ...settings, knowledgeAccessFile: true }, null, 2))
  save('config.env', ['COMPOSE_PROJECT_NAME=dsh-' + hex().slice(0, 12), 'DSH_ADMIN_PORT=' + port,
    'DSH_APP_PORT=' + appPort].join('\n'), 0o600)
}
