import { readFileSync } from 'node:fs'

import type { QueryResultRow } from 'pg'

import { followingParams } from '../../src/lexicons/org/hypercerts/view/followingActivity.defs.js'
import {
  assertViewParamsMatchLexicon,
  parseViewActorDid,
  parseViewKinds,
  type ViewParamsContext,
} from '../../src/views/params.js'
import {
  accountRef,
  recordRef,
  validCid,
  validDatetime,
  validDid,
} from '../../src/views/refs.js'
import {
  defineSqlViewFeed,
  type ViewFeedFactoryOptions,
  type ViewSqlRuntime,
} from '../../src/views/sql-feed.js'
import type {
  NormalizedViewParams,
  ViewFeedConfig,
  ViewFeedRow,
  ViewGroupingConfig,
  ViewKind,
  ViewParamInfo,
  ViewPartyRef,
  ViewRecordViewsConfig,
} from '../../src/views/types.js'
import { PostgresViewEngagementReader } from './engagement-reader.js'
import { FOLLOWING_ACTIVITY_ENGAGEMENT_VIEW } from './engagement-view.js'

export const FOLLOWING_ACTIVITY_FEED_ID = 'following-activity' as const
export const FOLLOWING_ACTIVITY_PARAMS_TYPE =
  'org.hypercerts.view.followingActivity#followingParams' as const

export const FOLLOWING_ACTIVITY_KINDS = [
  'update',
  'repost',
  'project-follow',
  'account-follow',
] as const satisfies readonly ViewKind[]

export type FollowingActivityKind = (typeof FOLLOWING_ACTIVITY_KINDS)[number]

/** Feed-owned normalized params for following-activity. */
export interface FollowingActivityViewParams extends NormalizedViewParams {
  readonly actorDid?: string
}

const FOLLOWING_ACTIVITY_KIND_SET = new Set<string>(FOLLOWING_ACTIVITY_KINDS)

const isFollowingActivityKind = (
  value: string,
): value is FollowingActivityKind => FOLLOWING_ACTIVITY_KIND_SET.has(value)

const FOLLOWING_ACTIVITY_QUERY = readFileSync(
  new URL('./query.sql', import.meta.url),
  'utf8',
)

export interface FollowingActivityViewQueryRow extends QueryResultRow {
  readonly uri: string | null
  readonly cid: string | null
  readonly actor_did: string | null
  readonly kind: string | null
  readonly sort_value: string | null
  readonly created_at: string | null
  readonly reposted_post_uri: string | null
  readonly repost_subject_cid: string | null
  readonly followed_project_uri: string | null
  readonly followed_did: string | null
  readonly context_uri: string | null
}

const metadataInvariantError = (): Error =>
  new Error(
    'View following-activity query metadata invariant failed: a selected row omitted URI, actor DID, kind, or sort value; verify the SQL projection before serving view feed requests.',
  )

/** Maps one selected SQL row into itemView fields, omitting malformed optional data per field. */
export const mapFollowingActivityViewRow = (
  row: FollowingActivityViewQueryRow,
): ViewFeedRow => {
  const actorDid = validDid(row.actor_did)
  if (
    typeof row.uri !== 'string' ||
    actorDid === undefined ||
    typeof row.sort_value !== 'string' ||
    typeof row.kind !== 'string' ||
    !isFollowingActivityKind(row.kind)
  ) {
    throw metadataInvariantError()
  }

  const kind = row.kind
  const cid = validCid(row.cid)
  const createdAt = validDatetime(row.created_at)
  let subject: ViewPartyRef | undefined
  let context: ViewPartyRef | undefined

  if (kind === 'repost') {
    subject = recordRef(row.reposted_post_uri, row.repost_subject_cid)
  } else if (kind === 'project-follow') {
    subject = recordRef(row.followed_project_uri)
  } else if (kind === 'account-follow') {
    subject = accountRef(row.followed_did)
  } else {
    context = recordRef(row.context_uri)
  }

  return {
    uri: row.uri,
    ...(cid === undefined ? {} : { cid }),
    actorDid,
    kind,
    sortAt: row.sort_value,
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(subject === undefined ? {} : { subject }),
    ...(context === undefined ? {} : { context }),
  }
}

