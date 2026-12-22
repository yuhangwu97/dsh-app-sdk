import { createHash } from 'node:crypto'
import type { Candidate, ConnectorRelease } from './connector-release.js'

type Member = { item: ConnectorRelease; candidate: Candidate }

/** Return the complete release cohort in its original order. Never serve,
 * promote or restore a surviving subset of an incomplete group. */
export function releaseGroup(rows: readonly ConnectorRelease[] | undefined, item: ConnectorRelease,
  phase: 'canary' | 'observation'): Member[] | undefined {
  const source = item[phase]
  if (!source || (item.canary && item.observation)) return
  const group = source.group
  if (!group) return [{ item, candidate: source }]
  if (!rows || !group.members.includes(item.id)) return
  const matches = rows.filter(row => row[phase]?.group?.id === group.id)
  if (matches.length !== group.members.length) return
  const apps = new Set<string>()
  const result: Member[] = []
  for (const id of group.members) {
    const row = matches.find(r => r.id === id)
    const peer = row?.[phase]
    if (!row || !peer?.group || (row.canary && row.observation) ||
        row.owner !== item.owner || peer.percent !== source.percent || peer.minSuccess !== source.minSuccess ||
        peer.group.members.length !== matches.length || peer.group.members.some((name, i) => name !== group.members[i]) ||
        apps.has(peer.app) || peer.targets.some(target => group.members.includes(target.id))) return
    apps.add(peer.app)
    result.push({ item: row, candidate: peer })
  }
  if (result.some(({ candidate }) => candidate.changes.length)) return result
}

// One busy app cannot satisfy a quieter sibling's threshold. Bound the
// sample set even when waiting indefinitely for another app or an approval.
export function addReleaseSample(candidate: Candidate, requestId: string) {
  if (candidate.samples.length >= candidate.minSuccess) return
  const key = createHash('sha256').update(requestId).digest('hex')
  if (!candidate.samples.includes(key)) candidate.samples.push(key)
  candidate.successes = candidate.samples.length
}
