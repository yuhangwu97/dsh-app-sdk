/**
 * Capability layer: native web tools plus adopted DSH plugin tools under one
 * policy/authorization model. The capability subpath is the only public surface
 * for installing and calling capabilities; provider implementations stay behind
 * the CapabilityProvider contract.
 */
export type {
  CapabilityBlockedTool,
  CapabilityDescriptor,
  CapabilityHealth,
  CapabilityInvokeContext,
  CapabilityPolicy,
  CapabilityPolicyRule,
  CapabilityPolicyTenant,
  CapabilityProvider,
  CapabilitySource,
  CapabilityTool,
} from './types.js'
export {
  parseCapabilityPolicy,
  readCapabilityPolicy,
  writeCapabilityPolicy,
  isCapabilityAllowed,
  isCapabilityExposed,
  enableCapabilityTool,
  disableCapabilityTool,
} from './policy.js'
export {
  createCapabilityRuntime,
  type CapabilityCallOptions,
  type CapabilityRuntime,
  type CapabilityRuntimeOptions,
} from './registry.js'
export { nativeWebProvider } from './web-provider.js'
export { dshPluginProvider, type DshPluginProviderOptions } from './dsh-plugin.js'
export { capabilitiesCommand, capabilitiesUsage } from './cli.js'
export * from '../connectors/web.js'
export * from '../connectors/notify.js'
