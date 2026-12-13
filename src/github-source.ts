import { mkdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import { Parser, type ReadEntry } from 'tar'
import { isCommunityPackage } from './community-search.js'
import { AppError } from './core.js'

const semver: {
  valid: (version: string) => string | null
  validRange: (range: string) => string | null
} = createRequire(import.meta.url)('semver')
const decompress = promisify(gunzip)
const shaPattern = /^[0-9a-f]{40}$/i
const ignored = new Set([
  '.git',
  '.npmrc',
  'node_modules',
  'package-lock.json',
  'npm-shrinkwrap.json',
])
const maxCompressed = 16 * 1024 * 1024
const maxExpanded = 64 * 1024 * 1024
const installFailed = () =>
  new AppError('INSTALL_FAILED', 'Check GitHub archive, plugin directory and npm dependency ranges')

function safePart(part: string) {
  return (
    part.length > 0 &&
    part.length <= 255 &&
    !/[. ]$/.test(part) &&
    !/[\\:*?"<>|\p{Cc}\p{Cf}\uFFFD]/u.test(part) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
  )
}

export function parseSelector(input: string) {
  const bad = () =>
    new AppError('INVALID_INPUT', 'Use github:owner/repo[/subdirectory][#40-hex-commit]')
  if (typeof input !== 'string' || input.length > 1024 || !input.startsWith('github:')) throw bad()
  const [path, hash, ...extra] = input.slice(7).split('#')
  const [owner, repo, ...dirs] = path.split('/')
  if (
    path.length + 48 > 1024 ||
    !owner ||
    !repo ||
    extra.length ||
    (hash !== undefined && !shaPattern.test(hash)) ||
    !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(owner) ||
    !/^[\w.-]{1,100}$/.test(repo) ||
    !safePart(repo) ||
    /\.git$/i.test(repo) ||
    dirs.some(
      (p) =>
        !safePart(p) || !/^(?:[@\w.+-]|\p{L}|\p{N})+$/u.test(p) || ignored.has(p.toLowerCase()),
    )
  )
    throw bad()
  return { path, owner, repo, dirs, hash: hash?.toLowerCase() }
}

async function download(url: string, limit: number, accept: string) {
  const signal = AbortSignal.timeout(30_000)
  try {
    const response = await fetch(url, {
      redirect: 'error',
      signal,
      headers: { accept, 'user-agent': 'dsh-app-sdk' },
    })
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
      await response.body?.cancel()
      throw Error()
    }
    const chunks: Uint8Array[] = []
    let n = 0
    for await (const chunk of response.body) {
      n += chunk.byteLength
      if (n > limit) throw Error()
      chunks.push(chunk)
    }
    return Buffer.concat(chunks, n)
  } catch {
    if (signal.aborted) throw new AppError('ABORTED')
    throw new AppError(
      'INSTALL_FAILED',
      'Cannot download this public GitHub source. Check repository, commit and API rate limits',
    )
  }
}

/** Read the default branch once. Subsequent calls with the full commit stay offline. */
export async function pinGithubSource(selector: string): Promise<string> {
  const { path, owner, repo, hash } = parseSelector(selector)
  if (hash) return 'github:' + path + '#' + hash
  const bytes = await download(
    'https://api.github.com/repos/' + owner + '/' + repo + '/commits/HEAD',
    1024 * 1024,
    'application/vnd.github.sha',
  )
  try {
    const text = bytes.toString('utf8').trim()
    const sha = shaPattern.test(text) ? text : JSON.parse(text).sha
    if (typeof sha !== 'string' || !shaPattern.test(sha)) throw Error()
    return 'github:' + path + '#' + sha.toLowerCase()
  } catch {
    throw new AppError('INSTALL_FAILED', 'GitHub returned an invalid commit')
  }
}

// Parse in memory before touching the stage. Never give tar filesystem access,
// preserve executable bits, or materialize links supplied by the archive.
async function unpack(bytes: Buffer, repo: string, hash: string, dirs: string[]) {
  const tar = await decompress(bytes, { maxOutputLength: maxExpanded })
  // tar.Parser also auto-detects compressed input. Do not allow a second layer.
  if (tar.length % 512 || tar[0] === 0x1f) throw Error()
  const root = (repo + '-' + hash).toLowerCase()
  const files = new Map<string, Buffer[]>()
  let count = 0
  await new Promise<void>((resolve, reject) => {
    const parser = new Parser({
      strict: true,
      brotli: false,
      zstd: false,
      maxMetaEntrySize: 64 * 1024,
    })
    parser.on('error', reject)
    parser.on('ignoredEntry', () => reject(Error()))
    parser.on('entry', (entry: ReadEntry) => {
      const dir = entry.type === 'Directory'
      const parts = (dir ? entry.path.replace(/\/$/, '') : entry.path).split('/')
      if (
        ++count > 10000 ||
        entry.path.length > 2048 ||
        parts.length > 64 ||
        !parts.every(safePart) ||
        parts.shift()?.toLowerCase() !== root ||
        (!dir && entry.type !== 'File' && entry.type !== 'OldFile') ||
        entry.linkpath ||
        !Number.isSafeInteger(entry.size) ||
        entry.size < 0
      )
        throw Error()
      if (
        dir ||
        dirs.some((p, i) => p !== parts[i]) ||
        parts.some((p) => ignored.has(p.toLowerCase()))
      ) {
        entry.resume()
        return
      }
      const relative = parts.slice(dirs.length).join('/')
      if (!relative || files.has(relative)) throw Error()
      const chunks: Buffer[] = []
      files.set(relative, chunks)
      entry.on('data', (data: Buffer) => chunks.push(data))
      entry.resume()
    })
    parser.on('end', resolve)
    parser.end(tar)
  })
  return files
}

function metadata(files: Map<string, Buffer[]>) {
  const bytes = Buffer.concat(files.get('package.json') ?? [])
  if (bytes.length > 512 * 1024) throw Error()
  const info = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes))
  const { name, version } = info
  if (
    !isCommunityPackage(name) ||
    typeof version !== 'string' ||
    !semver.valid(version) ||
    info.workspaces !== undefined ||
    info.overrides !== undefined
  )
    throw Error()
  // Require a standalone registry dependency graph, including optional peers.
  // Git, URL, workspace and local file specs must never reach npm from this archive.
  for (const field of [
    'dependencies',
    'optionalDependencies',
    'peerDependencies',
    'devDependencies',
  ]) {
    const deps = info[field]
    if (deps === undefined) continue
    if (!deps || typeof deps !== 'object' || Array.isArray(deps)) throw Error()
    for (const [pkg, range] of Object.entries(deps)) {
      if (
        !isCommunityPackage(pkg) ||
        typeof range !== 'string' ||
        !range.trim() ||
        range.length > 512 ||
        !semver.validRange(range)
      )
        throw Error()
    }
  }
  return { name: name as string, version }
}

/** Download an immutable codeload archive into a new, host-owned staging child. */
export async function stageGithubSource(
  pinnedSelector: string,
  directory: string,
): Promise<{ name: string; version: string }> {
  const { owner, repo, dirs, hash } = parseSelector(pinnedSelector)
  if (!hash) throw new AppError('INVALID_INPUT', 'Pin the GitHub commit before staging')
  const bytes = await download(
    'https://codeload.github.com/' + owner + '/' + repo + '/tar.gz/' + hash,
    maxCompressed,
    'application/octet-stream',
  )
  let created = false
  try {
    const files = await unpack(bytes, repo, hash, dirs)
    const info = metadata(files)
    await mkdir(directory, { mode: 0o700 })
    created = true
    for (const [relative, chunks] of files) {
      const path = join(directory, relative)
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      await writeFile(path, Buffer.concat(chunks), { flag: 'wx', mode: 0o600 })
    }
    return info
  } catch {
    if (created) await rm(directory, { recursive: true, force: true })
    throw installFailed()
  }
}
