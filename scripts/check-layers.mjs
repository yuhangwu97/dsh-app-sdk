#!/usr/bin/env node
/**
 * Automated architecture layering & circular-dependency guard for dsh-app-sdk.
 *
 * Zero external dependencies — pure Node.js >= 24 ESM.
 *
 * Usage:
 *   node scripts/check-layers.mjs [--src <dir>] [--json]
 *
 * Guards enforced:
 *   - runtime/type circular dependencies and layer/entrypoint boundaries
 *   - src/index.ts must not import tooling/** or knowledge/adapters/postgres*
 *   - @deepseek-ai/* bare imports only from runtime/dsh-adapter/** and native.ts
 *   - intra-layer isolation rules (runner isolation, knowledge sync/ingestion)
 *
 * Exit codes:
 *   0 — All architecture layering and acyclicity checks passed.
 *   1 — One or more circular dependencies, layer violations, entrypoint
 *       boundary violations, forbidden rule violations, bare-package import
 *       boundary violations, unclassified files, or unresolved imports found.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const CODE_EXTENSIONS = new Set(['.ts', '.js', '.mts', '.mjs', '.cts', '.cjs'])
const PROMISE_METHODS = new Set(['then', 'catch', 'finally'])

/**
 * Declarative 5-layer architecture matrix (locked to @architect blueprint #6).
 *
 * Layer hierarchy:
 *   L0:  src/contracts/**
 *   L1:  src/runtime/**
 *   L2a: src/orchestration/**  (no cross-pillar L2 imports)
 *   L2b: src/knowledge/**      (no cross-pillar L2 imports)
 *   L2c: src/connectors/**     (no cross-pillar L2 imports)
 *   L3a: src/governance/**     (never imports gateway/**)
 *   L3b: src/gateway/**        (one-way gateway -> governance)
 *   L4:  src/tooling/**
 *
 * Root entrypoints (ONLY 4 files allowed directly under src/):
 *   - src/index.ts   -> L0..L4 production layers, but never testing/cli/native and
 *                       never tooling/** or knowledge/adapters/postgres* (slim entry;
 *                       guarded by forbiddenRules); never imported
 *   - src/testing.ts -> contracts, runtime (never imported by any file under src/)
 *   - src/native.ts  -> external only (allowed: []; never imported)
 *   - src/cli.ts     -> tooling only (never imported)
 *
 * Upstream package boundary:
 *   - `@deepseek-ai/*` bare imports are only allowed from runtime/dsh-adapter/**
 *     and the native root entrypoint (src/native.ts). Runtime and tooling code
 *     must go through adapter wrappers; every other layer and root entrypoint
 *     must remain free of upstream DeepSeek Harness packages.
 */
export const DEFAULT_LAYER_CONFIG = {
  /** Directory-based layers (first path segment under src/). */
  layers: {
    contracts: {
      level: 0,
      label: 'L0:contracts',
      allowed: ['contracts'],
    },
    runtime: {
      level: 1,
      label: 'L1:runtime',
      allowed: ['contracts', 'runtime'],
    },
    orchestration: {
      level: 2,
      label: 'L2:orchestration',
      allowed: ['contracts', 'runtime', 'orchestration'],
    },
    knowledge: {
      level: 2,
      label: 'L2:knowledge',
      allowed: ['contracts', 'runtime', 'knowledge'],
    },
    connectors: {
      level: 2,
      label: 'L2:connectors',
      allowed: ['contracts', 'runtime', 'connectors'],
    },
    governance: {
      level: 3,
      label: 'L3:governance',
      allowed: ['contracts', 'runtime', 'orchestration', 'knowledge', 'connectors', 'governance'],
    },
    gateway: {
      level: 3,
      label: 'L3:gateway',
      allowed: [
        'contracts',
        'runtime',
        'orchestration',
        'knowledge',
        'connectors',
        'governance',
        'gateway',
      ],
    },
    tooling: {
      level: 4,
      label: 'L4:tooling',
      allowed: [
        'contracts',
        'runtime',
        'orchestration',
        'knowledge',
        'connectors',
        'governance',
        'gateway',
        'tooling',
      ],
    },
  },

  /**
   * Allowed root entrypoints directly under src/ and their permitted internal targets.
   * No layer or entrypoint may import any `entrypoint:*` zone.
   */
  entrypoints: {
    'index.ts': {
      zone: 'entrypoint:index',
      label: 'entrypoint:index.ts',
      allowed: [
        'contracts',
        'runtime',
        'orchestration',
        'knowledge',
        'connectors',
        'governance',
        'gateway',
        'tooling',
      ],
    },
    'testing.ts': {
      zone: 'entrypoint:testing',
      label: 'entrypoint:testing.ts',
      allowed: ['contracts', 'runtime'],
    },
    'native.ts': {
      zone: 'entrypoint:native',
      label: 'entrypoint:native.ts',
      allowed: [],
    },
    'cli.ts': {
      zone: 'entrypoint:cli',
      label: 'entrypoint:cli.ts',
      allowed: ['tooling'],
    },
  },

  /**
   * Extra intra-layer guard rules enforcing sub-module isolation invariants.
   */
  forbiddenRules: [
    {
      id: 'runner-isolation',
      description:
        'runtime/runner.ts must not import runtime/dsh-plugin.ts, runtime/agent.ts, or runtime/plugin-loader.ts',
      from: ['runtime/runner.ts'],
      to: ['runtime/dsh-plugin.ts', 'runtime/agent.ts', 'runtime/plugin-loader.ts'],
    },
    {
      id: 'knowledge-sync-no-adapters',
      description:
        'knowledge/{sync,ingestion,sync-batch}.ts must not import knowledge/adapters/**',
      from: ['knowledge/sync.ts', 'knowledge/ingestion.ts', 'knowledge/sync-batch.ts'],
      toPrefixes: ['knowledge/adapters/'],
    },
    {
      id: 'root-entry-no-tooling-or-postgres',
      description:
        'root entry src/index.ts must not import tooling/** or knowledge/adapters/postgres* (use the ./tooling and ./postgres subpaths)',
      from: ['index.ts'],
      toPrefixes: ['tooling/', 'knowledge/adapters/postgres'],
    },
  ],

  /**
   * Bare-package import boundary for upstream DeepSeek Harness packages.
   * Any import specifier starting with `specifierPrefix` is only permitted from
   * `allowedFrom` (`dir/` matches a subtree; a bare filename matches a root entry).
   */
  deepseekImports: {
    id: 'deepseek-ai-import-boundary',
    description:
      '@deepseek-ai/* bare imports are allowed only from runtime/dsh-adapter/** and root entrypoint native.ts',
    specifierPrefix: '@deepseek-ai/',
    allowedFrom: ['runtime/dsh-adapter/', 'native.ts'],
  },
}

