import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { BusinessTool } from '../contracts/tool.js'
import { getJson, idInput, readConnector, type HttpConnectorPolicy } from './base.js'

const title = z.string().max(1024)
const feishuReply = z.object({
  code: z.literal(0),
  data: z.object({
    document: z.object({
      document_id: idInput,
      title,
      revision_id: z.int().nonnegative(),
    }),
  }),
})

/** Feishu Docx metadata only. The token callback must supply a valid access token. */
export function feishuDocumentTool(options: HttpConnectorPolicy): BusinessTool {
  const get = getJson(options.token, 'Bearer')
  return readConnector({
    ...options,
    output: z.object({ id: idInput, title, revision: z.int().nonnegative() }),
    async read(id, ctx) {
      if (!/^[A-Za-z0-9]{27}$/.test(id)) throw new AppError('INVALID_INPUT')
      const raw = await get('https://open.feishu.cn/open-apis/docx/v1/documents/' + id, ctx)
      const reply = feishuReply.safeParse(raw)
      if (!reply.success || reply.data.data.document.document_id !== id)
        throw new AppError('INVALID_OUTPUT')
      const document = reply.data.data.document
      return { id, title: document.title, revision: document.revision_id }
    },
  })
}
