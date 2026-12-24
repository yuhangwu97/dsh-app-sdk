export { searchPlugins, loadProfilePlugins } from './plugins/catalog.js'
export { searchPluginMarket, type MarketMatch } from './plugins/market.js'
export * from './plugins/call.js'
export * from './plugins/batch.js'
export {
  searchCommunityPlugins,
  defaultCommunityIndex,
  dshWorksIndex,
  type CommunityPluginMatch,
  type CommunitySearchOptions,
} from './plugins/community-search.js'
export {
  searchGithubPlugins,
  defaultGithubIndex,
  type GithubPluginMatch,
  type GithubSearchOptions,
} from './plugins/github-search.js'
export {
  installCommunityPlugin,
  restoreCommunityPlugins,
  type CommunityInstallOptions,
} from './plugins/community-install.js'
export { searchPluginDirectory, type PluginDirectoryOptions } from './plugins/directory.js'
export {
  rollbackPlugin,
  pluginRegistry,
  pluginHistory,
  type PluginRollbackOptions,
  type PluginInstallKind,
  type Registry,
  type RegistryRecord,
  type RegistryHistoryEntry,
} from './plugins/registry.js'
export * from './plugins/verify.js'
export * from './pilots.js'
export { startAppDebugger, type DebugTarget } from './debug.js'
export { addSkillCommand } from './ecosystem.js'
export { addMcpCommand } from './mcp-add.js'
export { migrateCommand } from './migrate.js'
