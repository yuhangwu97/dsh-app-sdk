import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { openapi } from '@yuhangwu97/dsh-app-sdk/app'

// Review changes to paths, parameters, model-visible descriptions and fields before regenerating.
const file = fileURLToPath(new URL("../../openapi-wizard/orders.json", import.meta.url))
const selection = {
  "include": [
    "getOrder",
    "listOrders"
  ],
  "fields": {
    "getOrder": [
      "id",
      "status"
    ],
    "listOrders": [
      "id",
      "status"
    ]
  },
  "responsePath": {
    "listOrders": [
      "data",
      "items"
    ]
  }
}

/** @param {Pick<import('@yuhangwu97/dsh-app-sdk/app').OpenApiOptions, 'tenant' | 'baseURL' | 'headers'> &
 *   Partial<Pick<import('@yuhangwu97/dsh-app-sdk/app').OpenApiOptions, 'authorize'>>} host
 */
export async function createTools({ tenant, baseURL, authorize = () => false, headers }) {
  const bytes = await readFile(file)
  if (createHash('sha256').update(bytes).digest('hex') !== '7ccaf4faf261c48ec057f3741b9318242c6bd0cfd894b71fbf6ebe63bcfbf16a')
    throw new Error('OpenAPI document changed. Review it and regenerate the integration.')
  return openapi({
    ...selection, spec: JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes)), tenant, baseURL, authorize, headers,
  })
}
