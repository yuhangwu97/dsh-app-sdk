import { AppError } from '../../contracts/errors.js'
import {
  DocumentRevisionConflict,
  documentSchema,
  registerSyncMetadata,
  type Knowledge,
  type MarkdownDocument,
  type Passage,
} from '../../contracts/knowledge.js'
import { identity, type Principal } from '../../contracts/principal.js'
import { acquirePostgres, type CheckpointStore, type PostgresConnection, type PostgresPool } from '../../contracts/storage.js'
import { keywords, splitDocument } from '../chunking.js'
export { postgresSchema, postgresConsoleSchema, postgresKeywordIndex } from './postgres-schema.js'
export type { PostgresPool } from '../../contracts/storage.js'
export { postgresHaPool, postgresHaSchema, postgresPatroniSchema, type PostgresHaRoute } from './postgres-ha.js'
export { patroniEtcdAuthority, type PatroniEtcdOptions } from './postgres-patroni.js'

export interface EmbeddingModel {
  /** Include the model revision and preprocessing version. */
  id: string
  dimensions: number
  minSimilarity: number
  embed(text: string, kind: 'query' | 'passage'): Promise<readonly number[]>
}
export interface PostgresOptions {
  tenant: string
  reader: PostgresPool
  writer?: PostgresPool
  embedding?: EmbeddingModel
  /** Requires the optional postgresKeywordIndex migration. Applies to lexical search only. */
  keywordIndex?: boolean
  /** One score per visible candidate. A higher score ranks earlier. */
  rerank?: (query: string, candidates: readonly Readonly<Passage>[]) => Promise<readonly number[]>
}
export interface PostgresKnowledge extends Knowledge {
  upsert(
    doc: MarkdownDocument,
    expectedRevision?: string,
    checkWrite?: () => Promise<void>,
  ): Promise<void>
  remove(
    tenant: string,
    id: string,
    expectedRevision: string,
    checkWrite?: () => Promise<void>,
  ): Promise<boolean>
}

async function transaction<T>(
  pool: PostgresPool,
  tenant: string,
  purpose: 'read' | 'ingest' | 'workflow',
  action: (c: PostgresConnection) => Promise<T>,
): Promise<T> {
  const c = await acquirePostgres(pool)
  let destroy = false
  try {
    await c.query(purpose === 'read' ? 'BEGIN READ ONLY' : 'BEGIN')
    // Application traffic never uses the schema owner or an RLS-bypassing role.
    const binding = await c.query(
      `SELECT 1 FROM dsh_app.bindings b JOIN pg_catalog.pg_roles r ON r.rolname=b.login
      WHERE b.login=session_user AND current_user=session_user AND NOT r.rolsuper AND NOT r.rolbypassrls
      AND b.tenant=$1 AND b.purpose=$2`,
      [tenant, purpose],
    )
    if (binding.rows.length !== 1) throw new AppError('DENIED')
    const result = await action(c)
    await c.query('COMMIT')
    return result
  } catch (e) {
    try {
      await c.query('ROLLBACK')
    } catch {
      destroy = true
    }
    throw e
  } finally {
    c.release(destroy)
  }
}

function nonempty(s: unknown): s is string {
  return typeof s === 'string' && !!s.trim() && !s.includes('\0')
}

async function vector(model: EmbeddingModel | undefined, text: string, kind: 'query' | 'passage') {
  if (!model) return null
  const raw = await model.embed(text, kind)
  if (
    !Array.isArray(raw) ||
    raw.length !== model.dimensions ||
    Array.from(raw).some((n) => typeof n !== 'number' || !Number.isFinite(Math.fround(n))) ||
    !raw.some((n) => Math.fround(n) !== 0)
  )
    throw new AppError('INVALID_OUTPUT', 'Invalid embedding')
  return JSON.stringify(raw)
}

// A lexical search only needs matching passages. The optional postings lookup
// narrows the input under RLS. The original terms determine all scores and ties.
function lexicalQuery(indexed: boolean) {
  // Bound posting reads for common terms. The extra row selects an exact scan,
  // never a truncated candidate set. OFFSET 0 keeps the selective path keyed.
  const source = indexed ? `(
   WITH hits AS MATERIALIZED (
     SELECT document,ordinal FROM dsh_app.passage_terms
     WHERE tenant=$1 AND term_hash=ANY(ARRAY(
       SELECT md5(term)::uuid FROM unnest($2::text[]) term
     ))
     LIMIT 129
   )
   SELECT p.* FROM (SELECT DISTINCT document,ordinal FROM hits) h
   CROSS JOIN LATERAL (
     SELECT document,ordinal,revision,body,terms FROM dsh_app.passages
     WHERE tenant=$1 AND document=h.document AND ordinal=h.ordinal OFFSET 0
   ) p
   WHERE (SELECT count(*) FROM hits) <= 128
   UNION ALL
   SELECT document,ordinal,revision,body,terms FROM dsh_app.passages
   WHERE tenant=$1 AND (SELECT count(*) FROM hits) > 128
 ) candidates` : 'dsh_app.passages'
  return `
 SELECT document,ordinal,revision,body
 FROM ${source}
 WHERE ${indexed ? '' : 'tenant=$1 AND '}terms && $2::text[]
 ORDER BY (SELECT count(*) FROM unnest(terms) term WHERE term=ANY($2::text[])) DESC,
          document COLLATE "C",ordinal
 LIMIT $3`
}

