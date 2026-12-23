/**
 * `dsh-app migrate` — source codemod from the 0.12 root entrypoint to the 1.0
 * root + subpath layout.
 *
 * Zero external dependencies. Scans .js/.mjs/.cjs/.ts/.tsx/.jsx files under a
 * directory (bounded size, skipping node_modules, dist and .git), and rewrites
 * named imports and re-exports from `@yuhangwu97/dsh-app-sdk` by splitting
 * symbols onto the subpaths frozen in ./migrate-map.ts. Aliases, inline `type`
 * specifiers and `import type` / `export type` forms are preserved.
 *
 * Studio symbols (the ones mapped to `@yuhangwu97/dsh-app-studio` in the frozen
 * migration map) are split out of both root imports and old core `/tooling`
 * imports into a separate Studio-package import; core symbols stay on their
 * root or subpath specifier.
 *
 * With `--await` (and only when `createApp` is imported from the SDK), calls to
 * `createApp(...)` that are not already awaited are rewritten to
 * `await createApp(...)`; member chains become `(await createApp(...)).method`.
 * Callers must be async or run at the ESM top level.
 *
 * Default mode is a dry run: nothing is written and the result reports the
 * files that would change. `--write` rewrites changed files atomically
 * (temp file + rename in the same directory) and never touches files outside
 * the resolved directory (symlinks are skipped).
 *
 * Limitations (documented in docs/migration-0.12-to-1.0.md):
 *   - default, namespace (`import * as sdk`) and dynamic imports are not split;
 *   - `export * from '@yuhangwu97/dsh-app-sdk'` is not split (same for `export * from '.../tooling'`);
 *   - CommonJS `require(...)` calls are not rewritten;
 *   - aliased `createApp` imports are not awaited automatically;
 *   - `createApp(...)` passed directly to `assert.rejects`/`assert.throws`, chained
 *     with `.then`/`.catch`/`.finally`, or called inside a non-`async` arrow body is
 *     left unchanged;
 *   - `.d.ts` declaration files, files over 1 MiB and binaries are skipped.
 */

import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, parse as parsePath, relative, resolve, sep } from 'node:path'
import { AppError } from '../contracts/errors.js'
import { PACKAGE_NAME, SYMBOL_SUBPATHS } from './migrate-map.js'

export const MIGRATE_USAGE = 'Usage: dsh-app migrate [dir] [--write] [--await]'

const SKIP_DIRS = new Set(['node_modules', 'dist', '.git'])
const EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx'])
const MAX_FILE_BYTES = 1024 * 1024
const MAX_FILES = 5000

/** Files that bind `createApp` to the SDK root and therefore may be `--await`-rewritten. */
const CREATE_APP_SPECIFIERS = new Set([
  PACKAGE_NAME,
  PACKAGE_NAME + '/gateway',
  PACKAGE_NAME + '/app',
])

/** Old core tooling subpath: Studio symbols imported from here are split out. */
const TOOLING_SPECIFIER = PACKAGE_NAME + '/tooling'
/** Target package for Studio symbols moved out of core. */
const STUDIO_SPECIFIER = '@yuhangwu97/dsh-app-studio'

export interface MigrateFileResult {
  /** POSIX path relative to the migrated directory. */
  file: string
  /** Number of import/re-export declarations split. */
  rewrites: number
  /** Number of `createApp(...)` calls rewritten under `--await`. */
  awaitRewrites: number
}

export interface MigrateResult {
  /** Resolved directory that was scanned. */
  dir: string
  /** Number of eligible source files scanned. */
  files: number
  /** Relative POSIX paths that were rewritten (or would be in dry-run mode). */
  changed: string[]
  /** Per-file rewrite counts for the changed files. */
  changes: MigrateFileResult[]
  /** False for the default dry run. */
  written: boolean
  /** Whether `--await` transformations were requested. */
  await: boolean
}

export interface MigrateOptions {
  write?: boolean
  await?: boolean
}

interface Token {
  type: 'ident' | 'string' | 'number' | 'punct' | 'other'
  value: string
  start: number
  end: number
  line: number
}

interface NamedItem {
  imported: string | undefined
  text: string
}

interface Edit {
  start: number
  end: number
  text: string
}

interface SourceRewrite {
  code: string
  rewrites: number
  awaitRewrites: number
}

interface ReservedSpan {
  start: number
  end: number
}

// ---------------------------------------------------------------------------
// Tokenizer (zero-dep JS/TS scanner; comments stripped, strings preserved)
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

function isIdentStart(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 36 ||
    code > 127
  )
}

function isIdentPart(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return isIdentStart(ch) || (code >= 48 && code <= 57)
}

