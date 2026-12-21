import { loadPlugins } from '@yuhangwu97/dsh-app-sdk/runtime'

const plugins = await loadPlugins(new URL('./plugins.json', import.meta.url))
export const calculator = plugins.find((plugin) => plugin.id === 'calculator')
export const clock = plugins.find((plugin) => plugin.id === 'clock')
