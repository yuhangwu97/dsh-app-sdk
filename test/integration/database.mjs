import { randomBytes } from 'node:crypto'
import { Pool } from 'pg'
import { postgresSchema } from '@yuhangwu97/dsh-app-sdk/postgres'

// This test deliberately accepts only an explicit local test server.
// Keep a record of successful CREATEs so cleanup cannot affect pre-existing objects.
export async function withDatabase(run) {
  const { DSH_TEST_POSTGRES_PORT: port, DSH_TEST_POSTGRES_PASSWORD: password } = process.env
  if (!port || !password || !/^\d{1,5}$/.test(port))
    throw Error(
      'Set DSH_TEST_POSTGRES_PORT and DSH_TEST_POSTGRES_PASSWORD for a disposable local pgvector instance.',
    )
  const name = 'dsh_test_' + randomBytes(9).toString('hex')
  const base = {
    host: '127.0.0.1',
    port: Number(port),
    user: 'postgres',
    password,
    max: 1,
    connectionTimeoutMillis: 5000,
  }
  const root = new Pool({ ...base, database: 'postgres' })
  const db = new Pool({ ...base, database: name })
  let created = false
  const roles = []
  const pools = []
  try {
    await root.query('CREATE DATABASE ' + name)
    created = true
    await db.query(postgresSchema)
    const configs = {}
    for (const tenant of ['a', 'b']) {
      configs[tenant] = {}
      for (const purpose of ['read', 'ingest', 'workflow']) {
        const role = name + '_' + tenant + '_' + purpose
        const secret = randomBytes(24).toString('hex')
        await db.query('CREATE ROLE ' + role + " LOGIN PASSWORD '" + secret + "'")
        roles.push(role)
        await db.query('INSERT INTO dsh_app.bindings (login,tenant,purpose) VALUES ($1,$2,$3)', [
          role,
          tenant,
          purpose,
        ])
        await db.query('GRANT USAGE ON SCHEMA dsh_app TO ' + role)
        await db.query('GRANT SELECT ON dsh_app.bindings TO ' + role)
        const grant =
          purpose === 'workflow'
            ? 'SELECT,INSERT,UPDATE ON dsh_app.checkpoints'
            : purpose === 'read'
              ? 'SELECT ON dsh_app.passages'
              : 'SELECT,INSERT,DELETE ON dsh_app.passages'
        await db.query('GRANT ' + grant + ' TO ' + role)
        configs[tenant][purpose] = { ...base, database: name, user: role, password: secret }
      }
    }
    function pool(tenant, purpose) {
      const p = new Pool(configs[tenant][purpose])
      pools.push(p)
      return p
    }
    await run({ pool, configs, admin: db })
  } finally {
    try {
      await Promise.all([...pools, db].map((p) => p.end()))
      if (created) await root.query('DROP DATABASE ' + name)
      for (const role of roles) await root.query('DROP ROLE ' + role)
    } finally {
      await root.end()
    }
  }
}
