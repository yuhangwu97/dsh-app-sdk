import { createRequire } from 'node:module'

/** Read the installed SDK package version without hardcoding a release number. */
export function sdkVersion(): string {
  try {
    const version = createRequire(import.meta.resolve('@yuhangwu97/dsh-app-sdk'))('../package.json').version
    return typeof version === 'string' ? version : '0.0.0'
  } catch {
    return '0.0.0'
  }
}
