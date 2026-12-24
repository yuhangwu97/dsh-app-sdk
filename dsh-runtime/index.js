/**
 * DSH runtime package for DSH App SDK.
 *
 * This package intentionally exports only metadata. Its value is its dependency
 * tree: installing it next to @yuhangwu97/dsh-app-sdk places the pinned
 * @deepseek-ai/* packages in node_modules so the core adapter can resolve them
 * for DSH mode (scripted legacy models, DSH plugins and the capability worker).
 */
export const DSH_RUNTIME_VERSION = '0.3.0-rc.4'

/** The pinned @deepseek-ai runtime packages installed with this adapter. */
export const DSH_RUNTIME_PACKAGES = Object.freeze([
  '@deepseek-ai/dsh-app-boot',
  '@deepseek-ai/dsh-credentials',
  '@deepseek-ai/dsh-llm-pi-ai',
  '@deepseek-ai/dsh-plugin-market-index',
  '@deepseek-ai/dsh-sdk-client',
  '@deepseek-ai/dsh-tool-web',
  '@deepseek-ai/dsh-tools',
  '@deepseek-ai/dsh-web-fetch-http',
])
