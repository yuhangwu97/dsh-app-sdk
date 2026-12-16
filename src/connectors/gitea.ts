import { z } from 'zod'
import { AppError } from '../contracts/errors.js'
import type { BusinessTool } from '../contracts/tool.js'
import {
  endpoint,
  getJson,
  idInput,
  invalid,
  readConnector,
  type HttpConnectorPolicy,
} from './base.js'

const title = z.string().max(1024)
const issueReply = z.object({
  number: z.int().positive(),
  title,
  state: z.enum(['open', 'closed']),
  pull_request: z.null().optional(),
  repository: z.object({ full_name: z.string() }).optional(),
})

export interface GiteaIssueOptions extends HttpConnectorPolicy {
  baseURL: string
  owner: string
  repo: string
}

/** One fixed Gitea repository. Excludes pull requests and the free-form issue body. */
export function giteaIssueTool(options: GiteaIssueOptions): BusinessTool {
  const { owner, repo } = options
  if (!idInput.safeParse(owner).success || !idInput.safeParse(repo).success) invalid()
  const base = endpoint(options.baseURL) + '/api/v1/repos/' + owner + '/' + repo + '/issues/'
  const get = getJson(options.token, 'token')
  return readConnector({
    ...options,
    output: issueReply.pick({ number: true, title: true, state: true }),
    async read(id, ctx) {
      if (!/^[1-9][0-9]{0,14}$/.test(id)) throw new AppError('INVALID_INPUT')
      const reply = issueReply.safeParse(await get(base + id, ctx))
      if (
        !reply.success ||
        String(reply.data.number) !== id ||
        (reply.data.repository && reply.data.repository.full_name !== owner + '/' + repo)
      )
        throw new AppError('INVALID_OUTPUT')
      return reply.data
    },
  })
}