function canPrecedeRegex(prev: Token | undefined): boolean {
  if (!prev) return true
  if (prev.type === 'ident') return REGEX_PRECEDING_KEYWORDS.has(prev.value)
  if (prev.type === 'string' || prev.type === 'number') return false
  if (prev.type === 'punct') {
    return prev.value !== ')' && prev.value !== ']' && prev.value !== '++' && prev.value !== '--'
  }
  return true
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = []
  const len = source.length
  let i = 0
  let line = 1
  const templateBraceStack: number[] = []

  const emit = (type: Token['type'], value: string, start: number, end: number, startLine: number) => {
    tokens.push({ type, value, start, end, line: startLine })
  }

  const readString = (quote: string) => {
    const start = i
    const startLine = line
    i += 1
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
    emit('string', value, start, i, startLine)
  }

  /** Scan a template chunk; returns when the template ended or an expression began. */
  const scanTemplateChunk = () => {
    while (i < len) {
      const ch = source[i]
      if (ch === '\\') {
        if (i + 1 < len && source[i + 1] === '\n') line += 1
        i += 2
        continue
      }
      if (ch === '`') {
        i += 1
        return
      }
      if (ch === '$' && source[i + 1] === '{') {
        i += 2
        templateBraceStack.push(0)
        return
      }
      if (ch === '\n') line += 1
      i += 1
    }
  }

  while (i < len) {
    const ch = source[i]

    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\f' || ch === '\v') {
      i += 1
      continue
    }
    if (ch === '\n') {
      line += 1
      i += 1
      continue
    }

    if ((ch === '/' && source[i + 1] === '/') || (ch === '#' && i === 0 && source[1] === '!')) {
      i += 2
      while (i < len && source[i] !== '\n') i += 1
      continue
    }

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

    if (ch === '/') {
      const prev = tokens[tokens.length - 1]
      if (canPrecedeRegex(prev)) {
        const start = i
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
        emit('other', '/regex/', start, i, startLine)
        continue
      }
      emit('punct', '/', i, i + 1, line)
      i += 1
      continue
    }

    if (ch === "'" || ch === '"') {
      readString(ch)
      continue
    }

    if (ch === '`') {
      i += 1
      scanTemplateChunk()
      continue
    }

    if (templateBraceStack.length > 0) {
      if (ch === '{') {
        templateBraceStack[templateBraceStack.length - 1] += 1
        emit('punct', '{', i, i + 1, line)
        i += 1
        continue
      }
      if (ch === '}') {
        const depth = templateBraceStack[templateBraceStack.length - 1]
        if (depth === 0) {
          templateBraceStack.pop()
          i += 1
          scanTemplateChunk()
          continue
        }
        templateBraceStack[templateBraceStack.length - 1] = depth - 1
        emit('punct', '}', i, i + 1, line)
        i += 1
        continue
      }
    }

    if (isIdentStart(ch)) {
      const start = i
      const startLine = line
      i += 1
      while (i < len && isIdentPart(source[i])) i += 1
      emit('ident', source.slice(start, i), start, i, startLine)
      continue
    }

    if (ch >= '0' && ch <= '9') {
      const start = i
      const startLine = line
      i += 1
      while (i < len && (isIdentPart(source[i]) || source[i] === '.')) i += 1
      emit('number', source.slice(start, i), start, i, startLine)
      continue
    }

    if ((ch === '+' && source[i + 1] === '+') || (ch === '-' && source[i + 1] === '-')) {
      emit('punct', ch + ch, i, i + 2, line)
      i += 2
      continue
    }

    emit('punct', ch, i, i + 1, line)
    i += 1
  }

  return tokens
}

// ---------------------------------------------------------------------------
// Import / re-export rewriting
// ---------------------------------------------------------------------------

function isIdent(tok: Token | undefined, value: string): boolean {
  return tok !== undefined && tok.type === 'ident' && tok.value === value
}

function isPunct(tok: Token | undefined, value: string): boolean {
  return tok !== undefined && tok.type === 'punct' && tok.value === value
}

function parseNamedItems(source: string, openIdx: number, closeIdx: number, tokens: Token[]): NamedItem[] {
  const items: NamedItem[] = []
  let current: Token[] = []
  const push = () => {
    if (current.length === 0) return
    const first = current[0]
    const second = current[1]
    let imported: string | undefined
    if (first.type === 'ident') {
      const isTypeModifier =
        first.value === 'type' &&
        current.length >= 2 &&
        !(current.length === 3 && second !== undefined && second.value === 'as')
      if (isTypeModifier) {
        imported = second !== undefined && second.type === 'ident' ? second.value : undefined
      } else {
        imported = first.value
      }
    } else if (first.type === 'string') {
      imported = first.value
    }
    items.push({
      imported,
      text: source.slice(first.start, current[current.length - 1].end).trim(),
    })
    current = []
  }
  for (let k = openIdx + 1; k < closeIdx; k++) {
    const tok = tokens[k]
    if (isPunct(tok, ',')) {
      push()
      continue
    }
    current.push(tok)
  }
  push()
  return items
}

function findMatchingBrace(tokens: Token[], openIdx: number): number {
  let depth = 0
  for (let j = openIdx; j < tokens.length; j++) {
    if (isPunct(tokens[j], '{')) depth += 1
    else if (isPunct(tokens[j], '}')) {
      depth -= 1
      if (depth === 0) return j
    }
  }
  return -1
}

