// Loads optional real framework devDependencies from guardrails/node_modules.
// Root `npm ci` does not install guardrails devDependencies; run
// `npm ci --prefix guardrails --ignore-scripts` to enable the real-adapter tests.
import { readFile } from 'node:fs/promises'

async function versionOf(path) {
  try {
    return JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8')).version
  } catch {
    return null
  }
}

export async function loadRealFrameworks() {
  const result = {
    available: { ai: false, langgraph: false },
    versions: {
      ai: await versionOf('../node_modules/ai/package.json'),
      langgraph: await versionOf('../node_modules/@langchain/langgraph/package.json'),
    },
    ai: null,
    aiTest: null,
    langgraph: null,
    errors: {},
  }
  try {
    result.ai = await import('ai')
    result.aiTest = await import('ai/test')
    result.available.ai = true
  } catch (error) {
    result.errors.ai = String(error?.code ?? error?.message ?? 'unavailable')
  }
  try {
    result.langgraph = await import('@langchain/langgraph')
    result.available.langgraph = true
  } catch (error) {
    result.errors.langgraph = String(error?.code ?? error?.message ?? 'unavailable')
  }
  return result
}