// Use exact distances over visible passages. The two ranked lists are combined by
// reciprocal rank fusion. No vector from another embedding space is compared.
const retrieve = `
WITH visible AS MATERIALIZED (
 SELECT document,ordinal,revision,body,
   (SELECT count(*) FROM unnest(terms) term WHERE term=ANY($2::text[])) AS hits,
   CASE WHEN model=$3 AND public.vector_dims(embedding)=$4
     THEN 1 - (embedding OPERATOR(public.<=>) $5::public.vector) END AS similarity
 FROM dsh_app.passages
 WHERE tenant=$1
), ranks AS (
 SELECT *,
   CASE WHEN hits>0 THEN row_number() OVER(ORDER BY hits DESC,document COLLATE "C",ordinal) END AS lexical,
   CASE WHEN similarity>=$6 THEN row_number() OVER(ORDER BY similarity DESC NULLS LAST,document COLLATE "C",ordinal) END AS semantic
 FROM visible
)
SELECT document,ordinal,revision,body FROM ranks
WHERE lexical IS NOT NULL OR semantic IS NOT NULL
ORDER BY coalesce(1.0/(60+lexical),0)+coalesce(1.0/(60+semantic),0) DESC,document COLLATE "C",ordinal
LIMIT $7`

export function postgresKnowledge(options: PostgresOptions): PostgresKnowledge {
  const { tenant, reader, writer, rerank } = options
  const lexical = lexicalQuery(options.keywordIndex === true)
  const model = options.embedding
  const embedding = model && {
    id: model.id,
    dimensions: model.dimensions,
    minSimilarity: model.minSimilarity,
    embed: model.embed.bind(model),
  }
  if (
    !nonempty(tenant) ||
    !reader ||
    (options.keywordIndex !== undefined && typeof options.keywordIndex !== 'boolean') ||
    (embedding &&
      (!nonempty(embedding.id) ||
        !Number.isInteger(embedding.dimensions) ||
        embedding.dimensions < 1 ||
        embedding.dimensions > 16000 ||
        !Number.isFinite(embedding.minSimilarity) ||
        embedding.minSimilarity < -1 ||
        embedding.minSimilarity > 1))
  )
    throw new AppError('INVALID_INPUT', 'Invalid tenant or embedding settings')

  function passages(rows: Record<string, unknown>[]) {
    return rows.map((r) => ({
      id: String(r.document) + '#p' + r.ordinal,
      revision: String(r.revision),
      text: String(r.body),
    }))
  }
  async function reload(ids: readonly string[], who: Principal) {
    const principal = identity(who)
    if (principal.tenant !== tenant) throw new AppError('DENIED')
    if (ids.length > 50) throw new AppError('INVALID_INPUT')
    const keys = ids.map((id) => {
      const m = /^([\s\S]+)#p([1-9]\d*)$/.exec(id)
      if (!m || Number(m[2]) > 2147483647) throw new AppError('INVALID_INPUT')
      return { document: m[1], ordinal: Number(m[2]) }
    })
    return transaction(reader, tenant, 'read', async (c) => {
      await c.query("SELECT set_config('dsh_app.reader',$1,true)", [principal.user])
      const { rows } = await c.query(
        `SELECT p.document,p.ordinal,p.revision,p.body FROM dsh_app.passages p
        JOIN unnest($2::text[],$3::integer[]) k(document,ordinal)
        ON k.document=p.document AND k.ordinal=p.ordinal WHERE p.tenant=$1`,
        [tenant, keys.map((k) => k.document), keys.map((k) => k.ordinal)],
      )
      return passages(rows)
    })
  }
  // Lock a document even before the first insert. Replace all its passages atomically.
  async function change<T>(
    id: string,
    expected: string | undefined,
    fn: (c: PostgresConnection, previous?: { readers: string[] | null }) => Promise<T>,
    checkWrite?: () => Promise<void>,
  ) {
    if (!writer) throw new AppError('DENIED')
    return transaction(writer, tenant, 'ingest', async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        JSON.stringify([tenant, id]),
      ])
      const {
        rows: [current],
      } = await c.query(
        'SELECT revision,readers FROM dsh_app.passages WHERE tenant=$1 AND document=$2 AND ordinal=1',
        [tenant, id],
      )
      if (current && current.revision !== expected)
        throw new DocumentRevisionConflict()
      if (current)
        await c.query('DELETE FROM dsh_app.passages WHERE tenant=$1 AND document=$2', [tenant, id])
      const result = await fn(
        c,
        current ? { readers: current.readers as string[] | null } : undefined,
      )
      // Session or grant may have changed during embedding or while waiting on the lock.
      if (checkWrite) await checkWrite()
      return result
    })
  }

  const index: PostgresKnowledge = {
    reload,
    async upsert(input, expected, checkWrite) {
      const parsed = documentSchema.safeParse(input)
      if (!parsed.success || expected === parsed.data.revision) throw new AppError('INVALID_INPUT')
      const doc = parsed.data
      if (doc.tenant !== tenant || !writer) throw new AppError('DENIED')
      const chunks = splitDocument(doc)
      if (embedding) {
        // Validate binding and revision before exposing any text to the embedding service.
        // Recheck under the write lock because another writer may win during inference.
        await transaction(writer, tenant, 'ingest', async (c) => {
          const { rows } = await c.query(
            'SELECT revision FROM dsh_app.passages WHERE tenant=$1 AND document=$2 AND ordinal=1',
            [tenant, doc.id],
          )
          if (rows[0]?.revision !== expected)
            throw new DocumentRevisionConflict()
        })
      }
      // Never hold a transaction open during external embedding calls.
      const embeddings: (string | null)[] = []
      for (const chunk of chunks) {
        if (embedding && checkWrite) await checkWrite()
        embeddings.push(await vector(embedding, chunk.text, 'passage'))
      }
      await change(
        doc.id,
        expected,
        async (c, previous) => {
          if (!previous && expected !== undefined)
            throw new DocumentRevisionConflict()
          const readers = doc.readers ?? previous?.readers ?? null
          for (const [i, chunk] of chunks.entries()) {
            await c.query(
              `INSERT INTO dsh_app.passages
            (tenant,document,ordinal,revision,readers,body,terms,model,embedding)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::public.vector)`,
              [
                tenant,
                doc.id,
                i + 1,
                doc.revision,
                readers,
                chunk.text,
                [...chunk.terms],
                embedding?.id ?? null,
                embeddings[i],
              ],
            )
          }
        },
        checkWrite,
      )
    },
    async remove(target, id, expected, checkWrite) {
      if (tenant !== target) throw new AppError('DENIED')
      if (!nonempty(id) || !nonempty(expected)) throw new AppError('INVALID_INPUT')
      return change(id, expected, async (_c, current) => !!current, checkWrite)
    },
    async search(query, who, limit = 5) {
      const principal = identity(who)
      if (principal.tenant !== tenant) throw new AppError('DENIED')
      if (!nonempty(query) || !Number.isInteger(limit) || limit < 1 || limit > 50)
        throw new AppError('INVALID_INPUT')
      const terms = [...keywords(query)]
      if (!terms.length) throw new AppError('INVALID_INPUT')
      if (embedding) await transaction(reader, tenant, 'read', async () => {})
      const q = await vector(embedding, query, 'query')
      const visible = () =>
        transaction(reader, tenant, 'read', async (c) => {
          await c.query("SELECT set_config('dsh_app.reader',$1,true)", [principal.user])
          const count = rerank ? Math.max(20, limit) : limit
          if (!embedding) {
            const { rows } = await c.query(lexical, [tenant, terms, count])
            return passages(rows)
          }
          const { rows } = await c.query(retrieve, [
            tenant,
            terms,
            embedding.id,
            embedding.dimensions,
            q,
            embedding.minSimilarity,
            count,
          ])
          return passages(rows)
        })
      const candidates = await visible()
      if (!rerank || !candidates.length) return candidates
      const scores = await rerank(query, structuredClone(candidates))
      if (
        !Array.isArray(scores) ||
        scores.length !== candidates.length ||
        Array.from(scores).some((n) => !Number.isFinite(n))
      )
        throw new AppError('INVALID_OUTPUT', 'Expected one finite score per candidate')
      const ranked = candidates
        .map((p, i) => ({ p, score: scores[i] }))
        .sort((a, b) => b.score - a.score)
      // Do not release stale data if the reranker ran while access was revoked.
      const current = await reload(
        candidates.map((p) => p.id),
        principal,
      )
      return ranked
        .map((x) => x.p)
        .filter((p) =>
          current.some((c) => c.id === p.id && c.revision === p.revision && c.text === p.text),
        )
        .slice(0, limit)
    },
  }
  registerSyncMetadata(index, {
    model: embedding?.id,
    dimensions: embedding?.dimensions,
    async read(target, ids) {
      if (target !== tenant || !writer) throw new AppError('DENIED')
      return transaction(writer, tenant, 'ingest', async (c) => {
        const { rows } = await c.query(
          `SELECT document, revision, readers, model, public.vector_dims(embedding) AS dimensions
           FROM dsh_app.passages WHERE tenant=$1 AND document=ANY($2::text[]) AND ordinal=1`,
          [tenant, ids],
        )
        return new Map(
          rows.map((r) => [
            String(r.document),
            {
              revision: String(r.revision),
              readers: (r.readers ?? undefined) as string[] | undefined,
              model: r.model === null ? undefined : String(r.model),
              dimensions: r.dimensions === null ? undefined : Number(r.dimensions),
            },
          ]),
        )
      })
    },
  })
  return index
}