/** Find `from 'spec'` after a clause starting at `startIdx` (depth-0 scan). */
function findFromClause(tokens: Token[], startIdx: number): { fromIdx: number; specIdx: number } | null {
  let depth = 0
  for (let k = startIdx; k < tokens.length; k++) {
    const tok = tokens[k]
    if (isPunct(tok, '{')) depth += 1
    else if (isPunct(tok, '}')) depth = Math.max(0, depth - 1)
    if (depth === 0 && isPunct(tok, ';')) return null
    if (depth === 0 && isIdent(tok, 'from') && tokens[k + 1]?.type === 'string') {
      return { fromIdx: k, specIdx: k + 1 }
    }
  }
  return null
}

function lineIndentAt(source: string, offset: number): string {
  const lineStart = source.lastIndexOf('\n', offset - 1) + 1
  const prefix = source.slice(lineStart, offset)
  return /^[ \t]*$/.test(prefix) ? prefix : ''
}

function formatNamed(
  keyword: 'import' | 'export',
  typeOnly: boolean,
  prefixText: string,
  items: string[],
  specRaw: string,
  multiline: boolean,
  baseIndent: string,
): string {
  const head =
    keyword +
    (typeOnly ? ' type' : '') +
    (prefixText.length > 0 ? ` ${prefixText},` : '')
  if (items.length === 0) {
    // Only valid for a default/namespace import kept on the root entrypoint.
    return `${keyword}${typeOnly ? ' type' : ''}${prefixText.length > 0 ? ` ${prefixText}` : ''} from ${specRaw}`
  }
  if (!multiline) return `${head} { ${items.join(', ')} } from ${specRaw}`
  const inner = items.map((item) => `${baseIndent}  ${item},`).join('\n')
  return `${head} {\n${inner}\n${baseIndent}} from ${specRaw}`
}

/** Compute the replacement text for a named import/re-export from the package root. */
function splitRootDeclaration(
  source: string,
  tokens: Token[],
  keyword: 'import' | 'export',
  typeOnly: boolean,
  prefixText: string,
  items: NamedItem[],
  specToken: Token,
  multiline: boolean,
  baseIndent: string,
  onlyTarget?: string,
): { text: string; mapped: number } | null {
  const groups = new Map<string, NamedItem[]>()
  const kept: NamedItem[] = []
  for (const item of items) {
    const target = item.imported !== undefined ? SYMBOL_SUBPATHS[item.imported] : undefined
    if (target === undefined || (onlyTarget !== undefined && target !== onlyTarget)) {
      kept.push(item)
      continue
    }
    let group = groups.get(target)
    if (!group) {
      group = []
      groups.set(target, group)
    }
    group.push(item)
  }
  let mapped = 0
  for (const group of groups.values()) mapped += group.length
  if (mapped === 0) return null

  const quote = specTokenStartQuote(source, specToken)
  const specRaw = source.slice(specToken.start, specToken.end)
  const statements: string[] = []
  if (keyword === 'import') {
    if (kept.length > 0 || prefixText.length > 0) {
      statements.push(
        formatNamed(
          'import',
          typeOnly,
          prefixText,
          kept.map((item) => item.text),
          specRaw,
          multiline,
          baseIndent,
        ),
      )
    }
  } else if (kept.length > 0) {
    statements.push(
      formatNamed(
        'export',
        typeOnly,
        '',
        kept.map((item) => item.text),
        specRaw,
        multiline,
        baseIndent,
      ),
    )
  }
  for (const [target, group] of groups) {
    statements.push(
      formatNamed(
        keyword,
        typeOnly,
        '',
        group.map((item) => item.text),
        `${quote}${target}${quote}`,
        multiline,
        baseIndent,
      ),
    )
  }
  return { text: statements.join(`\n${baseIndent}`), mapped }
}

function specTokenStartQuote(source: string, specToken: Token): string {
  return source[specToken.start] === '"' ? '"' : "'"
}

/** Clause state after the `import`/`export` keyword, before `from`. */
interface ClauseParts {
  typeOnly: boolean
  prefixText: string
  openBraceIdx: number
  closeBraceIdx: number
}

function inspectClause(source: string, tokens: Token[], startIdx: number, fromIdx: number): ClauseParts | null {
  let k = startIdx
  let typeOnly = false
  if (
    isIdent(tokens[k], 'type') &&
    tokens[k + 1] !== undefined &&
    !isIdent(tokens[k + 1], 'from') &&
    !isPunct(tokens[k + 1], ',')
  ) {
    typeOnly = true
    k += 1
  }
  let openBraceIdx = -1
  for (let j = k; j < fromIdx; j++) {
    if (isPunct(tokens[j], '{')) {
      openBraceIdx = j
      break
    }
  }
  if (openBraceIdx === -1) {
    // No named list (default/namespace only): leave untouched.
    return { typeOnly, prefixText: '', openBraceIdx: -1, closeBraceIdx: -1 }
  }
  const closeBraceIdx = findMatchingBrace(tokens, openBraceIdx)
  if (closeBraceIdx === -1 || closeBraceIdx > fromIdx) return null
  let prefixText = ''
  const prefixTokens = tokens.slice(k, openBraceIdx).filter((tok) => !isPunct(tok, ','))
  if (prefixTokens.length > 0) {
    prefixText = source
      .slice(prefixTokens[0].start, prefixTokens[prefixTokens.length - 1].end)
      .trim()
  }
  return { typeOnly, prefixText, openBraceIdx, closeBraceIdx }
}

