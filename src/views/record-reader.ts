import type { QueryResultRow } from 'pg'

import { parseJsonRecord } from './json-record.js'

const RECORD_QUERY = `
  SELECT uri, cid, collection, record
  FROM happyview_records
  WHERE uri = ANY($1::text[])
`

export interface ViewRecordQueryRow extends QueryResultRow {
  readonly uri: string
  readonly cid: string
  readonly collection: string
  readonly record: unknown
}

/** Current HappyView record row for one requested URI. */
export interface ViewRecordContext {
  readonly uri: string
  readonly cid: string
  readonly collection: string
  readonly record: unknown
}

export interface ViewRecordQueryExecutor {
  query(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ readonly rows: readonly ViewRecordQueryRow[] }>
}

export interface ViewRecordReader {
  getByUris(
    uris: readonly string[],
  ): Promise<ReadonlyMap<string, ViewRecordContext>>
}

const isRecordObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Builds a current record context from one HappyView row when its JSON is a valid object. */
export const toViewRecordContext = (
  uri: string,
  cid: unknown,
  collection: unknown,
  record: unknown,
): ViewRecordContext | undefined => {
  if (typeof cid !== 'string' || typeof collection !== 'string') {
    return undefined
  }
  const parsed = parseJsonRecord(record)
  if (!isRecordObject(parsed)) return undefined
  return { uri, cid, collection, record: parsed }
}

/** Reads current records for requested URIs in one batch. */
export class PostgresViewRecordReader implements ViewRecordReader {
  constructor(private readonly database: ViewRecordQueryExecutor) {}

  async getByUris(
    uris: readonly string[],
  ): Promise<ReadonlyMap<string, ViewRecordContext>> {
    const uniqueUris = [...new Set(uris)]
    if (uniqueUris.length === 0) return new Map()

    const result = await this.database.query(RECORD_QUERY, [uniqueUris])
    const requested = new Set(uniqueUris)
    const seenUris = new Set<string>()
    const contexts = new Map<string, ViewRecordContext>()
    for (const row of result.rows) {
      if (!requested.has(row.uri)) {
        throw new Error(
          'View record query returned an unrequested URI; verify the requested-URI projection and bind order before serving hydrated view pages.',
        )
      }
      if (seenUris.has(row.uri)) {
        throw new Error(
          'View record query returned duplicate rows for the same requested URI; verify the primary-key lookup before serving hydrated view pages.',
        )
      }
      seenUris.add(row.uri)
      const context = toViewRecordContext(
        row.uri,
        row.cid,
        row.collection,
        row.record,
      )
      if (context === undefined) continue
      contexts.set(row.uri, context)
    }
    return contexts
  }
}