export interface PostgresCheckpointStore extends CheckpointStore {
  /** Insert a new record and reserve its immutable indexes in one transaction.
   * An existing record returns false. A mismatched index aborts the whole claim. */
  createWithBindings(key: string, value: string, bindings: Readonly<Record<string, string>>): Promise<boolean>
}

/** Supply a workflow-only pool. Checkpoint keys and values stay opaque to storage. */
export function postgresCheckpointStore({
  tenant,
  pool,
}: {
  tenant: string
  pool: PostgresPool
}): PostgresCheckpointStore {
  if (!nonempty(tenant)) throw new AppError('INVALID_INPUT')
  function insert(c: PostgresConnection, key: string, value: string) {
    return c.query(
      'INSERT INTO dsh_app.checkpoints (tenant,key,value) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING 1',
      [tenant, key, value],
    )
  }
  return {
    tenant,
    scanApprovals(prefix, after, limit) {
      return transaction(pool, tenant, 'workflow', async c => {
        const { rows } = await c.query(
          `SELECT key FROM dsh_app.checkpoints WHERE tenant=$1 AND starts_with(key,$2)
           AND key > $3 ORDER BY key LIMIT $4`, [tenant, prefix, after, limit])
        return rows.map(row => String(row.key))
      })
    },
    scanTasks(after, limit, group) {
      return transaction(pool, tenant, 'workflow', async c => {
        const { rows } = await c.query(
          `SELECT key, value FROM dsh_app.checkpoints
           WHERE tenant=$1 AND key LIKE 'app-task.v1.%' AND key > $2
             AND position('"job":' in value) > 0
             AND position($4 in value) > 0
           ORDER BY key LIMIT $3`, [tenant, after, limit, '"group":"' + group + '"'])
        return rows.map(row => ({ key: String(row.key), value: String(row.value) }))
      })
    },
    read(key) {
      return transaction(pool, tenant, 'workflow', async (c) => {
        const result = await c.query(
          'SELECT value FROM dsh_app.checkpoints WHERE tenant=$1 AND key=$2',
          [tenant, key],
        )
        return result.rows.length ? String(result.rows[0].value) : null
      })
    },
    compareAndSwap(key, expected, next) {
      return transaction(pool, tenant, 'workflow', async (c) => {
        const result =
          expected === null
            ? await insert(c, key, next)
            : await c.query(
                'UPDATE dsh_app.checkpoints SET value=$3 WHERE tenant=$1 AND key=$2 AND value=$4 RETURNING 1',
                [tenant, key, next, expected],
              )
        return result.rows.length === 1
      })
    },
    createWithBindings(key, value, bindings) {
      if (!nonempty(key) || typeof value !== 'string' || !bindings ||
          ![Object.prototype, null].includes(Object.getPrototypeOf(bindings))) throw new AppError('INVALID_INPUT')
      const entries = Object.entries(bindings).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      if (!entries.length || entries.some(([id, v]) => !nonempty(id) || id === key || typeof v !== 'string'))
        throw new AppError('INVALID_INPUT')
      return transaction(pool, tenant, 'workflow', async c => {
        if (!(await insert(c, key, value)).rows.length) return false
        for (const [id, binding] of entries) {
          // Older writers could commit a matching index before the claim.
          const { rows } = await c.query(
            `INSERT INTO dsh_app.checkpoints AS pin (tenant,key,value) VALUES ($1,$2,$3)
             ON CONFLICT (tenant,key) DO UPDATE SET value=EXCLUDED.value
             WHERE pin.value=EXCLUDED.value RETURNING 1`,
            [tenant, id, binding])
          if (!rows.length) throw new AppError('REVISION_CONFLICT')
        }
        return true
      })
    },
  }
}