function findMatchingParen(tokens: Token[], openIdx: number): number {
  let depth = 0
  for (let j = openIdx; j < tokens.length; j++) {
    if (isPunct(tokens[j], '(')) depth += 1
    else if (isPunct(tokens[j], ')')) {
      depth -= 1
      if (depth === 0) return j
    }
  }
  return -1
}

// ---------------------------------------------------------------------------
// Await scope analysis (`--await`)
// ---------------------------------------------------------------------------

interface AwaitScope {
  /** First and last token indices of a function-like body. */
  start: number
  end: number
  async: boolean
}

const CONTROL_KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'with'])
const METHOD_MODIFIERS = new Set([
  'async', 'static', 'get', 'set', 'public', 'private', 'protected', 'override', 'readonly', 'abstract', 'declare', 'accessor',
])
const EXPRESSION_CONTINUATION = new Set([
  '.', '?.', '[', '(', '+', '-', '*', '/', '%', '=', '&&', '||', '??', '?', ':', ',', '=>', '&', '|', '^', '<', '>',
])

function findMatchingOpenParen(tokens: Token[], closeIdx: number): number {
  let depth = 0
  for (let j = closeIdx; j >= 0; j--) {
    if (isPunct(tokens[j], ')')) depth += 1
    else if (isPunct(tokens[j], '(')) {
      depth -= 1
      if (depth === 0) return j
    }
  }
  return -1
}

function findMatchingOpenBracket(tokens: Token[], closeIdx: number): number {
  let depth = 0
  for (let j = closeIdx; j >= 0; j--) {
    if (isPunct(tokens[j], ']')) depth += 1
    else if (isPunct(tokens[j], '[')) {
      depth -= 1
      if (depth === 0) return j
    }
  }
  return -1
}

/** Skip a `<...>` type parameter list starting at `<`; returns the index after `>` or -1. */
function skipTypeParametersForward(tokens: Token[], start: number): number {
  let depth = 0
  for (let j = start; j < tokens.length; j++) {
    const tok = tokens[j]
    if (isPunct(tok, '<')) depth += 1
    else if (isPunct(tok, '>') && !isPunct(tokens[j - 1], '=')) {
      depth -= 1
      if (depth === 0) return j + 1
    } else if (isPunct(tok, ';') || isPunct(tok, '{') || isPunct(tok, '}')) return -1
  }
  return -1
}

/** Find the `<` matching a `>` type argument list; returns its index or -1. */
function skipTypeParametersBackward(tokens: Token[], end: number): number {
  let depth = 0
  for (let j = end; j >= 0; j--) {
    const tok = tokens[j]
    if (isPunct(tok, '>') && !isPunct(tokens[j - 1], '=')) depth += 1
    else if (isPunct(tok, '<')) {
      depth -= 1
      if (depth === 0) return j
    } else if (isPunct(tok, ';') || isPunct(tok, '{') || isPunct(tok, '}')) return -1
  }
  return -1
}

/** Index of a function body `{` after a parameter list, skipping a TypeScript return type. */
function functionBodyAfterParen(tokens: Token[], closeIdx: number): number | undefined {
  let j = closeIdx + 1
  if (isPunct(tokens[j], '{')) return j
  if (!isPunct(tokens[j], ':')) return undefined
  let angle = 0
  let paren = 0
  let bracket = 0
  for (j += 1; j < tokens.length; j++) {
    const tok = tokens[j]
    if (isPunct(tok, '<')) angle += 1
    else if (isPunct(tok, '>') && !isPunct(tokens[j - 1], '=')) angle = Math.max(0, angle - 1)
    else if (isPunct(tok, '(')) paren += 1
    else if (isPunct(tok, ')')) paren -= 1
    else if (isPunct(tok, '[')) bracket += 1
    else if (isPunct(tok, ']')) bracket -= 1
    else if (isPunct(tok, ';') && angle === 0 && paren === 0 && bracket === 0) return undefined
    else if (isPunct(tok, '{') && angle === 0 && paren === 0 && bracket === 0) {
      const close = findMatchingBrace(tokens, j)
      if (close === -1) return undefined
      // `): { a: string } {` — the first brace pair is an object return type.
      if (isPunct(tokens[close + 1], '{')) {
        j = close
        continue
      }
      return j
    }
  }
  return undefined
}

