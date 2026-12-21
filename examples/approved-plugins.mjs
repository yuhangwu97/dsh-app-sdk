// From a trusted project directory, after reviewing and installing dsh-calc-tool@0.1.0.
// This example runs third-party code. It neither installs packages nor calls a hosted model.
import { loadApprovedPlugins } from '@yuhangwu97/dsh-app-sdk/runtime'
import { callPluginTool } from '@yuhangwu97/dsh-app-sdk/tooling'

if (process.argv.length !== 3 || process.argv[2] !== '--trust') {
  throw new Error('Review the plugin, dependencies and plugins.json before running with --trust')
}

const plugins = await loadApprovedPlugins('./plugins.json', {
  trust: true,
  allow: { 'dsh-calc-tool@0.1.0': ['calc'] },
})

// The same plugins array can be passed to createAgent({ model, plugins }).
const receipt = await callPluginTool(plugins, 'calc', { expression: '17 * 23' })
console.log(receipt)
