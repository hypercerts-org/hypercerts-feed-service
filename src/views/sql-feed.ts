import { performance } from 'node:perf_hooks'

import type { QueryResultRow } from 'pg'

import {
  decodeCursor,
  encodeCursor,
  timestampUriCursor,
  type CursorCodec,
  type FeedCursor,
} from '../feed/cursor.js'
import { groupViewFeedRows, resolveViewGroupingLimits } from './grouping.js'
import type {
  NormalizedViewParams,
  ViewCursorPosition,
  ViewFeedConfig,
  ViewFeedMetadata,
  ViewFeedPage,
  ViewFeedPageRequest,
  ViewFeedParamsParser,
  ViewFeedRow,
  ViewKind,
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

/** Metrics operations recorded by one view feed page load. */
export interface ViewSqlMetrics {
  observeDatabase(operation: 'view', durationSeconds: number): void
  observeResult(kinds: readonly ViewKind[]): void
}

/** Runtime dependencies for one registered view feed. */
export interface ViewSqlRuntime<Row extends QueryResultRow> {
  readonly database: ViewSqlQueryExecutor<Row>
  readonly metrics?: ViewSqlMetrics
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

const viewPositionCursor: CursorCodec<FeedCursor, ViewCursorPosition> = {
  decode: (value) => timestampUriCursor.decode(value),
  encode: (position) =>
    timestampUriCursor.encode({
      uri: position.uri,
      sortValue: position.sortAt,
    }),
}

/** Builds one view feed over one query executor with feed-scoped cursor pagination. */
export const defineSqlViewFeed = <
  Row extends QueryResultRow,
  Params extends NormalizedViewParams = NormalizedViewParams,
>(
  runtime: ViewSqlRuntime<Row>,
  definition: ViewSqlFeedDefinition<Row, Params>,
): ViewFeedConfig<Params> => {
  const grouping = definition.grouping
  const groupingLimits =
    grouping === undefined ? undefined : resolveViewGroupingLimits(grouping)
  const groupingEnabled = grouping !== undefined && grouping.rules.length > 0

  return {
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
      const cursor = decodeCursor(
        definition.id,
        request.cursor,
        viewPositionCursor,
      )
      const fetchLimit =
        groupingEnabled && groupingLimits !== undefined
          ? groupingLimits.maxScanRows
          : request.limit + 1
      const values = definition.bind({ request, cursor, fetchLimit })
      const startedAt = performance.now()
      let result: { readonly rows: readonly Row[] }
      try {
        result = await runtime.database.query(definition.sql, values)
      } finally {
        runtime.metrics?.observeDatabase(
          'view',
          (performance.now() - startedAt) / 1_000,
        )
      }
      if (result.rows.length > fetchLimit) {
        throw new Error(
          `View feed query for ${JSON.stringify(definition.id)} returned ${String(result.rows.length)} rows after requesting at most ${String(fetchLimit)}; apply the registered limit inside the SQL statement.`,
        )
      }

      const mapped = result.rows.map(definition.mapRow)
      if (grouping === undefined || grouping.rules.length === 0) {
        const hasNext = mapped.length > request.limit
        const selected = hasNext ? mapped.slice(0, request.limit) : mapped
        const rows = selected.map((row) => ({ type: 'item' as const, row }))
        runtime.metrics?.observeResult(selected.map((row) => row.kind))
        const last = selected.at(-1)
        return {
          rows,
          ...(hasNext && last !== undefined
            ? {
                cursor: encodeCursor(
                  definition.id,
                  { sortAt: last.sortAt, uri: last.uri },
                  viewPositionCursor,
                ),
              }
            : {}),
        }
      }

      const grouped = groupViewFeedRows({
        rows: mapped,
        endOfStream: result.rows.length < fetchLimit,
        limit: request.limit,
        grouping,
      })
      runtime.metrics?.observeResult(
        grouped.entries.map((entry) =>
          entry.type === 'item' ? entry.row.kind : entry.kind,
        ),
      )
      return {
        rows: grouped.entries,
        ...(grouped.nextPosition === undefined
          ? {}
          : {
              cursor: encodeCursor(
                definition.id,
                grouped.nextPosition,
                viewPositionCursor,
              ),
            }),
      }
    },
  }
}