/** Last token index of an arrow function's expression body starting at `start`. */
function arrowExpressionEnd(tokens: Token[], start: number): number {
  let paren = 0
  let bracket = 0
  let brace = 0
  let last = start - 1
  for (let j = start; j < tokens.length; j++) {
    const tok = tokens[j]
    if (paren === 0 && bracket === 0 && brace === 0) {
      if (isPunct(tok, ',') || isPunct(tok, ';')) return last
      if (isPunct(tok, ')') || isPunct(tok, ']') || isPunct(tok, '}')) return last
      if (j > start && tok.line > tokens[j - 1].line) {
        const prev = tokens[j - 1]
        const continues =
          (prev.type === 'punct' && EXPRESSION_CONTINUATION.has(prev.value)) ||
          (tok.type === 'punct' && EXPRESSION_CONTINUATION.has(tok.value)) ||
          isIdent(tok, 'instanceof') || isIdent(tok, 'in') || isIdent(tok, 'as')
        if (!continues) return last
      }
    }
    if (isPunct(tok, '(')) paren += 1
    else if (isPunct(tok, ')')) paren -= 1
    else if (isPunct(tok, '[')) bracket += 1
    else if (isPunct(tok, ']')) bracket -= 1
    else if (isPunct(tok, '{')) brace += 1
    else if (isPunct(tok, '}')) brace -= 1
    last = j
  }
  return last
}

/**
 * Collect every function-like body (function declarations/expressions, methods, arrows
 * with block or expression bodies, and class bodies). `await` is legal only at module
 * top level or when the innermost enclosing body is async.
 */
function collectAwaitScopes(tokens: Token[]): AwaitScope[] {
  const scopes: AwaitScope[] = []
  const add = (start: number, end: number, isAsync: boolean) => {
    if (start <= end) scopes.push({ start, end, async: isAsync })
  }
  const asyncAt = (index: number): boolean =>
    isIdent(tokens[index], 'async') && !isPunct(tokens[index - 1], '.') && !isPunct(tokens[index - 1], '?.')
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (isIdent(tok, 'function')) {
      const isAsync = asyncAt(i - 1)
      let j = i + 1
      if (isPunct(tokens[j], '*')) j += 1
      if (tokens[j]?.type === 'ident') j += 1
      if (isPunct(tokens[j], '<')) j = skipTypeParametersForward(tokens, j)
      if (j === -1 || !isPunct(tokens[j], '(')) continue
      const close = findMatchingParen(tokens, j)
      if (close === -1) continue
      const body = functionBodyAfterParen(tokens, close)
      if (body === undefined) continue
      const end = findMatchingBrace(tokens, body)
      if (end === -1) continue
      add(body + 1, end - 1, isAsync)
      continue
    }
    if (isPunct(tok, '=') && isPunct(tokens[i + 1], '>')) {
      // The tokenizer emits `=>` as two punctuation tokens.
      const isAsync = arrowIsAsync(tokens, i)
      const bodyStart = i + 2
      if (isPunct(tokens[bodyStart], '{')) {
        const end = findMatchingBrace(tokens, bodyStart)
        if (end !== -1) add(bodyStart + 1, end - 1, isAsync)
      } else {
        const end = arrowExpressionEnd(tokens, bodyStart)
        if (end >= bodyStart) add(bodyStart, end, isAsync)
      }
      i += 1
      continue
    }
    if (isPunct(tok, '{')) {
      // `[modifiers] name(params) { ... }` method definitions (class and object literals).
      const closeParen = i - 1
      if (!isPunct(tokens[closeParen], ')')) continue
      const openParen = findMatchingOpenParen(tokens, closeParen)
      if (openParen === -1) continue
      let nameIdx = openParen - 1
      if (isPunct(tokens[nameIdx], '>')) {
        const lt = skipTypeParametersBackward(tokens, nameIdx)
        if (lt === -1) continue
        nameIdx = lt - 1
      }
      let nameStart: number
      if (isPunct(tokens[nameIdx], ']')) {
        const openBracket = findMatchingOpenBracket(tokens, nameIdx)
        if (openBracket === -1) continue
        nameStart = openBracket
      } else if (tokens[nameIdx]?.type === 'ident' || tokens[nameIdx]?.type === 'string') {
        if (CONTROL_KEYWORDS.has(tokens[nameIdx].value)) continue
        nameStart = nameIdx
      } else continue
      let isAsync = false
      let k = nameStart - 1
      while (k >= 0) {
        const mod = tokens[k]
        if (isPunct(mod, '*')) { k -= 1; continue }
        if (mod.type === 'ident' && METHOD_MODIFIERS.has(mod.value)) {
          if (mod.value === 'async' && !isPunct(tokens[k - 1], '.')) isAsync = true
          k -= 1
          continue
        }
        break
      }
      if (isIdent(tokens[k], 'function')) continue
      const end = findMatchingBrace(tokens, i)
      if (end === -1) continue
      add(i + 1, end - 1, isAsync)
      continue
    }
    if (isIdent(tok, 'class')) {
      // Class field initializers and static blocks cannot contain `await`; inner async
      // methods or arrows still win because their bodies are smaller scopes.
      let j = i + 1
      while (j < tokens.length && !isPunct(tokens[j], '{')) j += 1
      if (j >= tokens.length) continue
      const end = findMatchingBrace(tokens, j)
      if (end === -1) continue
      add(j + 1, end - 1, false)
    }
  }
  return scopes
}

