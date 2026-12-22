#!/usr/bin/env node
/**
 * Source-checkout wrapper for `dsh-app migrate`.
 *
 * Runs the built codemod (dist/tooling/migrate.js) with the same arguments as
 * the CLI command: `node scripts/migrate.mjs [dir] [--write] [--await] [--json]`.
 * Run `npm run build:core` first. Installed packages should use `dsh-app migrate`.
 */

import { migrateCommand } from '../dist/tooling/migrate.js'

const json = process.argv.includes('--json')
const args = process.argv.slice(2).filter((arg) => arg !== '--json')

try {
  const result = await migrateCommand(args)
  console.log(JSON.stringify({ ok: true, ...result }, null, json ? 0 : 2))
} catch (error) {
  const code = typeof error?.code === 'string' ? error.code : 'INVALID_INPUT'
  const message = error instanceof Error ? error.message : 'Migration failed'
  console.error(JSON.stringify({ ok: false, code, message }))
  process.exitCode = 1
}
