import { createAgent, loadSkill } from '@yuhangwu97/dsh-app-sdk'
import { loadPlugins } from '@yuhangwu97/dsh-app-sdk/runtime'

// Only the host selects reviewed plugin code, instructions and a model endpoint.
const env = process.env
const plugins = env.DSH_PLUGIN_MANIFEST ? await loadPlugins(env.DSH_PLUGIN_MANIFEST) : []
const skills = env.DSH_SKILL ? [await loadSkill(env.DSH_SKILL)] : []
const input = process.argv.slice(2).join(' ').trim()
const online = env.USE_DEEPSEEK === '1'
if (online && env.DSH_APP_BASE_URL) throw Error('Choose one model route')
if (online && !env.DEEPSEEK_API_KEY?.trim()) throw Error('Set DEEPSEEK_API_KEY')
if (env.DSH_APP_BASE_URL && !env.DSH_APP_MODEL?.trim()) throw Error('Set DSH_APP_MODEL')
const model = online
  ? { apiKey: env.DEEPSEEK_API_KEY, name: env.DSH_APP_MODEL }
  : env.DSH_APP_BASE_URL
    ? {
        protocol: 'openai',
        baseURL: env.DSH_APP_BASE_URL,
        name: env.DSH_APP_MODEL,
        apiKey: env.DSH_APP_API_KEY,
      }
    : undefined

const agent = createAgent({ model, plugins, skills })
if (!input) {
  console.log(JSON.stringify({ ...(await agent.ready()), skills: skills.map((s) => s.name) }))
} else {
  if (!model) throw Error('Set USE_DEEPSEEK=1 or configure DSH_APP_BASE_URL and DSH_APP_MODEL')
  // Replace this local example identity with the result of your own authentication.
  const result = await agent.run(input, { tenant: 'local', user: 'developer' })
  console.log(result.text)
}
