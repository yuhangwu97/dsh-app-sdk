import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { Context } from '../contracts/principal.js'
import { readResponse } from '../runtime/response-json.js'
import { idInput, invalid, readConnector, type HttpConnectorPolicy } from './base.js'

const name = z.string().trim().min(1).max(256)
const user = z.object({ userid: idInput, name })
const department = z.object({ id: z.int().positive(), name, parentid: z.int().nonnegative() })

// Both directory APIs require the token in the query. Never log the URL or return upstream errors.
function directory(token: HttpConnectorPolicy['token'], kind: 'dingtalk' | 'wecom') {
  if (typeof token !== 'function') invalid()
  return async (id: string, { principal, signal }: Pick<Context, 'principal' | 'signal'>) => {
    const value = await token(principal, signal)
    if (typeof value !== 'string' || !/^[!-~]{1,8192}$/.test(value)) throw new AppError('DENIED')
    const ding = kind === 'dingtalk'
    const url = new URL(ding ? 'https://oapi.dingtalk.com/topapi/v2/user/get'
      : 'https://qyapi.weixin.qq.com/cgi-bin/department/get')
    url.searchParams.set('access_token', value)
    if (!ding) url.searchParams.set('id', id)
    signal.throwIfAborted()
    const result = await fetch(url, {
      signal, redirect: 'error', method: ding ? 'POST' : 'GET',
      headers: { accept: 'application/json', 'content-type': 'application/json; charset=utf-8' },
      body: ding ? JSON.stringify({ userid: id, language: 'zh_CN' }) : undefined,
    })
    if (result.status !== 200) {
      await result.body?.cancel().catch(() => {})
      throw new AppError([401, 403, 404].includes(result.status) ? 'DENIED' : 'TOOL_FAILED')
    }
    const reply = await readResponse(result, 256 * 1024)
    if (!reply || typeof reply !== 'object' || !('errcode' in reply)) throw new AppError('INVALID_OUTPUT')
    if (reply.errcode !== 0) throw new AppError('TOOL_FAILED')
    return reply
  }
}

/** Authorized DingTalk member lookup. Project only the matching user ID and display name. */
export function dingtalkUserTool(options: HttpConnectorPolicy) {
  const get = directory(options.token, 'dingtalk')
  return readConnector({
    ...options, output: z.object({ id: idInput, name }),
    async read(id, context) {
      const raw = await get(id, context)
      const reply = user.safeParse('result' in raw && raw.result)
      if (!reply.success || reply.data.userid !== id) throw new AppError('INVALID_OUTPUT')
      return { id, name: reply.data.name }
    },
  })
}

/** Authorized WeCom department lookup. Exclude leaders, contact details and member lists. */
export function wecomDepartmentTool(options: HttpConnectorPolicy) {
  const get = directory(options.token, 'wecom')
  return readConnector({
    ...options, output: z.object({ id: idInput, name, parentId: z.int().nonnegative() }),
    async read(id, context) {
      if (!/^[1-9][0-9]{0,14}$/.test(id)) throw new AppError('INVALID_INPUT')
      const raw = await get(id, context)
      const reply = department.safeParse('department' in raw && raw.department)
      if (!reply.success || String(reply.data.id) !== id) throw new AppError('INVALID_OUTPUT')
      return { id, name: reply.data.name, parentId: reply.data.parentid }
    },
  })
}
