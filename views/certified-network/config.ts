import { readFileSync } from 'node:fs'

import type { QueryResultRow } from 'pg'

import {
  FEED_COLLECTIONS,
  type OrganizationQualityPolicy,
} from '../../src/feed/types.js'
import { networkParams } from '../../src/lexicons/org/hypercerts/view/certifiedNetwork.defs.js'
import {
  assertViewParamsMatchLexicon,
  parseViewKinds,
  parseViewOrganizationQuality,
  parseViewTrustedEvaluators,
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

export const CERTIFIED_NETWORK_FEED_ID = 'certified-network' as const
export const CERTIFIED_NETWORK_PARAMS_TYPE =
  'org.hypercerts.view.certifiedNetwork#networkParams' as const

export const CERTIFIED_NETWORK_KINDS = [
  'cert',
  'collection',
  'project-with-cert',
  'evaluation',
  'measurement',
  'endorsement',
  'update',
] as const satisfies readonly ViewKind[]

export type CertifiedNetworkKind = (typeof CERTIFIED_NETWORK_KINDS)[number]

/** Feed-owned normalized params for certified-network. */
export interface CertifiedNetworkViewParams extends NormalizedViewParams {
  readonly trustedEvaluators: readonly string[]
  readonly organizationQuality?: OrganizationQualityPolicy
}

const CERTIFIED_NETWORK_KIND_SET = new Set<string>(CERTIFIED_NETWORK_KINDS)

const isCertifiedNetworkKind = (value: string): value is CertifiedNetworkKind =>
  CERTIFIED_NETWORK_KIND_SET.has(value)

const CERTIFIED_NETWORK_QUERY = readFileSync(
  new URL('./query.sql', import.meta.url),
  'utf8',
)

export interface CertifiedNetworkViewQueryRow extends QueryResultRow {
  readonly uri: string | null
  readonly cid: string | null
  readonly actor_did: string | null
  readonly kind: string | null
  readonly sort_value: string | null
  readonly created_at: string | null
  readonly subject_did: string | null
  readonly subject_uri: string | null
  readonly subject_cid: string | null
  readonly context_uri: string | null
  readonly context_cid: string | null
}

const metadataInvariantError = (): Error =>
  new Error(
    'View certified-network query metadata invariant failed: a selected row omitted URI, actor DID, kind, or sort value; verify the SQL projection before serving view feed requests.',
  )

/** Maps one selected SQL row into itemView fields, omitting malformed optional data per field. */
export const mapCertifiedNetworkViewRow = (
  row: CertifiedNetworkViewQueryRow,
): ViewFeedRow => {
  const actorDid = validDid(row.actor_did)
  if (
    typeof row.uri !== 'string' ||
    actorDid === undefined ||
    typeof row.sort_value !== 'string' ||
    typeof row.kind !== 'string' ||
    !isCertifiedNetworkKind(row.kind)
  ) {
    throw metadataInvariantError()
  }

  const kind = row.kind
  const cid = validCid(row.cid)
  const createdAt = validDatetime(row.created_at)
  let subject: ViewPartyRef | undefined
  let context: ViewPartyRef | undefined

  if (kind === 'endorsement') {
    subject = accountRef(row.subject_did)
  } else if (kind === 'evaluation' || kind === 'project-with-cert') {
    subject = recordRef(row.subject_uri, row.subject_cid)
  } else if (kind === 'update' || kind === 'measurement') {
    context = recordRef(row.context_uri, row.context_cid)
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
    name: 'trustedEvaluators',
    description:
      'Evaluator DIDs whose active endorsement subjects extend the author scope. DIDs are deduplicated before the maximum of 64 evaluators.',
  },
  {
    name: 'organizationQuality',
    description:
      'Organization quality policy with allowed labels and includeUnrated applied before pagination. Applies only to known organizations.',
  },
]

const CERTIFIED_NETWORK_PARAMS_CONTEXT: ViewParamsContext = {
  id: CERTIFIED_NETWORK_FEED_ID,
  paramsType: CERTIFIED_NETWORK_PARAMS_TYPE,
  acceptedParams: ACCEPTED_PARAMS,
  supportedKinds: CERTIFIED_NETWORK_KINDS,
}

const parseCertifiedNetworkParams = (
  rawParams: Readonly<Record<string, unknown>>,
): CertifiedNetworkViewParams => {
  const context = CERTIFIED_NETWORK_PARAMS_CONTEXT
  const kinds = parseViewKinds(context, rawParams.kinds)
  const trustedEvaluators = parseViewTrustedEvaluators(
    context,
    rawParams.trustedEvaluators,
  )
  const organizationQuality = parseViewOrganizationQuality(
    context,
    rawParams.organizationQuality,
  )
  assertViewParamsMatchLexicon(context, networkParams, rawParams)
  return {
    kinds,
    trustedEvaluators,
    ...(organizationQuality === undefined ? {} : { organizationQuality }),
  }
}

export const CERTIFIED_NETWORK_GROUPING: ViewGroupingConfig = {
  window: 'hour',
  rules: [{ kind: 'endorsement', anchor: 'actor' }],
}

const RECORD_VIEWS: ViewRecordViewsConfig = {
  shared: [
    'recordViewBasic',
    'activityRecordView',
    'collectionRecordView',
    'updateRecordView',
  ],
  custom: [],
}

/**
 * Builds the certified-network view feed over one read-only SQL runtime.
 *
 * Fixed bind order:
 * $1 viewer DID, $2 trusted evaluator DIDs, $3 quality policy present,
 * $4 allowed quality labels, $5 includeUnrated, $6 trusted quality labelers,
 * $7 public kinds, $8 cursor timestamp, $9 cursor URI, $10 limit + 1,
 * $11 candidate collections.
 */
export const createCertifiedNetworkFeed = (
  runtime: ViewSqlRuntime<CertifiedNetworkViewQueryRow>,
  trustedQualityLabelerDids: readonly string[],
  grouping: ViewGroupingConfig = CERTIFIED_NETWORK_GROUPING,
): ViewFeedConfig<CertifiedNetworkViewParams> =>
  defineSqlViewFeed<CertifiedNetworkViewQueryRow, CertifiedNetworkViewParams>(
    runtime,
    {
      id: CERTIFIED_NETWORK_FEED_ID,
      description:
        'Viewer-scoped Hypercerts network activity feed built from current Certified follows, selected projects, and trusted evaluation scope.',
      requiresViewer: true,
      paramsType: CERTIFIED_NETWORK_PARAMS_TYPE,
      acceptedParams: ACCEPTED_PARAMS,
      supportedKinds: CERTIFIED_NETWORK_KINDS,
      defaultLimit: 20,
      maxLimit: 50,
      grouping,
      recordViews: RECORD_VIEWS,
      parseParams: parseCertifiedNetworkParams,
      sql: CERTIFIED_NETWORK_QUERY,
      bind: ({ request, cursor, fetchLimit }) => {
        const policy = request.params.organizationQuality
        return [
          request.viewerDid ?? null,
          request.params.trustedEvaluators,
          policy !== undefined,
          policy?.allowed ?? [],
          policy?.includeUnrated ?? false,
          trustedQualityLabelerDids,
          request.params.kinds,
          cursor?.value ?? null,
          cursor?.uri ?? null,
          fetchLimit,
          FEED_COLLECTIONS,
        ]
      },
      mapRow: mapCertifiedNetworkViewRow,
    },
  )

/** Uniform factory entry point used by the generated production view feed registry. */
export const createViewFeed = (
  runtime: ViewSqlRuntime<CertifiedNetworkViewQueryRow>,
  options: ViewFeedFactoryOptions,
): ViewFeedConfig<CertifiedNetworkViewParams> =>
  createCertifiedNetworkFeed(runtime, options.trustedQualityLabelerDids)