// ---------------------------------------------------------------------------
// Lexer / Tokenizer (zero-dep JS/TS scanner)
// ---------------------------------------------------------------------------

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'delete',
  'void',
  'typeof',
  'yield',
  'await',
  'in',
  'instanceof',
  'of',
  'new',
  'else',
  'do',
  'export',
  'default',
])

function isIdentStart(ch) {
  const code = ch.charCodeAt(0)
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 || // _
    code === 36 || // $
    code > 127
  )
}

function isIdentPart(ch) {
  const code = ch.charCodeAt(0)
  return isIdentStart(ch) || (code >= 48 && code <= 57)
}

function canPrecedeRegex(prevToken) {
  if (!prevToken) return true
  if (prevToken.type === 'ident') {
    return REGEX_PRECEDING_KEYWORDS.has(prevToken.value)
  }
  if (prevToken.type === 'string' || prevToken.type === 'number') {
    return false
  }
  if (prevToken.type === 'punct') {
    return prevToken.value !== ')' && prevToken.value !== ']' && prevToken.value !== '++' && prevToken.value !== '--'
  }
  return true
}

/**
 * Tokenize TypeScript/JavaScript source into a flat stream of significant tokens
 * (comments stripped; strings, template literals, and regex literals handled safely).
 *
 * @param {string} source
 * @returns {Array<{ type: 'ident'|'string'|'number'|'punct'|'other', value: string, line: number }>}
 */
