import { readFileSync } from 'node:fs'

import type { QueryResultRow } from 'pg'

import { followingParams } from '../../src/lexicons/org/hypercerts/view/maearth.defs.js'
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
} from '../../src/views/refs.js'
import {
  defineSqlViewFeed,
  type ViewSqlRuntime,
} from '../../src/views/sql-feed.js'
import { ENGAGEMENT_VIEW_TYPE } from '../../src/views/view-types.js'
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

export const MAEARTH_FOLLOWING_FEED_ID = 'maearth.following' as const
export const MAEARTH_FOLLOWING_PARAMS_TYPE =
  'org.hypercerts.view.maearth#followingParams' as const

export const MAEARTH_FOLLOWING_KINDS = [
  'update',
  'repost',
  'project-follow',
  'account-follow',
] as const satisfies readonly ViewKind[]

export type MaearthFollowingKind = (typeof MAEARTH_FOLLOWING_KINDS)[number]

const MAEARTH_FOLLOWING_KIND_SET = new Set<string>(MAEARTH_FOLLOWING_KINDS)

const isMaearthFollowingKind = (value: string): value is MaearthFollowingKind =>
  MAEARTH_FOLLOWING_KIND_SET.has(value)

const MAEARTH_FOLLOWING_QUERY = readFileSync(
  new URL('./query.sql', import.meta.url),
  'utf8',
)

export interface MaearthFollowingViewQueryRow extends QueryResultRow {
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
    'View maearth.following query metadata invariant failed: a selected row omitted URI, actor DID, kind, or sort value; verify the SQL projection before serving view feed requests.',
  )

/** Maps one selected SQL row into itemView fields, omitting malformed optional data per field. */
export const mapMaearthFollowingViewRow = (
  row: MaearthFollowingViewQueryRow,
): ViewFeedRow => {
  if (
    typeof row.uri !== 'string' ||
    typeof row.actor_did !== 'string' ||
    typeof row.sort_value !== 'string' ||
    typeof row.kind !== 'string' ||
    !isMaearthFollowingKind(row.kind)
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
    actorDid: row.actor_did,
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

const MAEARTH_FOLLOWING_PARAMS_CONTEXT: ViewParamsContext = {
  id: MAEARTH_FOLLOWING_FEED_ID,
  paramsType: MAEARTH_FOLLOWING_PARAMS_TYPE,
  acceptedParams: ACCEPTED_PARAMS,
  supportedKinds: MAEARTH_FOLLOWING_KINDS,
}

const parseMaearthFollowingParams = (
  rawParams: Readonly<Record<string, unknown>>,
): NormalizedViewParams => {
  const context = MAEARTH_FOLLOWING_PARAMS_CONTEXT
  const kinds = parseViewKinds(context, rawParams.kinds)
  const actorDid =
    rawParams.actorDid === undefined
      ? undefined
      : parseViewActorDid(context, rawParams.actorDid)
  assertViewParamsMatchLexicon(context, followingParams, rawParams)
  return {
    kinds,
    trustedEvaluators: [],
    ...(actorDid === undefined ? {} : { actorDid }),
  }
}

export const MAEARTH_FOLLOWING_GROUPING: ViewGroupingConfig = {
  window: 'hour',
  rules: [
    { kind: 'project-follow', anchor: 'subject' },
    { kind: 'account-follow', anchor: 'subject' },
  ],
}

const RECORD_VIEWS: ViewRecordViewsConfig = {
  shared: ['recordViewBasic', 'updateView'],
  custom: [ENGAGEMENT_VIEW_TYPE],
}

/**
 * Builds the maearth.following view feed over one read-only SQL runtime.
 *
 * Fixed bind order: $1 viewer DID, $2 actor DID filter, $3 public kinds,
 * $4 cursor timestamp, $5 cursor URI, $6 limit + 1.
 */
export const createMaearthFollowingFeed = (
  runtime: ViewSqlRuntime<MaearthFollowingViewQueryRow>,
  grouping: ViewGroupingConfig = MAEARTH_FOLLOWING_GROUPING,
): ViewFeedConfig =>
  defineSqlViewFeed(runtime, {
    id: MAEARTH_FOLLOWING_FEED_ID,
    description:
      'Viewer-scoped MaEarth Following feed over current Certified follows, project follows, and reposts.',
    requiresViewer: true,
    paramsType: MAEARTH_FOLLOWING_PARAMS_TYPE,
    acceptedParams: ACCEPTED_PARAMS,
    supportedKinds: MAEARTH_FOLLOWING_KINDS,
    defaultLimit: 20,
    maxLimit: 50,
    grouping,
    recordViews: RECORD_VIEWS,
    parseParams: parseMaearthFollowingParams,
    sql: MAEARTH_FOLLOWING_QUERY,
    bind: ({ request, cursor, fetchLimit }) => [
      request.viewerDid ?? null,
      request.params.actorDid ?? null,
      request.params.kinds,
      cursor?.value ?? null,
      cursor?.uri ?? null,
      fetchLimit,
    ],
    mapRow: mapMaearthFollowingViewRow,
  })
