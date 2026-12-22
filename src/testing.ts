import type { Script, Step } from './contracts/model.js'

export type { ModelRequest, Step, Script } from './contracts/model.js'
export type { CassetteMode, CassetteModelOptions, CassetteUpstream } from './runtime/cassette.js'
export { frames } from './runtime/script-frames.js'
export { cassetteModel, recordModel, replayModel, expectToolCall } from './runtime/cassette.js'

export function scripted(...steps: Step[]): Script {
  return (_, index) => steps[index] ?? 'No more scripted steps'
}
