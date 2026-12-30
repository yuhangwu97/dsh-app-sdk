export {
  textKnowledge,
  markdownKnowledge,
  type MarkdownDocument,
  type MarkdownKnowledge,
} from './adapters/memory.js'
export { askKnowledge, type AnswerOptions } from './answer.js'
export * from './adapters/postgres.js'
export {
  documentToMarkdown,
  importDocument,
  type DocumentInput,
  type DocumentSource,
} from './documents.js'
export * from './retrieval.js'
export * from './sync.js'
export type { IngestionPolicy, SyncRequest } from './ingestion.js'
export {
  customRagKnowledge,
  difyKnowledge,
  ragflowKnowledge,
  ragDocumentId,
  type CustomRagKnowledgeOptions,
  type RagKnowledgeOptions,
  type RagFlowKnowledgeOptions,
} from './adapters/rag.js'
export * from './sync-batch.js'
export {
  htmlToText,
  htmlDocument,
  htmlKnowledge,
  markdownFromHtml,
  type HtmlDocumentMeta,
  type HtmlTextOptions,
} from './adapters/html.js'
export {
  emailToText,
  emailDocument,
  emailKnowledge,
  emailToMarkdown,
  type EmailDocumentMeta,
  type EmailTextOptions,
} from './adapters/email.js'
export {
  pdfText,
  pdfDocument,
  pdfToText,
  audioTranscript,
  audioDocument,
  audioToText,
  type PdfDocumentMeta,
  type PdfTextOptions,
  type AudioDocumentMeta,
  type AudioTranscriptOptions,
} from './adapters/pdf.js'
export {
  createRerankedKnowledge,
  createRerankKnowledge,
  rerankPassages,
  type HostReranker,
  type RerankOptions,
  type RerankOutput,
  type RerankScore,
} from './rerank.js'
export {
  createVersionedKnowledge,
  versionedKnowledge,
  withKnowledgeMeta,
  withVersionedKnowledge,
  type KnowledgeMetaOptions,
  type VersionMetadata,
  type VersionedDocumentInput,
  type VersionedKnowledge,
  type VersionedKnowledgeOptions,
  type VersionedSearchOptions,
} from './versioned.js'
export {
  createAgenticRag,
  agenticRag,
  agenticKnowledge,
  askAgenticRag,
  type AgenticRag,
  type AgenticRagCitation,
  type AgenticRagOptions,
  type AgenticRagResult,
} from './agentic.js'
export { unifiedKnowledge, type NamedKnowledgeSource, type UnifiedKnowledgeOptions } from './unified.js'
