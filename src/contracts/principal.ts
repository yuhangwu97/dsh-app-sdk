import { AppError } from './errors.js'

export type Principal = Readonly<{ tenant: string; user: string }>
export type Context = {
  principal: Principal
  signal: AbortSignal
  checkAccess?: () => Promise<void>
}

export function identity(value: Principal): Principal {
  if (
    !value ||
    typeof value.tenant !== 'string' ||
    !value.tenant.trim() ||
    typeof value.user !== 'string' ||
    !value.user.trim()
  )
    throw new AppError('DENIED')
  return Object.freeze({ tenant: value.tenant, user: value.user })
}
