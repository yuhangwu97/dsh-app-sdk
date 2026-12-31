// This mounted file contains revocations only. It cannot grant access or change a release.
import { chmodSync, constants, mkdirSync, writeFileSync, lstatSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { z } from '@yuhangwu97/dsh-app-sdk'

export const knowledgeAccessDir = '.studio/knowledge-access'
export const knowledgeAccessFile = knowledgeAccessDir + '/revocations.json'
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const schema = z.strictObject({
  tenant: id,
  revoked: z.array(z.strictObject({ ref: id, user: id })).max(50000),
})
export const maxRevocationsBytes = 16 * 1024 * 1024
export function parseRevocations(raw, tenant) {
  const result = schema.parse(JSON.parse(raw))
  if (result.tenant !== tenant) throw Error('Wrong tenant in knowledge access file')
  return result
}
export function provisionKnowledgeAccess(tenant) {
  try { mkdirSync(knowledgeAccessDir, { mode: 0o755 }) }
  catch (error) {
    if (error.code !== 'EEXIST') throw error
    const directory = lstatSync(knowledgeAccessDir)
    if (!directory.isDirectory() || (process.platform !== 'win32' &&
      (directory.uid !== process.getuid() || directory.mode & 0o022))) throw Error('Invalid knowledge access directory')
    // Existing deployments must retain the revocation file, including during redeploy.
    return
  }
  writeFileSync(knowledgeAccessFile, JSON.stringify({ tenant, revoked: [] }) + '\n', { flag: 'wx', mode: 0o444 })
  chmodSync(knowledgeAccessDir, 0o755)
  chmodSync(knowledgeAccessFile, 0o444)
}
export function knowledgeReaderCheck(tenant, path) {
  return async (ref, who) => {
    if (who.tenant !== tenant) return false
    try {
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const meta = await file.stat()
        if (!meta.isFile() || meta.nlink !== 1 || meta.size > maxRevocationsBytes ||
          (process.platform !== 'win32' && meta.mode & 0o022)) return false
        const { revoked } = parseRevocations(await file.readFile('utf8'), tenant)
        return !revoked.some(row => row.ref === ref && row.user === who.user)
      } finally { await file.close() }
    } catch {
      // An unreadable or invalid policy cannot restore old access.
      return false
    }
  }
}
