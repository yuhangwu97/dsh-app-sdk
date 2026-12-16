import type { Script, Step } from './contracts/model.js'

export type { ModelRequest, Step, Script } from './contracts/model.js'
export { frames } from './runtime/script-frames.js'

export function scripted(...steps: Step[]): Script {
  return (_, index) => steps[index] ?? 'No more scripted steps'
}