const ACCEPTED_PARAMS: readonly ViewParamInfo[] = [
  {
    name: 'kinds',
    description:
      'Item kinds to include. Omitted or empty means every kind the feed supports; values are deduplicated before the maximum of 16 kinds.',
  },
  {
    name: 'actorDid',
    description:
      'Narrow to activity by one account DID within the viewer Following scope. Must be a syntactically valid DID.',
  },
]

const FOLLOWING_ACTIVITY_PARAMS_CONTEXT: ViewParamsContext = {
  id: FOLLOWING_ACTIVITY_FEED_ID,
  paramsType: FOLLOWING_ACTIVITY_PARAMS_TYPE,
  acceptedParams: ACCEPTED_PARAMS,
  supportedKinds: FOLLOWING_ACTIVITY_KINDS,
}

const parseFollowingActivityParams = (
  rawParams: Readonly<Record<string, unknown>>,
): FollowingActivityViewParams => {
  const context = FOLLOWING_ACTIVITY_PARAMS_CONTEXT
  const kinds = parseViewKinds(context, rawParams.kinds)
  const actorDid =
    rawParams.actorDid === undefined
      ? undefined
      : parseViewActorDid(context, rawParams.actorDid)
  assertViewParamsMatchLexicon(context, followingParams, rawParams)
  return {
    kinds,
    ...(actorDid === undefined ? {} : { actorDid }),
  }
}

export const FOLLOWING_ACTIVITY_GROUPING: ViewGroupingConfig = {
  window: 'hour',
  rules: [
    { kind: 'project-follow', anchor: 'subject' },
    { kind: 'account-follow', anchor: 'subject' },
  ],
}

const RECORD_VIEWS: ViewRecordViewsConfig = {
  shared: ['recordViewBasic', 'updateRecordView'],
  custom: [FOLLOWING_ACTIVITY_ENGAGEMENT_VIEW.$type],
}

/**
 * Builds the following-activity view feed over one read-only SQL runtime.
 *
 * Fixed bind order: $1 viewer DID, $2 actor DID filter, $3 public kinds,
 * $4 cursor timestamp, $5 cursor URI, $6 limit + 1.
 */
export const createFollowingActivityFeed = (
  runtime: ViewSqlRuntime<FollowingActivityViewQueryRow>,
  grouping: ViewGroupingConfig = FOLLOWING_ACTIVITY_GROUPING,
): ViewFeedConfig<FollowingActivityViewParams> => {
  const engagement = new PostgresViewEngagementReader(runtime.database)
  return defineSqlViewFeed<
    FollowingActivityViewQueryRow,
    FollowingActivityViewParams
  >(runtime, {
    id: FOLLOWING_ACTIVITY_FEED_ID,
    description:
      'Viewer-scoped Following activity feed over current Certified follows, project follows, and reposts.',
    requiresViewer: true,
    paramsType: FOLLOWING_ACTIVITY_PARAMS_TYPE,
    acceptedParams: ACCEPTED_PARAMS,
    supportedKinds: FOLLOWING_ACTIVITY_KINDS,
    defaultLimit: 20,
    maxLimit: 50,
    grouping,
    recordViews: RECORD_VIEWS,
    customRecordViews: [FOLLOWING_ACTIVITY_ENGAGEMENT_VIEW],
    hydrateRecords: (uris) => engagement.getByUris(uris),
    parseParams: parseFollowingActivityParams,
    sql: FOLLOWING_ACTIVITY_QUERY,
    bind: ({ request, cursor, fetchLimit }) => [
      request.viewerDid ?? null,
      request.params.actorDid ?? null,
      request.params.kinds,
      cursor?.value ?? null,
      cursor?.uri ?? null,
      fetchLimit,
    ],
    mapRow: mapFollowingActivityViewRow,
  })
}

/** Uniform factory entry point used by the generated production view feed registry. */
export const createViewFeed = (
  runtime: ViewSqlRuntime<FollowingActivityViewQueryRow>,
  _options: ViewFeedFactoryOptions,
): ViewFeedConfig<FollowingActivityViewParams> =>
  createFollowingActivityFeed(runtime)