export function tokenize(source) {
  const tokens = []
  const len = source.length
  let i = 0
  let line = 1
  /** Stack of brace depths for nested `${...}` inside template literals. */
  const templateBraceStack = []

  const readString = (quote) => {
    const startLine = line
    i += 1 // skip opening quote
    let value = ''
    while (i < len) {
      const ch = source[i]
      if (ch === '\\') {
        if (i + 1 < len) {
          const next = source[i + 1]
          if (next === '\n') line += 1
          value += next
          i += 2
          continue
        }
        i += 1
        break
      }
      if (ch === quote) {
        i += 1
        break
      }
      if (ch === '\n') line += 1
      value += ch
      i += 1
    }
    tokens.push({ type: 'string', value, line: startLine })
  }

  const readTemplateChunk = (isHead) => {
    const startLine = line
    let value = ''
    while (i < len) {
      const ch = source[i]
      if (ch === '\\') {
        if (i + 1 < len) {
          const next = source[i + 1]
          if (next === '\n') line += 1
          value += next
          i += 2
          continue
        }
        i += 1
        break
      }
      if (ch === '`') {
        i += 1
        if (isHead) {
          // Pure no-substitution template literal — treat as string token.
          tokens.push({ type: 'string', value, line: startLine })
        } else {
          tokens.push({ type: 'other', value: '`', line: startLine })
        }
        return
      }
      if (ch === '$' && source[i + 1] === '{') {
        i += 2
        tokens.push({ type: 'other', value: '${', line: startLine })
        templateBraceStack.push(0)
        return
      }
      if (ch === '\n') line += 1
      value += ch
      i += 1
    }
  }

  while (i < len) {
    const ch = source[i]

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\f' || ch === '\v') {
      i += 1
      continue
    }
    if (ch === '\n') {
      line += 1
      i += 1
      continue
    }

    // Line comment or hashbang
    if ((ch === '/' && source[i + 1] === '/') || (ch === '#' && i === 0 && source[1] === '!')) {
      i += 2
      while (i < len && source[i] !== '\n') i += 1
      continue
    }

    // Block comment
    if (ch === '/' && source[i + 1] === '*') {
      i += 2
      while (i < len) {
        if (source[i] === '*' && source[i + 1] === '/') {
          i += 2
          break
        }
        if (source[i] === '\n') line += 1
        i += 1
      }
      continue
    }

    // Regex literal vs division operator
    if (ch === '/') {
      const prev = tokens[tokens.length - 1]
      if (canPrecedeRegex(prev)) {
        const startLine = line
        i += 1
        let inClass = false
        while (i < len) {
          const c = source[i]
          if (c === '\\') {
            i += 2
            continue
          }
          if (c === '\n') {
            // Unterminated regex — bail safely
            line += 1
            i += 1
            break
          }
          if (c === '[') inClass = true
          else if (c === ']') inClass = false
          else if (c === '/' && !inClass) {
            i += 1
            while (i < len && isIdentPart(source[i])) i += 1
            break
          }
          i += 1
        }
        tokens.push({ type: 'other', value: '/regex/', line: startLine })
        continue
      }
      tokens.push({ type: 'punct', value: '/', line })
      i += 1
      continue
    }

    // Strings
    if (ch === "'" || ch === '"') {
      readString(ch)
      continue
    }

    // Template literal head
    if (ch === '`') {
      i += 1
      readTemplateChunk(true)
      continue
    }

    // Track braces when inside a template literal `${ ... }`
    if (templateBraceStack.length > 0) {
      if (ch === '{') {
        templateBraceStack[templateBraceStack.length - 1] += 1
        tokens.push({ type: 'punct', value: '{', line })
        i += 1
        continue
      }
      if (ch === '}') {
        const depth = templateBraceStack[templateBraceStack.length - 1]
        if (depth === 0) {
          templateBraceStack.pop()
          i += 1
          readTemplateChunk(false)
          continue
        }
        templateBraceStack[templateBraceStack.length - 1] = depth - 1
        tokens.push({ type: 'punct', value: '}', line })
        i += 1
        continue
      }
    }

    // Identifiers / keywords
    if (isIdentStart(ch)) {
      const start = i
      const startLine = line
      i += 1
      while (i < len && isIdentPart(source[i])) i += 1
      tokens.push({ type: 'ident', value: source.slice(start, i), line: startLine })
      continue
    }

    // Numbers
    if (ch >= '0' && ch <= '9') {
      const start = i
      const startLine = line
      i += 1
      while (i < len && (isIdentPart(source[i]) || source[i] === '.')) i += 1
      tokens.push({ type: 'number', value: source.slice(start, i), line: startLine })
      continue
    }

    // Multi-char punctuators relevant to regex heuristic
    if ((ch === '+' && source[i + 1] === '+') || (ch === '-' && source[i + 1] === '-')) {
      tokens.push({ type: 'punct', value: ch + ch, line })
      i += 2
      continue
    }

    // Single-char punctuators
    tokens.push({ type: 'punct', value: ch, line })
    i += 1
  }

  return tokens
}

// ---------------------------------------------------------------------------
// Import / Re-export Parser
// ---------------------------------------------------------------------------

/**
 * Inspect named specifiers inside `{ ... }` and classify whether the list is
 * purely type-only (`{ type A, type B }`) or contains at least one runtime binding.
 *
 * @param {Array<{ type: string, value: string }>} tokens
 * @param {number} openBraceIndex Index of `{`
 * @returns {{ closeIndex: number, hasRuntime: boolean, hasType: boolean } | null}
 */
function parseNamedSpecifiers(tokens, openBraceIndex) {
  let i = openBraceIndex + 1
  const items = []
  let current = []

  while (i < tokens.length) {
    const tok = tokens[i]
    if (tok.type === 'punct' && tok.value === '}') {
      if (current.length > 0) items.push(current)
      let hasRuntime = false
      let hasType = false
      for (const item of items) {
        const isTypeOnly =
          item.length >= 2 &&
          item[0].type === 'ident' &&
          item[0].value === 'type' &&
          !(item.length === 3 && item[1].type === 'ident' && item[1].value === 'as')
        if (isTypeOnly) hasType = true
        else hasRuntime = true
      }
      return { closeIndex: i, hasRuntime, hasType }
    }
    if (tok.type === 'punct' && tok.value === ',') {
      if (current.length > 0) {
        items.push(current)
        current = []
      }
      i += 1
      continue
    }
    // Bail if unexpected structural token appears (e.g. `{` inside a block, not an import list)
    if (tok.type === 'punct' && (tok.value === '{' || tok.value === ';' || tok.value === '(')) {
      return null
    }
    current.push(tok)
    i += 1
  }
  return null
}

function isKeyword(tok, word) {
  return tok != null && tok.type === 'ident' && tok.value === word
}

function isPunct(tok, symbol) {
  return tok != null && tok.type === 'punct' && tok.value === symbol
}

/**
 * Parse all ES static imports, re-exports, dynamic `import()` calls, and
 * TypeScript `import('...').Type` type queries from TS/JS source code.
 *
 * @param {string} source
 * @returns {Array<{
 *   specifier: string,
 *   kind: 'runtime' | 'dynamic' | 'type',
 *   statement: 'import' | 'export' | 'dynamic-import' | 'import-type',
 *   line: number,
 * }>}
 */
