import { createRequire } from 'node:module'
import { requireDsh } from './dependencies.js'

export type DshAppBoot = typeof import('@deepseek-ai/dsh-app-boot')

/** Load DSH's profile/bundle compatibility package from the optional dependency. */
export async function loadDshAppBoot(): Promise<DshAppBoot> {
  return import('@deepseek-ai/dsh-app-boot')
}

/** Synchronous ESM require used by synchronous catalog/market helpers. */
export function loadDshAppBootSync(): DshAppBoot {
  return requireDsh<DshAppBoot>('@deepseek-ai/dsh-app-boot')
}

/**
 * Resolve a bundle directory from the exact DSH installation that owns the SDK
 * client, without depending on the caller's cwd or plugin directory.
 */
export async function resolveBundleDirFor(pkg: string, profile: string): Promise<string> {
  const { resolveBundleDir } = await loadDshAppBoot()
  const client = createRequire(import.meta.url).resolve('@deepseek-ai/dsh-sdk-client/package.json')
  const anchor = createRequire(client).resolve('@deepseek-ai/dsh/package.json')
  return resolveBundleDir('dsh', pkg, anchor, profile)
}
