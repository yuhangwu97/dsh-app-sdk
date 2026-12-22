// DSH loads this module in the child. Handlers and user identity stay in the host.
import { defineTool } from '@deepseek-ai/dsh-tools'
export const name = 'business-tools'
export const inject = ['tools']

export function apply(ctx, config) {
  for (const spec of config.tools) {
    ctx.effect(() =>
      ctx.tools.register(
        defineTool({
          ...spec,
          output: {
            schema: { type: 'string' },
            render: (_, value) => [{ type: 'text', text: value }],
          },
          async execute(args, exec) {
            const response = await fetch(process.env.APP_BRIDGE + '/invoke', {
              method: 'POST',
              redirect: 'error',
              signal: exec.signal,
              headers: {
                authorization: 'Bearer ' + process.env.APP_TOKEN,
                'content-type': 'application/json',
              },
              body: JSON.stringify({ name: spec.name, args }),
            })
            if (!response.ok) throw new Error('Host rejected tool call')
            return response.text()
          },
        }),
      ),
    )
  }
}