/** Whether the arrow operator (`=` at `eqIdx`) belongs to an async arrow function. */
function arrowIsAsync(tokens: Token[], eqIdx: number): boolean {
  const prev = tokens[eqIdx - 1]
  if (prev?.type === 'ident') return isIdent(tokens[eqIdx - 2], 'async') &&
    !isPunct(tokens[eqIdx - 3], '.') && !isPunct(tokens[eqIdx - 3], '?.')
  // Find the parameter list before an optional TypeScript return type annotation.
  for (let j = eqIdx - 1; j >= 0; j--) {
    const tok = tokens[j]
    if (isPunct(tok, ')')) {
      const open = findMatchingOpenParen(tokens, j)
      if (open === -1) return false
      if (isPunct(tokens[open - 1], '>')) {
        const lt = skipTypeParametersBackward(tokens, open - 1)
        return lt !== -1 && isIdent(tokens[lt - 1], 'async') &&
          !isPunct(tokens[lt - 2], '.') && !isPunct(tokens[lt - 2], '?.')
      }
      return isIdent(tokens[open - 1], 'async') &&
        !isPunct(tokens[open - 2], '.') && !isPunct(tokens[open - 2], '?.')
    }
    if (isPunct(tok, '=') || isPunct(tok, ';') || isPunct(tok, ',') || isPunct(tok, '{') || isPunct(tok, '}'))
      return false
  }
  return false
}

function awaitAllowedAt(scopes: readonly AwaitScope[], index: number): boolean {
  let inner: AwaitScope | undefined
  for (const scope of scopes) {
    if (index < scope.start || index > scope.end) continue
    if (!inner || scope.end - scope.start < inner.end - inner.start) inner = scope
  }
  return inner === undefined || inner.async
}

const AWAIT_PREV_SKIP_IDENT = new Set([
  'function',
  'async',
  'class',
  'get',
  'set',
  'static',
  'new',
  'await',
  'import',
  'export',
  'const',
  'let',
  'var',
  'interface',
  'type',
  'readonly',
  'abstract',
  'declare',
  'public',
  'private',
  'protected',
  'override',
  'typeof',
  'void',
  'delete',
])

/** Transform `createApp(...)` calls after imports have been planned. */
function planAwaitEdits(
  tokens: Token[],
  reserved: ReservedSpan[],
): { edits: Edit[]; count: number } {
  const edits: Edit[] = []
  let count = 0
  const scopes = collectAwaitScopes(tokens)
  const inReserved = (pos: number) => reserved.some((span) => pos >= span.start && pos < span.end)
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (tok.type !== 'ident' || tok.value !== 'createApp') continue
    if (inReserved(tok.start)) continue
    if (!isPunct(tokens[i + 1], '(')) continue
    const prev = tokens[i - 1]
    if (prev !== undefined) {
      if (prev.type === 'punct' && (prev.value === '.' || prev.value === '*')) continue
      if (prev.type === 'ident' && AWAIT_PREV_SKIP_IDENT.has(prev.value)) continue
      // Already awaited through wrapping parens: `await (createApp(...))`.
      if (isPunct(prev, '(') && isIdent(tokens[i - 2], 'await')) continue
      // Promise assertions expect the rejected promise itself: `assert.rejects(createApp(...))`.
      if (
        isPunct(prev, '(') &&
        (isIdent(tokens[i - 2], 'rejects') ||
          isIdent(tokens[i - 2], 'throws') ||
          isIdent(tokens[i - 2], 'doesNotReject'))
      ) {
        continue
      }
    }
    // `await` is a syntax error inside a non-async function, method, arrow or class field
    // initializer; leave those calls for manual migration (top-level await is unchanged).
    if (!awaitAllowedAt(scopes, i)) continue
    const closeIdx = findMatchingParen(tokens, i + 1)
    if (closeIdx === -1) continue
    const after = tokens[closeIdx + 1]
    // Method definitions / type signatures: `createApp(...) {` or `createApp(...): T`.
    if (isPunct(after, ':') || isPunct(after, '{')) continue
    const chained =
      isPunct(after, '.') ||
      isPunct(after, '[') ||
      (isPunct(after, '?') && (isPunct(tokens[closeIdx + 2], '.') || isPunct(tokens[closeIdx + 2], '['))) ||
      (isPunct(after, '!') && isPunct(tokens[closeIdx + 2], '.'))
    if (chained) {
      const member = isPunct(after, '[')
        ? undefined
        : isPunct(after, '?')
          ? tokens[closeIdx + 3]?.value
          : isPunct(after, '!')
            ? tokens[closeIdx + 3]?.value
            : tokens[closeIdx + 2]?.value
      // `.then/.catch/.finally` already consume the promise or its rejection.
      if (member === 'then' || member === 'catch' || member === 'finally') continue
      edits.push({ start: tok.start, end: tok.start, text: '(await ' })
      edits.push({ start: tokens[closeIdx].end, end: tokens[closeIdx].end, text: ')' })
    } else {
      edits.push({ start: tok.start, end: tok.start, text: 'await ' })
    }
    count += 1
  }
  return { edits, count }
}