export function parseImports(source) {
  const tokens = tokenize(source)
  const results = []
  const n = tokens.length

  for (let i = 0; i < n; i++) {
    const tok = tokens[i]
    const prev = i > 0 ? tokens[i - 1] : null

    // Ignore property accesses like `obj.import(...)` or `obj.export`
    if (isPunct(prev, '.')) continue

    // -----------------------------------------------------------------------
    // 1. Dynamic `import('spec')` or TypeScript `import('spec').Type`
    // -----------------------------------------------------------------------
    if (isKeyword(tok, 'import') && isPunct(tokens[i + 1], '(')) {
      const arg = tokens[i + 2]
      if (arg && arg.type === 'string') {
        // Find matching ')'
        let depth = 1
        let j = i + 2
        while (j < n && depth > 0) {
          if (isPunct(tokens[j], '(')) depth += 1
          else if (isPunct(tokens[j], ')')) depth -= 1
          if (depth > 0) j += 1
        }
        if (depth === 0) {
          const after = tokens[j + 1]
          const afterDot = tokens[j + 2]
          const isTypeOf = isKeyword(prev, 'typeof')
          const isAsCast = isKeyword(prev, 'as') || isKeyword(prev, 'satisfies')
          const isTypeMemberAccess =
            isPunct(after, '.') &&
            afterDot?.type === 'ident' &&
            !PROMISE_METHODS.has(afterDot.value)

          if (isTypeOf || isAsCast || isTypeMemberAccess) {
            results.push({
              specifier: arg.value,
              kind: 'type',
              statement: 'import-type',
              line: tok.line,
            })
          } else {
            results.push({
              specifier: arg.value,
              kind: 'dynamic',
              statement: 'dynamic-import',
              line: tok.line,
            })
          }
          i = j
          continue
        }
      }
      continue
    }

    // -----------------------------------------------------------------------
    // 2. Static `import ...` declaration
    // -----------------------------------------------------------------------
    if (isKeyword(tok, 'import')) {
      const next = tokens[i + 1]
      if (!next) continue
      // Skip `import.meta` and object key `{ import: ... }`
      if (isPunct(next, '.') || isPunct(next, ':')) continue

      // Side-effect import: `import './mod.js'`
      if (next.type === 'string') {
        results.push({
          specifier: next.value,
          kind: 'runtime',
          statement: 'import',
          line: tok.line,
        })
        i += 1
        continue
      }

      let cursor = i + 1
      let statementTypeOnly = false

      // `import type { A } from ...` / `import type A from ...` / `import type * as A from ...`
      // NOTE: `import type from './mod.js'` is a runtime default import named `type`.
      if (
        isKeyword(tokens[cursor], 'type') &&
        !isKeyword(tokens[cursor + 1], 'from') &&
        !isPunct(tokens[cursor + 1], ',')
      ) {
        statementTypeOnly = true
        cursor += 1
      }

      let hasRuntime = false
      let hasType = false

      // Optional default import identifier (e.g. `import Foo from ...` or `import Foo, { ... } from ...`)
      if (tokens[cursor]?.type === 'ident' && !isKeyword(tokens[cursor], 'from')) {
        hasRuntime = true
        cursor += 1
        if (isPunct(tokens[cursor], ',')) {
          cursor += 1
        }
      }

      // Namespace import: `* as ns`
      if (isPunct(tokens[cursor], '*')) {
        hasRuntime = true
        cursor += 1
        if (isKeyword(tokens[cursor], 'as') && tokens[cursor + 1]?.type === 'ident') {
          cursor += 2
        }
      } else if (isPunct(tokens[cursor], '{')) {
        const parsed = parseNamedSpecifiers(tokens, cursor)
        if (!parsed) continue
        if (parsed.hasRuntime) hasRuntime = true
        if (parsed.hasType) hasType = true
        cursor = parsed.closeIndex + 1
      }

      if (isKeyword(tokens[cursor], 'from') && tokens[cursor + 1]?.type === 'string') {
        const kind = statementTypeOnly || (hasType && !hasRuntime) ? 'type' : 'runtime'
        results.push({
          specifier: tokens[cursor + 1].value,
          kind,
          statement: 'import',
          line: tok.line,
        })
        i = cursor + 1
        continue
      }
      continue
    }

    // -----------------------------------------------------------------------
    // 3. Static `export ... from 'spec'` re-exports
    // -----------------------------------------------------------------------
    if (isKeyword(tok, 'export')) {
      const next = tokens[i + 1]
      if (!next || isPunct(next, ':')) continue

      let cursor = i + 1
      let statementTypeOnly = false

      if (isKeyword(tokens[cursor], 'type')) {
        // Only treat as re-export candidate if followed by `*` or `{`
        if (isPunct(tokens[cursor + 1], '*') || isPunct(tokens[cursor + 1], '{')) {
          statementTypeOnly = true
          cursor += 1
        } else {
          continue
        }
      }

      let hasRuntime = false
      let hasType = false

      if (isPunct(tokens[cursor], '*')) {
        hasRuntime = true
        cursor += 1
        if (isKeyword(tokens[cursor], 'as') && tokens[cursor + 1]?.type === 'ident') {
          cursor += 2
        }
      } else if (isPunct(tokens[cursor], '{')) {
        const parsed = parseNamedSpecifiers(tokens, cursor)
        if (!parsed) continue
        if (parsed.hasRuntime) hasRuntime = true
        if (parsed.hasType) hasType = true
        cursor = parsed.closeIndex + 1
      } else {
        continue
      }

      if (isKeyword(tokens[cursor], 'from') && tokens[cursor + 1]?.type === 'string') {
        const kind = statementTypeOnly || (hasType && !hasRuntime) ? 'type' : 'runtime'
        results.push({
          specifier: tokens[cursor + 1].value,
          kind,
          statement: 'export',
          line: tok.line,
        })
        i = cursor + 1
        continue
      }
    }
  }

  return results
}

