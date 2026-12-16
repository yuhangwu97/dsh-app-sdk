import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { BusinessTool } from '../contracts/tool.js'
import {
  endpoint,
  getJson,
  invalid,
  readConnector,
  segment,
  type HttpConnectorPolicy,
} from './base.js'

export interface OpenApiGetOptions extends HttpConnectorPolicy {
  baseURL: string
  /** Local OpenAPI 3.x object. Select one path explicitly, ignoring servers and external refs. */
  document: unknown
  path: string
  operationId: string
  output: z.ZodObject
}

const getPath = z.object({
  $ref: z.undefined().optional(),
  parameters: z.undefined().optional(),
  get: z.object({
    operationId: z.string().min(1),
    requestBody: z.undefined().optional(),
    parameters: z.tuple([
      z.object({
        name: z.literal('id'),
        in: z.literal('path'),
        required: z.literal(true),
        schema: z.object({ type: z.literal('string') }),
      }),
    ]),
  }),
})

/** A deliberately narrow OpenAPI profile: GET a single record with a string ID. */
export function openApiGetTool(options: OpenApiGetOptions): BusinessTool {
  const { document, path, operationId } = options
  const spec = z
    .object({
      openapi: z.string().regex(/^3\.\d+\.\d+$/),
      paths: z.record(z.string(), z.unknown()),
    })
    .safeParse(document)
  if (
    !spec.success ||
    typeof path !== 'string' ||
    !path.startsWith('/') ||
    !Object.hasOwn(spec.data.paths, path)
  )
    invalid()
  const parts = path.slice(1).split('/')
  if (
    parts.filter((p) => p === '{id}').length !== 1 ||
    parts.some((p) => p !== '{id}' && !segment.test(p))
  )
    invalid()
  const route = getPath.safeParse(spec.data.paths[path])
  if (!route.success || route.data.get.operationId !== operationId) invalid()
  const base = endpoint(options.baseURL)
  const get = getJson(options.token, 'Bearer')
  return readConnector({
    ...options,
    async read(id, ctx) {
      const raw = await get(base + path.replace('{id}', id), ctx)
      if (!raw || typeof raw !== 'object' || !('id' in raw) || raw.id !== id)
        throw new AppError('INVALID_OUTPUT')
      return raw
    },
  })
}
