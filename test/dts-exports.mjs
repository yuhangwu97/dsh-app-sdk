import fs from 'node:fs'
import path from 'node:path'

/** Collect exported value/type names from a .d.ts file (following relative star/named re-exports). */
export function collectDtsExports(file, seen = new Set()) {
  const values = new Set()
  const types = new Set()
  const abs = path.resolve(file)
  if (seen.has(abs)) return { values, types }
  seen.add(abs)
  let source
  try {
    source = fs.readFileSync(abs, 'utf8')
  } catch {
    return { values, types }
  }
  // Strip block and line comments so prose does not look like declarations.
  source = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
  const add = (name, isType, statementTypeOnly) => {
    const clean = name.trim()
    if (!clean) return
    const isTypeEntry = statementTypeOnly || isType
    if (isTypeEntry) types.add(clean)
    else values.add(clean)
  }
  const resolveSpec = (spec) => {
    if (!spec.startsWith('.')) return null
    const base = path.resolve(path.dirname(abs), spec)
    if (base.endsWith('.d.ts')) return base
    if (base.endsWith('.js')) return base.slice(0, -3) + '.d.ts'
    if (base.endsWith('.mjs')) return base.slice(0, -4) + '.d.mts'
    return base + '.d.ts'
  }
  // Named re-exports from another module.
  for (const match of source.matchAll(/export\s+(type\s+)?\{([^}]*)\}\s+from\s+['"]([^'"]+)['"]/g)) {
    const statementTypeOnly = Boolean(match[1])
    for (const raw of match[2].split(',')) {
      const entry = raw.trim()
      if (!entry) continue
      const parts = entry.replace(/^type\s+/, '').split(/\s+as\s+/)
      const exported = (parts[1] ?? parts[0]).trim()
      add(exported, /^type\s+/.test(entry), statementTypeOnly)
    }
  }
  // Star re-exports.
  for (const match of source.matchAll(/export\s+(type\s+)?\*\s+from\s+['"]([^'"]+)['"]/g)) {
    const statementTypeOnly = Boolean(match[1])
    const target = resolveSpec(match[2])
    if (!target) continue
    const nested = collectDtsExports(target, seen)
    for (const name of nested.types) types.add(name)
    if (!statementTypeOnly) for (const name of nested.values) values.add(name)
  }
  // Local named export lists without `from`.
  for (const match of source.matchAll(/export\s+(type\s+)?\{([^}]*)\}(?!\s*from)/g)) {
    const statementTypeOnly = Boolean(match[1])
    for (const raw of match[2].split(',')) {
      const entry = raw.trim()
      if (!entry) continue
      const parts = entry.replace(/^type\s+/, '').split(/\s+as\s+/)
      const exported = (parts[1] ?? parts[0]).trim()
      add(exported, /^type\s+/.test(entry), statementTypeOnly)
    }
  }
  // Local declarations.
  for (const match of source.matchAll(/export\s+(?:declare\s+)?(const|let|var|function|class|interface|type|enum|namespace)\s+([A-Za-z_$][\w$]*)/g)) {
    const kind = match[1]
    const name = match[2]
    if (kind === 'interface' || kind === 'type') add(name, true, false)
    else if (kind === 'class' || kind === 'enum') {
      values.add(name)
      types.add(name)
    } else values.add(name)
  }
  return { values, types }
}
