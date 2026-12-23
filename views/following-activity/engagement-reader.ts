import type { QueryResultRow } from 'pg'

import {
  toViewRecordContext,
  type ViewRecordContext,
} from '../../src/views/record-reader.js'

/**
 * Current engagement counts for one record URI.
 *
 * Each count is omitted when the query could not return a valid non-negative
 * integer; a successful batch query returns 0 for URIs without matching refs.
 */
export interface ViewEngagementCounts {
  readonly likeCount?: number
  readonly repostCount?: number
  readonly replyCount?: number
}

/** One combined record-and-engagement hydration batch for requested URIs. */
export interface ViewEngagementHydration {
  readonly records: ReadonlyMap<string, ViewRecordContext>
  readonly custom: ReadonlyMap<string, ViewEngagementCounts>
}

export interface ViewEngagementReader {
  getByUris(uris: readonly string[]): Promise<ViewEngagementHydration>
}

export interface ViewEngagementQueryRow extends QueryResultRow {
  readonly uri: string
  readonly cid: string | null
  readonly collection: string | null
  readonly record: unknown
  readonly like_count: string | number | null
  readonly repost_count: string | number | null
  readonly reply_count: string | number | null
}

export interface ViewEngagementQueryExecutor {
  query(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ readonly rows: readonly Record<string, unknown>[] }>
}

/**
 * Reads current record rows and following-activity engagement counts for
 * requested URIs in one statement. Counts start from HappyView's
 * (target_uri, collection) index and re-check each defining record field,
 * because `happyview_record_refs` contains every `at://` string anywhere in a
 * record.
 */
export const ENGAGEMENT_QUERY = `
  WITH requested(uri) AS (
    SELECT DISTINCT uri
    FROM unnest($1::text[]) AS input(uri)
  ),
  referenced_sources AS (
    SELECT
      ref.target_uri AS uri,
      source.uri AS source_uri,
      source.did AS source_did,
      source.collection AS source_collection,
      decoded.value AS record_json
    FROM happyview_record_refs AS ref
    JOIN happyview_records AS source ON source.uri = ref.source_uri
    CROSS JOIN LATERAL (
      SELECT CASE WHEN pg_input_is_valid(source.record, 'jsonb')
        THEN source.record::jsonb ELSE NULL::jsonb END AS value
      OFFSET 0
    ) AS decoded
    WHERE ref.target_uri = ANY($1::text[])
      AND ref.collection IN (
        'app.certified.feed.like',
        'app.certified.feed.repost',
        'org.hypercerts.context.attachment'
      )
  ),
  ref_counts AS (
    SELECT
      referenced_sources.uri,
      COUNT(DISTINCT referenced_sources.source_did) FILTER (
        WHERE referenced_sources.source_collection =
            'app.certified.feed.like'
          AND referenced_sources.record_json->'subject'->>'uri' =
            referenced_sources.uri
      ) AS like_count,
      COUNT(DISTINCT referenced_sources.source_did) FILTER (
        WHERE referenced_sources.source_collection =
            'app.certified.feed.repost'
          AND referenced_sources.record_json->'subject'->>'uri' =
            referenced_sources.uri
      ) AS repost_count,
      COUNT(DISTINCT referenced_sources.source_uri) FILTER (
        WHERE referenced_sources.source_collection =
            'org.hypercerts.context.attachment'
          AND referenced_sources.record_json->>'contentType' = 'comment'
          AND EXISTS (
            SELECT 1
            FROM jsonb_array_elements(
              CASE
                WHEN jsonb_typeof(
                  referenced_sources.record_json->'subjects'
                ) = 'array'
                  THEN referenced_sources.record_json->'subjects'
                ELSE '[]'::jsonb
              END
            ) AS subject(value)
            WHERE subject.value->>'uri' = referenced_sources.uri
          )
      ) AS reply_count
    FROM referenced_sources
    GROUP BY referenced_sources.uri
  )
  SELECT
    requested.uri,
    record.cid,
    record.collection,
    record.record,
    COALESCE(ref_counts.like_count, 0) AS like_count,
    COALESCE(ref_counts.repost_count, 0) AS repost_count,
    COALESCE(ref_counts.reply_count, 0) AS reply_count
  FROM requested
  LEFT JOIN happyview_records AS record ON record.uri = requested.uri
  LEFT JOIN ref_counts ON ref_counts.uri = requested.uri
`

const parseCount = (value: unknown): number | undefined => {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined
  }
  if (typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value)) {
    const parsed = Number(value)
    return Number.isSafeInteger(parsed) ? parsed : undefined
  }
  return undefined
}

/** Reads record contexts and engagement counts for requested URIs in one batch query. */
export class PostgresViewEngagementReader implements ViewEngagementReader {
  constructor(private readonly database: ViewEngagementQueryExecutor) {}

  async getByUris(uris: readonly string[]): Promise<ViewEngagementHydration> {
    const uniqueUris = [...new Set(uris)]
    if (uniqueUris.length === 0) {
      return { records: new Map(), custom: new Map() }
    }

    const result = await this.database.query(ENGAGEMENT_QUERY, [uniqueUris])
    const requested = new Set(uniqueUris)
    const seenUris = new Set<string>()
    const records = new Map<string, ViewRecordContext>()
    const custom = new Map<string, ViewEngagementCounts>()
    for (const row of result.rows) {
      const uri = row.uri
      if (typeof uri !== 'string' || !requested.has(uri)) {
        throw new Error(
          'View engagement query returned an unrequested URI; verify the requested-URI projection and bind order before serving hydrated view pages.',
        )
      }
      if (seenUris.has(uri)) {
        throw new Error(
          'View engagement query returned duplicate rows for the same requested URI; verify the requested-URI and count joins preserve one row per URI before serving hydrated view pages.',
        )
      }
      seenUris.add(uri)
      const context = toViewRecordContext(
        uri,
        row.cid,
        row.collection,
        row.record,
      )
      if (context !== undefined) records.set(uri, context)
      const likeCount = parseCount(row.like_count)
      const repostCount = parseCount(row.repost_count)
      const replyCount = parseCount(row.reply_count)
      custom.set(uri, {
        ...(likeCount === undefined ? {} : { likeCount }),
        ...(repostCount === undefined ? {} : { repostCount }),
        ...(replyCount === undefined ? {} : { replyCount }),
      })
    }
    return { records, custom }
  }
}
