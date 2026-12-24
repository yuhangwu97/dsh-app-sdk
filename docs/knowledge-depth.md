# Knowledge depth: HTML/email/PDF/audio, rerank, versions and agentic RAG

Adds richer ingestion, host-driven reranking, versioned knowledge and a bounded agentic RAG loop. **Status (Unreleased on `main`):** library in tree, `/knowledge` exports; 0.13.0 release-candidate branch predates this batch.

## 1. API (`@yuhangwu97/dsh-app-sdk/knowledge`)

- **HTML/email adapters** (`htmlToText`/`htmlDocument`/`htmlKnowledge`, `emailToText`/`emailDocument`/`emailKnowledge`): regex/token-based text extraction (**not a full parser**, no sanitizer); strips scripts/nav; email is RFC822-ish (multipart/attachments omitted); bounded; HTML is untrusted input.
- **PDF/audio** (`pdfText`/`pdfToText`, `audioTranscript`/`audioToText`): **host-injected `extractPdf`/`transcribe`**; missing implementation → `NOT_CONFIGURED`; no PDF/audio library, parser or network; host owns extraction quality.
- **Rerank** (`createRerankedKnowledge`): host-driven reranker (`HostReranker`); hybrid/lexical fallback; no built-in rerank model/network.
- **Version/expiry** (`createVersionedKnowledge`): process-local history (fake clock), ACL/tenant; no shared version store.
- **Agentic RAG** (`createAgenticRag`/`agenticRag`): bounded HostModel loop; citations, usage, fallback; no unbounded loops, no model/network built in.

## 2. Limitations

- HTML/email extraction is regex/token-based — not a full HTML parser/email MIME parser, no sanitizer; scripts/nav stripped; multipart/attachments omitted; untrusted input (`<untrusted_evidence>` rules apply).
- PDF/audio require host-injected `extractPdf`/`transcribe`; missing → `NOT_CONFIGURED`; no PDF/audio library or OCR/transcription service.
- Rerank/agentic loop are host-driven/bounded (HostModel only); no built-in embedding/rerank/LLM model or network; citations are structural, not a guarantee.
- Version history is process-local (fake clock tests); no shared/durable version store; ACL/tenant are host hooks; no PII guarantees.
- Tests: `test/knowledge-depth.test.mjs` (10). See also [Knowledge API](knowledge-api.md) · [RAG](rag.md) · [Connectors breadth](connectors-breadth.md).