// ---------------------------------------------------------------------------
// File Discovery & Module Resolution
// ---------------------------------------------------------------------------

function toPosix(filePath) {
  return filePath.split(path.sep).join('/')
}

/**
 * Recursively collect all `.ts`/`.js`/`.mts`/`.mjs`/`.cts`/`.cjs` files under `dir`.
 *
 * @param {string} rootDir
 * @returns {string[]} Sorted POSIX relative paths (e.g. `contracts/core.ts`).
 */
export function collectSourceFiles(rootDir) {
  const files = []

  const walk = (currentDir) => {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const fullPath = path.join(currentDir, entry.name)
      if (entry.isDirectory()) {
        walk(fullPath)
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name)
        if (CODE_EXTENSIONS.has(ext) && !entry.name.endsWith('.d.ts')) {
          files.push(toPosix(path.relative(rootDir, fullPath)))
        }
      }
    }
  }

  walk(rootDir)
  files.sort()
  return files
}

/**
 * Resolve a relative import specifier from `fromRelPath` within `srcDir`.
 * Supports TypeScript NodeNext `.js` -> `.ts` mapping and directory index files.
 *
 * @param {string} fromRelPath POSIX path relative to srcDir
 * @param {string} specifier Raw import specifier
 * @param {Set<string>} allFiles Set of POSIX paths relative to srcDir
 * @param {string} srcDir Absolute path to src/
 * @returns {{ status: 'external' | 'resolved' | 'outside-src' | 'unresolved', target?: string }}
 */
export function resolveImportTarget(fromRelPath, specifier, allFiles, srcDir) {
  if (!specifier.startsWith('./') && !specifier.startsWith('../') && specifier !== '.' && specifier !== '..') {
    return { status: 'external' }
  }

  const fromDir = path.posix.dirname(fromRelPath)
  const rawJoined = path.posix.normalize(path.posix.join(fromDir, specifier))

  if (rawJoined === '..' || rawJoined.startsWith('../')) {
    // Allow non-code JSON/asset imports outside src/ if they exist on disk (e.g. ../package.json)
    if (rawJoined.endsWith('.json')) {
      const absAsset = path.resolve(srcDir, rawJoined)
      if (fs.existsSync(absAsset)) return { status: 'external' }
    }
    return { status: 'outside-src', target: rawJoined }
  }

  const candidates = []
  const ext = path.posix.extname(rawJoined)
  const stem = ext ? rawJoined.slice(0, -ext.length) : rawJoined

  if (ext === '.js') {
    candidates.push(`${stem}.ts`, `${stem}.js`, `${stem}.mts`, `${stem}.mjs`)
  } else if (ext === '.mjs') {
    candidates.push(`${stem}.mts`, `${stem}.mjs`)
  } else if (ext === '.cjs') {
    candidates.push(`${stem}.cts`, `${stem}.cjs`)
  } else if (ext) {
    candidates.push(rawJoined)
  } else {
    candidates.push(
      `${rawJoined}.ts`,
      `${rawJoined}.js`,
      `${rawJoined}.mts`,
      `${rawJoined}.mjs`,
      `${rawJoined}/index.ts`,
      `${rawJoined}/index.js`,
    )
  }

  for (const candidate of candidates) {
    if (allFiles.has(candidate)) {
      return { status: 'resolved', target: candidate }
    }
  }

  return { status: 'unresolved', target: rawJoined }
}

/**
 * Check whether a src/-relative file path matches one of the allowed path patterns.
 * Patterns ending in `/` match a directory subtree; other patterns match exactly.
 *
 * @param {string} relPath
 * @param {string[]} patterns
 * @returns {boolean}
 */
export function matchesAllowedPath(relPath, patterns) {
  return patterns.some((pattern) =>
    pattern.endsWith('/') ? relPath.startsWith(pattern) : relPath === pattern,
  )
}

// ---------------------------------------------------------------------------
// Layer Classification
// ---------------------------------------------------------------------------

/**
 * Classify a src/-relative POSIX file path into its architecture zone.
 *
 * @param {string} relPath
 * @param {typeof DEFAULT_LAYER_CONFIG} config
 * @returns {{ zone: string, label: string, allowed: string[], isEntrypoint: boolean } | null}
 */
export function classifyFile(relPath, config = DEFAULT_LAYER_CONFIG) {
  const parts = relPath.split('/')
  if (parts.length === 1) {
    const ep = config.entrypoints?.[relPath]
    if (!ep) return null
    return {
      zone: ep.zone,
      label: ep.label ?? ep.zone,
      allowed: ep.allowed,
      isEntrypoint: true,
    }
  }

  const topDir = parts[0]
  const layer = config.layers?.[topDir]
  if (!layer) return null
  return {
    zone: topDir,
    label: layer.label ?? topDir,
    allowed: layer.allowed,
    isEntrypoint: false,
  }
}

// ---------------------------------------------------------------------------
// Cycle Detection (Tarjan SCC + Elementary Cycles)
// ---------------------------------------------------------------------------

