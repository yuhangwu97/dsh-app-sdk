/**
 * Structural PDF and audio ingestion adapters. No PDF/audio library, no network:
 * the host injects `extractPdf(bytes)` / `transcribe(bytes, meta)`; missing
 * callbacks fail closed with NOT_CONFIGURED.
 */
import { readFile } from 'node:fs/promises'
import { AppError } from '../../contracts/errors.js'

const MAX_INPUT_BYTES = 20 * 1024 * 1024
const DEFAULT_MAX_CHARS = 200_000
const TRUNCATION = '\n...[truncated]...\n'

function invalid(detail: string): never {
  throw new AppError('INVALID_INPUT', detail)
}

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  if (maxChars <= 0) return ''
  if (maxChars <= TRUNCATION.length) return TRUNCATION.slice(0, maxChars)
  const room = maxChars - TRUNCATION.length
  const head = Math.ceil(room / 2)
  return text.slice(0, head) + TRUNCATION + text.slice(text.length - (room - head))
}

function boundChars(value: unknown, fallback: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 32 || value > DEFAULT_MAX_CHARS) invalid('Invalid text limit')
  return value
}

async function readBytes(input: unknown, maxBytes: number): Promise<Uint8Array> {
  let bytes: Uint8Array
  if (input instanceof Uint8Array) bytes = new Uint8Array(input)
  else if (typeof input === 'string') {
    if (!input.trim() || input.length > 4096 || /[\u0000-\u001f\u007f]/.test(input)) invalid('Invalid file path')
    try {
      bytes = new Uint8Array(await readFile(input))
    } catch {
      invalid('Cannot read input file')
    }
  } else if (input && typeof input === 'object' && !Array.isArray(input)) {
    const record = input as Record<string, unknown>
    const data = record.data ?? record.bytes
    if (data instanceof Uint8Array) bytes = new Uint8Array(data)
    else if (typeof data === 'string' || typeof input === 'string') return readBytes(data, maxBytes)
    else invalid('Expected input bytes')
  } else invalid('Expected input bytes')
  if (!bytes.length || bytes.length > maxBytes) invalid('Input bytes are empty or too large')
  return bytes
}

function checkSignal(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new AppError('ABORTED')
}

export interface PdfTextOptions {
  extractPdf?: (bytes: Uint8Array) => string | Promise<string>
  maxChars?: number
  maxBytes?: number
  signal?: AbortSignal
}

function pdfOptions(options: unknown): PdfTextOptions {
  if (typeof options === 'function') return { extractPdf: options as PdfTextOptions['extractPdf'] }
  if (options === undefined) return {}
  if (!options || typeof options !== 'object' || Array.isArray(options)) invalid('Invalid PDF options')
  const record = options as Record<string, unknown>
  for (const key of Object.keys(record)) if (!['extractPdf', 'maxChars', 'maxBytes', 'signal'].includes(key)) invalid('Invalid PDF options')
  if (record.extractPdf !== undefined && typeof record.extractPdf !== 'function') invalid('Invalid PDF extractor')
  if (record.signal !== undefined && typeof (record.signal as AbortSignal).aborted !== 'boolean') invalid('Invalid PDF signal')
  return record as PdfTextOptions
}