function rewriteSource(source: string, awaitTransform: boolean): SourceRewrite {
  const tokens = tokenize(source)
  const edits: Edit[] = []
  const reserved: ReservedSpan[] = []
  let rewrites = 0
  let importsCreateApp = false

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    const prev = tokens[i - 1]
    if (isPunct(prev, '.')) continue
    const isImport = isIdent(tok, 'import')
    const isExport = isIdent(tok, 'export')
    if (!isImport && !isExport) continue

    const next = tokens[i + 1]
    if (!next) continue

    if (isImport) {
      if (isPunct(next, '(') || isPunct(next, '.')) continue
      // Side-effect import: `import 'spec'`.
      if (next.type === 'string') {
        reserved.push({ start: tok.start, end: next.end })
        i += 1
        continue
      }
      const from = findFromClause(tokens, i + 1)
      if (!from) continue
      const specToken = tokens[from.specIdx]
      reserved.push({ start: tok.start, end: specToken.end })
      const parts = inspectClause(source, tokens, i + 1, from.fromIdx)
      i = from.specIdx
      if (!parts || parts.openBraceIdx === -1) continue
      const items = parseNamedItems(source, parts.openBraceIdx, parts.closeBraceIdx, tokens)
      if (CREATE_APP_SPECIFIERS.has(specToken.value) && !parts.typeOnly) {
        if (items.some((item) => item.imported === 'createApp')) importsCreateApp = true
      }
      const fromTooling = specToken.value === TOOLING_SPECIFIER
      if (specToken.value !== PACKAGE_NAME && !fromTooling) continue
      const multiline = source
        .slice(tok.start, tokens[parts.closeBraceIdx].end)
        .includes('\n')
      const split = splitRootDeclaration(
        source,
        tokens,
        'import',
        parts.typeOnly,
        parts.prefixText,
        items,
        specToken,
        multiline,
        lineIndentAt(source, tok.start),
        fromTooling ? STUDIO_SPECIFIER : undefined,
      )
      if (split) {
        edits.push({ start: tok.start, end: specToken.end, text: split.text })
        rewrites += 1
      }
      continue
    }

    // `export ... from '...'`
    let k = i + 1
    let typeOnly = false
    if (isIdent(tokens[k], 'type') && (isPunct(tokens[k + 1], '{') || isPunct(tokens[k + 1], '*'))) {
      typeOnly = true
      k += 1
    }
    if (!isPunct(tokens[k], '{') && !isPunct(tokens[k], '*')) continue
    const from = findFromClause(tokens, k)
    if (!from) continue
    const specToken = tokens[from.specIdx]
    reserved.push({ start: tok.start, end: specToken.end })
    i = from.specIdx
    if (isPunct(tokens[k], '*')) continue
    const closeBraceIdx = findMatchingBrace(tokens, k)
    if (closeBraceIdx === -1 || closeBraceIdx > from.fromIdx) continue
    const fromTooling = specToken.value === TOOLING_SPECIFIER
    if (specToken.value !== PACKAGE_NAME && !fromTooling) continue
    const items = parseNamedItems(source, k, closeBraceIdx, tokens)
    const multiline = source.slice(tok.start, tokens[closeBraceIdx].end).includes('\n')
    const split = splitRootDeclaration(
      source,
      tokens,
      'export',
      typeOnly,
      '',
      items,
      specToken,
      multiline,
      lineIndentAt(source, tok.start),
      fromTooling ? STUDIO_SPECIFIER : undefined,
    )
    if (split) {
      edits.push({ start: tok.start, end: specToken.end, text: split.text })
      rewrites += 1
    }
  }

  let awaitRewrites = 0
  if (awaitTransform && importsCreateApp) {
    const planned = planAwaitEdits(tokens, reserved)
    for (const edit of planned.edits) edits.push(edit)
    awaitRewrites = planned.count
  }

  if (edits.length === 0) return { code: source, rewrites, awaitRewrites }
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end)
  let code = source
  for (const edit of sorted) {
    code = code.slice(0, edit.start) + edit.text + code.slice(edit.end)
  }
  return { code, rewrites, awaitRewrites }
}

// ---------------------------------------------------------------------------
// Filesystem scan, unsafe-directory guards, atomic writes
// ---------------------------------------------------------------------------

interface ScanFile {
  abs: string
  rel: string
}

interface ParsedArgs {
  dir?: string
  write: boolean
  awaitTransform: boolean
}

function parseMigrateArgs(args: string[]): ParsedArgs {
  const list = args[0] === 'migrate' ? args.slice(1) : args
  let dir: string | undefined
  let write = false
  let awaitTransform = false
  for (const arg of list) {
    if (arg === '--write') {
      if (write) throw new AppError('INVALID_INPUT', `Duplicate --write. ${MIGRATE_USAGE}`)
      write = true
    } else if (arg === '--await') {
      if (awaitTransform) throw new AppError('INVALID_INPUT', `Duplicate --await. ${MIGRATE_USAGE}`)
      awaitTransform = true
    } else if (arg.startsWith('-')) {
      throw new AppError('INVALID_INPUT', `Unknown option ${arg}. ${MIGRATE_USAGE}`)
    } else if (dir !== undefined) {
      throw new AppError('INVALID_INPUT', `Expected a single directory. ${MIGRATE_USAGE}`)
    } else {
      dir = arg
    }
  }
  return { dir, write, awaitTransform }
}