/**
 * Compute strongly connected components with Tarjan's algorithm.
 *
 * @param {Map<string, Set<string>>} adjacency
 * @returns {string[][]}
 */
function tarjanSCC(adjacency) {
  let index = 0
  const indices = new Map()
  const lowlink = new Map()
  const onStack = new Set()
  const stack = []
  const sccs = []

  const strongConnect = (v) => {
    indices.set(v, index)
    lowlink.set(v, index)
    index += 1
    stack.push(v)
    onStack.add(v)

    const neighbors = adjacency.get(v)
    if (neighbors) {
      for (const w of neighbors) {
        if (!indices.has(w)) {
          strongConnect(w)
          lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)))
        } else if (onStack.has(w)) {
          lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)))
        }
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const component = []
      while (true) {
        const w = stack.pop()
        onStack.delete(w)
        component.push(w)
        if (w === v) break
      }
      sccs.push(component)
    }
  }

  for (const node of [...adjacency.keys()].sort()) {
    if (!indices.has(node)) {
      strongConnect(node)
    }
  }

  return sccs
}

/**
 * Extract canonical elementary cycles from a directed graph.
 *
 * @param {Map<string, Set<string>>} adjacency
 * @param {number} [maxCyclesPerScc=50]
 * @returns {string[][]} Each cycle is `[n0, n1, ..., nk, n0]`.
 */
export function findCycles(adjacency, maxCyclesPerScc = 50) {
  const sccs = tarjanSCC(adjacency)
  const seenKeys = new Set()
  const cycles = []

  for (const component of sccs) {
    const compSet = new Set(component)
    const sortedNodes = [...component].sort()

    // Check self-loops for single-node SCCs
    if (sortedNodes.length === 1) {
      const only = sortedNodes[0]
      if (adjacency.get(only)?.has(only)) {
        const key = `${only}->${only}`
        if (!seenKeys.has(key)) {
          seenKeys.add(key)
          cycles.push([only, only])
        }
      }
      continue
    }

    let foundInScc = 0

    // Johnson-style canonical DFS: start from `startNode` and only visit nodes >= startNode
    for (let sIdx = 0; sIdx < sortedNodes.length && foundInScc < maxCyclesPerScc; sIdx++) {
      const startNode = sortedNodes[sIdx]
      const allowedNodes = new Set(sortedNodes.slice(sIdx))
      const pathNodes = [startNode]
      const inPath = new Set([startNode])

      const dfs = (current) => {
        if (foundInScc >= maxCyclesPerScc) return
        const neighbors = [...(adjacency.get(current) ?? [])].sort()
        for (const next of neighbors) {
          if (!compSet.has(next) || !allowedNodes.has(next)) continue
          if (next === startNode) {
            const cycle = [...pathNodes, startNode]
            const key = cycle.join('->')
            if (!seenKeys.has(key)) {
              seenKeys.add(key)
              cycles.push(cycle)
              foundInScc += 1
            }
          } else if (!inPath.has(next)) {
            inPath.add(next)
            pathNodes.push(next)
            dfs(next)
            pathNodes.pop()
            inPath.delete(next)
          }
          if (foundInScc >= maxCyclesPerScc) return
        }
      }

      dfs(startNode)
    }
  }

  cycles.sort((a, b) => a.join('->').localeCompare(b.join('->')))
  return cycles
}

// ---------------------------------------------------------------------------
// Full Project Analysis
// ---------------------------------------------------------------------------

/**
 * Analyze all source files under `srcDir` against `config`.
 *
 * @param {string} srcDir Absolute path to the `src/` directory
 * @param {typeof DEFAULT_LAYER_CONFIG} [config=DEFAULT_LAYER_CONFIG]
 */