/** Extract PDF text with a host-injected `extractPdf`; missing extractor → NOT_CONFIGURED. */
export async function pdfText(input: Uint8Array | string | { data?: Uint8Array; bytes?: Uint8Array; path?: string }, options: PdfTextOptions | ((bytes: Uint8Array) => string | Promise<string>) = {}): Promise<string> {
  const resolved = pdfOptions(options)
  if (typeof resolved.extractPdf !== 'function')
    throw new AppError('NOT_CONFIGURED', 'PDF extraction requires a host-injected extractPdf callback')
  const maxBytes = resolved.maxBytes === undefined ? MAX_INPUT_BYTES : resolved.maxBytes
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_INPUT_BYTES) invalid('Invalid PDF byte limit')
  const maxChars = boundChars(resolved.maxChars, DEFAULT_MAX_CHARS)
  checkSignal(resolved.signal)
  const source = typeof input === 'string' && input.length > 4096 && !input.includes('/') && !input.includes('\\') ? undefined : input
  const bytes = await readBytes(source ?? input, maxBytes)
  checkSignal(resolved.signal)
  let text: unknown
  try {
    text = await resolved.extractPdf(bytes)
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError('RUNTIME_FAILED', 'PDF extraction failed')
  }
  checkSignal(resolved.signal)
  if (typeof text !== 'string' || /\u0000/.test(text)) throw new AppError('INVALID_OUTPUT', 'PDF extractor returned invalid text')
  return truncate(text.trim(), maxChars)
}

export interface PdfDocumentMeta {
  tenant?: string
  id?: string
  revision?: string
  readers?: readonly string[]
  [key: string]: unknown
}

/** Build a MarkdownDocument from PDF bytes/path with a host-injected extractor. */
export async function pdfDocument<T extends PdfDocumentMeta = PdfDocumentMeta>(
  input: Uint8Array | string | ({ data?: Uint8Array; bytes?: Uint8Array; path?: string } & T),
  metaOrOptions: (T & PdfTextOptions) | PdfTextOptions = {},
): Promise<{ markdown: string } & T> {
  const record = input && typeof input === 'object' && !(input instanceof Uint8Array) ? { ...(input as T & Record<string, unknown>) } : null
  const meta = { ...(record ?? {}), ...(metaOrOptions as Record<string, unknown>) }
  const { extractPdf, maxChars, maxBytes, signal, data, bytes, path, ...docMeta } = meta as Record<string, unknown>
  const source = record !== null ? (path ?? data ?? bytes) : input
  if (source === undefined) invalid('Missing PDF input')
  const text = await pdfText(source as Uint8Array | string | { data?: Uint8Array; bytes?: Uint8Array }, {
    ...(extractPdf !== undefined && { extractPdf: extractPdf as PdfTextOptions['extractPdf'] }),
    ...(maxChars !== undefined && { maxChars: maxChars as number }),
    ...(maxBytes !== undefined && { maxBytes: maxBytes as number }),
    ...(signal !== undefined && { signal: signal as AbortSignal }),
  })
  return { ...(docMeta as T), markdown: text }
}

export interface AudioTranscriptOptions {
  transcribe?: (bytes: Uint8Array, meta: { mimeType?: string; durationMs?: number; signal?: AbortSignal }) => string | Promise<string>
  maxChars?: number
  maxBytes?: number
  mimeType?: string
  durationMs?: number
  signal?: AbortSignal
}

function audioOptions(options: unknown): AudioTranscriptOptions {
  if (typeof options === 'function') return { transcribe: options as AudioTranscriptOptions['transcribe'] }
  if (options === undefined) return {}
  if (!options || typeof options !== 'object' || Array.isArray(options)) invalid('Invalid audio options')
  const record = options as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!['transcribe', 'maxChars', 'maxBytes', 'mimeType', 'durationMs', 'signal'].includes(key)) invalid('Invalid audio options')
  }
  if (record.transcribe !== undefined && typeof record.transcribe !== 'function') invalid('Invalid audio transcribe callback')
  if (record.mimeType !== undefined && (typeof record.mimeType !== 'string' || !record.mimeType.trim() || record.mimeType.length > 128)) invalid('Invalid audio mime type')
  if (record.durationMs !== undefined && (typeof record.durationMs !== 'number' || !Number.isFinite(record.durationMs) || record.durationMs < 0)) invalid('Invalid audio duration')
  if (record.signal !== undefined && typeof (record.signal as AbortSignal).aborted !== 'boolean') invalid('Invalid audio signal')
  return record as AudioTranscriptOptions
}

