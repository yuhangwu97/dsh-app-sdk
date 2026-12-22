import { parse } from 'yaml'

export function openApiYaml(source) {
  try {
    const doc = parse(source, {
      maxAliasCount: 0, stringKeys: true, schema: 'core', merge: false,
      resolveKnownTags: false, prettyErrors: false, logLevel: 'silent', strict: true, uniqueKeys: true,
    })
    if (doc?.openapi && doc?.paths) return JSON.stringify(doc)
  } catch { /* Never display parser errors containing document fragments. */ }
  throw Error('请检查 OpenAPI YAML 的结构、缩进和重复键。请展开别名后再导入。')
}