export function analyzeProject(srcDir, config = DEFAULT_LAYER_CONFIG) {
  const absSrc = path.resolve(srcDir)
  const files = collectSourceFiles(absSrc)
  const allFilesSet = new Set(files)

  /** @type {Map<string, ReturnType<typeof classifyFile>>} */
  const classifications = new Map()
  const unclassifiedFiles = []

  for (const file of files) {
    const cls = classifyFile(file, config)
    classifications.set(file, cls)
    if (!cls) unclassifiedFiles.push(file)
  }

  /** @type {Array<{ from: string, to: string, specifier: string, kind: 'runtime'|'dynamic'|'type', statement: string, line: number }>} */
  const edges = []
  const unresolvedImports = []
  /** @type {Array<{ from: string, specifier: string, kind: 'runtime'|'dynamic'|'type', statement: string, line: number }>} */
  const externalImports = []

  /** @type {Map<string, Set<string>>} */
  const runtimeAdj = new Map()
  /** @type {Map<string, Set<string>>} */
  const allAdj = new Map()
  /** @type {Map<string, Set<string>>} edgeKey -> Set<kind> */
  const edgeKinds = new Map()

  for (const file of files) {
    runtimeAdj.set(file, new Set())
    allAdj.set(file, new Set())
  }

  for (const file of files) {
    const source = fs.readFileSync(path.join(absSrc, file), 'utf8')
    const imports = parseImports(source)

    for (const imp of imports) {
      const resolved = resolveImportTarget(file, imp.specifier, allFilesSet, absSrc)
      if (resolved.status === 'external') {
        externalImports.push({
          from: file,
          specifier: imp.specifier,
          kind: imp.kind,
          statement: imp.statement,
          line: imp.line,
        })
        continue
      }

      if (resolved.status === 'unresolved' || resolved.status === 'outside-src') {
        unresolvedImports.push({
          from: file,
          specifier: imp.specifier,
          target: resolved.target,
          reason: resolved.status,
          kind: imp.kind,
          line: imp.line,
        })
        continue
      }

      const target = resolved.target
      edges.push({
        from: file,
        to: target,
        specifier: imp.specifier,
        kind: imp.kind,
        statement: imp.statement,
        line: imp.line,
      })

      allAdj.get(file).add(target)
      if (imp.kind === 'runtime' || imp.kind === 'dynamic') {
        runtimeAdj.get(file).add(target)
      }

      const key = `${file}->${target}`
      if (!edgeKinds.has(key)) edgeKinds.set(key, new Set())
      edgeKinds.get(key).add(imp.kind)
    }
  }

  // 1. Runtime circular dependencies (all edges runtime or dynamic)
  const rawRuntimeCycles = findCycles(runtimeAdj)
  const runtimeCycleKeys = new Set(rawRuntimeCycles.map((c) => c.join('->')))
  const annotateCycle = (nodes, runtimeOnly) => {
    const steps = []
    for (let i = 0; i < nodes.length - 1; i++) {
      const from = nodes[i]
      const to = nodes[i + 1]
      const kinds = [...(edgeKinds.get(`${from}->${to}`) ?? [])]
      const filtered = runtimeOnly
        ? kinds.filter((k) => k === 'runtime' || k === 'dynamic')
        : kinds
      steps.push({ from, to, kinds: filtered.sort() })
    }
    return { nodes, steps }
  }
  const runtimeCycles = rawRuntimeCycles.map((c) => annotateCycle(c, true))

  // 2. Type-only (or mixed type+runtime) circular dependencies not already in runtimeCycles
  const rawAllCycles = findCycles(allAdj)
  const typeCycles = rawAllCycles
    .filter((c) => !runtimeCycleKeys.has(c.join('->')))
    .map((c) => annotateCycle(c, false))

  // 3, 4 & 5. Layer violations, root entrypoint violations, and intra-layer guard rules
  const layerViolations = []
  const entrypointViolations = []
  const forbiddenRuleViolations = []
  const forbiddenRules = config.forbiddenRules ?? []

  for (const edge of edges) {
    const fromCls = classifications.get(edge.from)
    const toCls = classifications.get(edge.to)
    if (fromCls && toCls) {
      const allowedSet = new Set(fromCls.allowed)
      if (!allowedSet.has(toCls.zone)) {
        const violation = {
          from: edge.from,
          fromZone: fromCls.label,
          to: edge.to,
          toZone: toCls.label,
          kind: edge.kind,
          line: edge.line,
          specifier: edge.specifier,
          allowedZones: [...fromCls.allowed],
        }
        if (fromCls.isEntrypoint || toCls.isEntrypoint) {
          entrypointViolations.push(violation)
        } else {
          layerViolations.push(violation)
        }
      }
    }

    for (const rule of forbiddenRules) {
      const fromMatches =
        (rule.from?.includes(edge.from) ?? false) ||
        (rule.fromPrefixes?.some((p) => edge.from.startsWith(p)) ?? false)
      if (!fromMatches) continue
      const toMatches =
        (rule.to?.includes(edge.to) ?? false) ||
        (rule.toPrefixes?.some((p) => edge.to.startsWith(p)) ?? false)
      if (!toMatches) continue
      forbiddenRuleViolations.push({
        ruleId: rule.id,
        description: rule.description,
        from: edge.from,
        to: edge.to,
        kind: edge.kind,
        line: edge.line,
        specifier: edge.specifier,
      })
    }
  }

  // 6. Bare-package import boundary (e.g. @deepseek-ai/* only from runtime/tooling/native)
  const deepseekImportViolations = []
  const deepseekRule = config.deepseekImports
  if (deepseekRule && deepseekRule.specifierPrefix) {
    const ruleId = deepseekRule.id ?? 'deepseek-import-boundary'
    const description =
      deepseekRule.description ??
      `${deepseekRule.specifierPrefix}* imports are only allowed from ${(deepseekRule.allowedFrom ?? []).join(', ') || 'nowhere'}`
    const allowedFrom = deepseekRule.allowedFrom ?? []
    for (const imp of externalImports) {
      if (!imp.specifier.startsWith(deepseekRule.specifierPrefix)) continue
      if (matchesAllowedPath(imp.from, allowedFrom)) continue
      deepseekImportViolations.push({
        ruleId,
        description,
        from: imp.from,
        specifier: imp.specifier,
        kind: imp.kind,
        statement: imp.statement,
        line: imp.line,
      })
    }
  }

  const ok =
    runtimeCycles.length === 0 &&
    typeCycles.length === 0 &&
    layerViolations.length === 0 &&
    entrypointViolations.length === 0 &&
    forbiddenRuleViolations.length === 0 &&
    deepseekImportViolations.length === 0 &&
    unclassifiedFiles.length === 0 &&
    unresolvedImports.length === 0

  return {
    ok,
    srcDir: absSrc,
    fileCount: files.length,
    edgeCount: edges.length,
    runtimeCycles,
    typeCycles,
    layerViolations,
    entrypointViolations,
    forbiddenRuleViolations,
    deepseekImportViolations,
    unclassifiedFiles,
    unresolvedImports,
  }
}