/** Transcribe audio with a host-injected callback; missing callback → NOT_CONFIGURED. */
export async function audioTranscript(input: Uint8Array | string | { data?: Uint8Array; bytes?: Uint8Array; path?: string }, options: AudioTranscriptOptions | ((bytes: Uint8Array, meta: { mimeType?: string; durationMs?: number; signal?: AbortSignal }) => string | Promise<string>) = {}): Promise<string> {
  const resolved = audioOptions(options)
  if (typeof resolved.transcribe !== 'function')
    throw new AppError('NOT_CONFIGURED', 'Audio transcription requires a host-injected transcribe callback')
  const maxBytes = resolved.maxBytes === undefined ? MAX_INPUT_BYTES : resolved.maxBytes
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_INPUT_BYTES) invalid('Invalid audio byte limit')
  const maxChars = boundChars(resolved.maxChars, DEFAULT_MAX_CHARS)
  checkSignal(resolved.signal)
  const record = input && typeof input === 'object' && !(input instanceof Uint8Array) ? input as { data?: Uint8Array; bytes?: Uint8Array; path?: string } : undefined
  const bytes = await readBytes(record?.path ?? record?.data ?? record?.bytes ?? input, maxBytes)
  checkSignal(resolved.signal)
  const meta = {
    ...(resolved.mimeType !== undefined && { mimeType: resolved.mimeType }),
    ...(resolved.durationMs !== undefined && { durationMs: resolved.durationMs }),
    ...(resolved.signal !== undefined && { signal: resolved.signal }),
  }
  // Expose common callback shapes without changing the Uint8Array contract.
  const payload = new Uint8Array(bytes)
  for (const [key, value] of Object.entries({ bytes: payload, ...meta })) Object.defineProperty(payload, key, { value, enumerable: false, configurable: true })
  let text: unknown
  try {
    text = await resolved.transcribe(payload, meta)
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError('RUNTIME_FAILED', 'Audio transcription failed')
  }
  checkSignal(resolved.signal)
  if (typeof text !== 'string' || /\u0000/.test(text)) throw new AppError('INVALID_OUTPUT', 'Audio transcriber returned invalid text')
  return truncate(text.trim(), maxChars)
}

export interface AudioDocumentMeta {
  tenant?: string
  id?: string
  revision?: string
  readers?: readonly string[]
  [key: string]: unknown
}

/** Build a MarkdownDocument from audio bytes/path with a host-injected transcriber. */
export async function audioDocument<T extends AudioDocumentMeta = AudioDocumentMeta>(
  input: Uint8Array | string | ({ data?: Uint8Array; bytes?: Uint8Array; path?: string } & T),
  metaOrOptions: (T & AudioTranscriptOptions) | AudioTranscriptOptions = {},
): Promise<{ markdown: string } & T> {
  const record = input && typeof input === 'object' && !(input instanceof Uint8Array) ? { ...(input as T & Record<string, unknown>) } : null
  const meta = { ...(record ?? {}), ...(metaOrOptions as Record<string, unknown>) }
  const { transcribe, maxChars, maxBytes, mimeType, durationMs, signal, data, bytes, path, ...docMeta } = meta as Record<string, unknown>
  const source = record !== null ? (path ?? data ?? bytes) : input
  if (source === undefined) invalid('Missing audio input')
  const text = await audioTranscript(source as Uint8Array | string | { data?: Uint8Array; bytes?: Uint8Array }, {
    ...(transcribe !== undefined && { transcribe: transcribe as AudioTranscriptOptions['transcribe'] }),
    ...(maxChars !== undefined && { maxChars: maxChars as number }),
    ...(maxBytes !== undefined && { maxBytes: maxBytes as number }),
    ...(mimeType !== undefined && { mimeType: mimeType as string }),
    ...(durationMs !== undefined && { durationMs: durationMs as number }),
    ...(signal !== undefined && { signal: signal as AbortSignal }),
  })
  return { ...(docMeta as T), markdown: text }
}

export const pdfToText = pdfText
export const audioToText = audioTranscript