async function resolveMigrationDir(dirArg: string | undefined): Promise<string> {
  const label = dirArg ?? '.'
  const target = resolve(process.cwd(), label)
  let real: string
  try {
    real = await fs.realpath(target)
  } catch {
    throw new AppError('INVALID_INPUT', `Migration directory does not exist: ${label}`)
  }
  let stat
  try {
    stat = await fs.stat(real)
  } catch {
    throw new AppError('INVALID_INPUT', `Migration directory is not readable: ${label}`)
  }
  if (!stat.isDirectory()) {
    throw new AppError('INVALID_INPUT', `Migration path is not a directory: ${label}`)
  }
  const filesystemRoot = parsePath(real).root
  if (real === filesystemRoot) {
    throw new AppError('INVALID_INPUT', 'Refusing to migrate a filesystem root directory')
  }
  let home = ''
  try {
    home = await fs.realpath(homedir())
  } catch {
    home = homedir()
  }
  if (home && real === home) {
    throw new AppError('INVALID_INPUT', 'Refusing to migrate the home directory')
  }
  return real
}

async function collectFiles(root: string): Promise<ScanFile[]> {
  const files: ScanFile[] = []
  const walk = async (dir: string): Promise<void> => {
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      throw new AppError(
        'INVALID_INPUT',
        `Cannot read directory: ${relative(root, dir).split(sep).join('/') || '.'}`,
      )
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const abs = join(dir, entry.name)
      // Never follow symlinks: rewritten files must stay inside the resolved directory.
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        await walk(abs)
        continue
      }
      if (!entry.isFile()) continue
      if (!EXTENSIONS.has(extname(entry.name))) continue
      if (
        entry.name.endsWith('.d.ts') ||
        entry.name.endsWith('.d.mts') ||
        entry.name.endsWith('.d.cts')
      ) {
        continue
      }
      files.push({ abs, rel: relative(root, abs).split(sep).join('/') })
      if (files.length > MAX_FILES) {
        throw new AppError(
          'INVALID_INPUT',
          `Too many files to migrate (limit ${MAX_FILES}); pass a narrower directory`,
        )
      }
    }
  }
  await walk(root)
  return files
}

async function writeAtomically(absPath: string, content: string): Promise<void> {
  const stat = await fs.stat(absPath)
  const tmp = join(
    dirname(absPath),
    `.${basename(absPath)}.migrate-${process.pid}-${randomBytes(4).toString('hex')}.tmp`,
  )
  try {
    await fs.writeFile(tmp, content, { encoding: 'utf8', mode: stat.mode & 0o777 })
    await fs.rename(tmp, absPath)
  } catch (error) {
    await fs.rm(tmp, { force: true }).catch(() => undefined)
    throw error
  }
}

/**
 * Run the 0.12 → 1.0 import migration over `dir` (default: cwd).
 *
 * `args` are the CLI arguments after the `migrate` keyword: `[dir] [--write] [--await]`
 * (the keyword itself is tolerated as a leading argument). Throws AppError
 * INVALID_INPUT for unknown options, nonexistent/non-directory paths, and
 * unsafe targets (filesystem root, home directory). Dry-run by default.
 */
export async function migrateCommand(args: string[]): Promise<MigrateResult> {
  const parsed = parseMigrateArgs(args)
  const root = await resolveMigrationDir(parsed.dir)
  const files = await collectFiles(root)
  const pending: { file: string; abs: string; content: string; rewrites: number; awaitRewrites: number }[] = []

  for (const file of files) {
    let stat
    try {
      stat = await fs.stat(file.abs)
    } catch {
      continue
    }
    if (stat.size > MAX_FILE_BYTES) continue
    let source: string
    try {
      source = await fs.readFile(file.abs, 'utf8')
    } catch {
      continue
    }
    if (!source.includes(PACKAGE_NAME) && !(parsed.awaitTransform && source.includes('createApp'))) {
      continue
    }
    const result = rewriteSource(source, parsed.awaitTransform)
    if (result.rewrites === 0 && result.awaitRewrites === 0) continue
    pending.push({
      file: file.rel,
      abs: file.abs,
      content: result.code,
      rewrites: result.rewrites,
      awaitRewrites: result.awaitRewrites,
    })
  }

  if (parsed.write) {
    for (const item of pending) {
      const target = resolve(root, item.file)
      const relCheck = relative(root, target)
      if (relCheck.startsWith('..') || isAbsolute(relCheck)) {
        throw new AppError('INVALID_INPUT', `Refusing to write outside ${root}: ${item.file}`)
      }
      await writeAtomically(target, item.content)
    }
  }

  return {
    dir: root,
    files: files.length,
    changed: pending.map((item) => item.file),
    changes: pending.map((item) => ({
      file: item.file,
      rewrites: item.rewrites,
      awaitRewrites: item.awaitRewrites,
    })),
    written: parsed.write,
    await: parsed.awaitTransform,
  }
}

/** Exposed for tests: rewrite one source string without touching the filesystem. */
export async function migrateSource(source: string, options: MigrateOptions = {}): Promise<string> {
  return rewriteSource(source, options.await === true).code
}