// ---------------------------------------------------------------------------
// Actionable Report Formatter
// ---------------------------------------------------------------------------

function formatCycle(cycle) {
  const parts = [cycle.nodes[0]]
  for (const step of cycle.steps) {
    parts.push(`--[${step.kinds.join('+')}]--> ${step.to}`)
  }
  return parts.join(' ')
}

export function formatReport(result) {
  const lines = []

  if (result.ok) {
    lines.push(
      `PASS: Architecture layering check passed (${result.fileCount} files, ${result.edgeCount} internal imports, 0 violations).`,
    )
    return lines.join('\n')
  }

  lines.push(
    `FAIL: Architecture layering check failed (${result.fileCount} files, ${result.edgeCount} internal imports).`,
  )

  if (result.runtimeCycles.length > 0) {
    lines.push(`\n[1] Runtime circular dependencies (${result.runtimeCycles.length}):`)
    for (const cycle of result.runtimeCycles) {
      lines.push(`  - ${formatCycle(cycle)}`)
    }
  }

  if (result.typeCycles.length > 0) {
    lines.push(`\n[2] Type-only / mixed circular dependencies (${result.typeCycles.length}):`)
    for (const cycle of result.typeCycles) {
      lines.push(`  - ${formatCycle(cycle)}`)
    }
  }

  if (result.layerViolations.length > 0) {
    lines.push(`\n[3] Layer boundary violations (${result.layerViolations.length}):`)
    for (const v of result.layerViolations) {
      lines.push(
        `  - ${v.from}:${v.line} (${v.fromZone}) --[${v.kind}]--> ${v.to} (${v.toZone})`,
      )
      lines.push(
        `      allowed targets for ${v.fromZone}: [${v.allowedZones.join(', ') || 'none'}]`,
      )
    }
  }

  if (result.entrypointViolations.length > 0) {
    lines.push(`\n[4] Root entrypoint boundary violations (${result.entrypointViolations.length}):`)
    for (const v of result.entrypointViolations) {
      lines.push(
        `  - ${v.from}:${v.line} (${v.fromZone}) --[${v.kind}]--> ${v.to} (${v.toZone})`,
      )
      lines.push(
        `      allowed targets for ${v.fromZone}: [${v.allowedZones.join(', ') || 'none'}]`,
      )
    }
  }

  if (result.forbiddenRuleViolations?.length > 0) {
    lines.push(`\n[5] Intra-layer guard rule violations (${result.forbiddenRuleViolations.length}):`)
    for (const v of result.forbiddenRuleViolations) {
      lines.push(`  - [${v.ruleId}] ${v.from}:${v.line} --[${v.kind}]--> ${v.to}`)
      lines.push(`      rule: ${v.description}`)
    }
  }

  if (result.unclassifiedFiles.length > 0) {
    lines.push(`\n[6] Unclassified files outside declared layers (${result.unclassifiedFiles.length}):`)
    for (const f of result.unclassifiedFiles) {
      lines.push(`  - src/${f}`)
    }
  }

  if (result.unresolvedImports.length > 0) {
    lines.push(`\n[7] Unresolved / out-of-src relative imports (${result.unresolvedImports.length}):`)
    for (const u of result.unresolvedImports) {
      lines.push(`  - ${u.from}:${u.line} --[${u.kind}]--> '${u.specifier}' (${u.reason})`)
    }
  }

  if (result.deepseekImportViolations?.length > 0) {
    lines.push(
      `\n[8] Bare package import boundary violations (${result.deepseekImportViolations.length}):`,
    )
    for (const v of result.deepseekImportViolations) {
      lines.push(`  - [${v.ruleId}] ${v.from}:${v.line} --[${v.kind}]--> '${v.specifier}'`)
      lines.push(`      rule: ${v.description}`)
    }
  }

  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// CLI Entrypoint
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = { srcDir: null, json: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--json') {
      opts.json = true
    } else if (arg === '--src' || arg === '--root') {
      opts.srcDir = argv[i + 1] ?? null
      i += 1
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/check-layers.mjs [--src <dir>] [--json]')
      console.log('')
      console.log('Checks layer boundaries, entrypoints, circular imports, and guard rules:')
      console.log('  - src/index.ts must not import tooling/** or knowledge/adapters/postgres*')
      console.log('  - @deepseek-ai/* bare imports only from runtime/dsh-adapter/** and native.ts')
      console.log('  - intra-layer guards (runner isolation, knowledge sync/ingestion adapters)')
      console.log('Exit code 0 when all checks pass, 1 otherwise.')
      process.exit(0)
    }
  }
  return opts
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  const opts = parseArgs(process.argv.slice(2))
  const scriptDir = path.dirname(fileURLToPath(import.meta.url))
  const defaultSrcDir = path.resolve(scriptDir, '..', 'src')
  const targetSrcDir = opts.srcDir ? path.resolve(opts.srcDir) : defaultSrcDir

  const result = analyzeProject(targetSrcDir)
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    console.log(formatReport(result))
  }
  process.exit(result.ok ? 0 : 1)
}
