import type { QueryResultRow } from 'pg'

import {
  decodeCursor,
  encodeCursor,
  timestampUriCursor,
  type CursorCodec,
  type FeedCursor,
} from '../feed/cursor.js'
import type {
  NormalizedViewParams,
  ViewFeedConfig,
  ViewFeedMetadata,
  ViewFeedPage,
  ViewFeedPageRequest,
  ViewFeedParamsParser,
  ViewFeedRow,
} from './types.js'

/** Options shared by every production view feed factory used by the generated registry. */
export interface ViewFeedFactoryOptions {
  readonly trustedQualityLabelerDids: readonly string[]
}

/** Minimal query executor used by one view feed's typed row selection. */
export interface ViewSqlQueryExecutor<Row extends QueryResultRow> {
  query(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ readonly rows: readonly Row[] }>
}

/** Runtime dependencies for one registered view feed. */
export interface ViewSqlRuntime<Row extends QueryResultRow> {
  readonly database: ViewSqlQueryExecutor<Row>
}

export interface ViewSqlFeedDefinition<
  Row extends QueryResultRow,
  Params extends NormalizedViewParams = NormalizedViewParams,
> extends ViewFeedMetadata {
  readonly parseParams: ViewFeedParamsParser<Params>
  readonly sql: string
  readonly bind: (input: {
    readonly request: ViewFeedPageRequest<Params>
    readonly cursor: FeedCursor | undefined
    readonly fetchLimit: number
  }) => readonly unknown[]
  readonly mapRow: (row: Row) => ViewFeedRow
}

const viewRowCursor: CursorCodec<FeedCursor, ViewFeedRow> = {
  decode: (value) => timestampUriCursor.decode(value),
  encode: (row) =>
    timestampUriCursor.encode({
      uri: row.uri,
      sortValue: row.sortAt,
    }),
}

/** Builds one view feed over one query executor with limit + 1 pagination and a feed-scoped cursor. */
export const defineSqlViewFeed = <
  Row extends QueryResultRow,
  Params extends NormalizedViewParams = NormalizedViewParams,
>(
  runtime: ViewSqlRuntime<Row>,
  definition: ViewSqlFeedDefinition<Row, Params>,
): ViewFeedConfig<Params> => ({
  id: definition.id,
  description: definition.description,
  requiresViewer: definition.requiresViewer,
  paramsType: definition.paramsType,
  acceptedParams: definition.acceptedParams,
  supportedKinds: definition.supportedKinds,
  defaultLimit: definition.defaultLimit,
  maxLimit: definition.maxLimit,
  ...(definition.grouping === undefined
    ? {}
    : { grouping: definition.grouping }),
  recordViews: definition.recordViews,
  ...(definition.customRecordViews === undefined
    ? {}
    : { customRecordViews: definition.customRecordViews }),
  ...(definition.hydrateRecords === undefined
    ? {}
    : { hydrateRecords: definition.hydrateRecords }),
  parseParams: definition.parseParams,
  async loadPage(request): Promise<ViewFeedPage> {
    const cursor = decodeCursor(definition.id, request.cursor, viewRowCursor)
    const fetchLimit = request.limit + 1
    const values = definition.bind({ request, cursor, fetchLimit })
    const result = await runtime.database.query(definition.sql, values)
    if (result.rows.length > fetchLimit) {
      throw new Error(
        `View feed query for ${JSON.stringify(definition.id)} returned ${String(result.rows.length)} rows after requesting at most ${String(fetchLimit)}; apply the registered limit inside the SQL statement.`,
      )
    }

    const hasNext = result.rows.length > request.limit
    const selected = hasNext ? result.rows.slice(0, request.limit) : result.rows
    const rows = selected.map(definition.mapRow)
    const last = rows.at(-1)
    return {
      rows,
      ...(hasNext && last !== undefined
        ? { cursor: encodeCursor(definition.id, last, viewRowCursor) }
        : {}),
    }
  },
})
