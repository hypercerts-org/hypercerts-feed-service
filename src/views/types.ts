import type { Schema } from '@atproto/lex'

import type { ViewRecordContext } from './record-reader.js'

/** Public item kinds emitted by the org.hypercerts.view feed procedures. */
export const VIEW_KINDS = [
  'cert',
  'collection',
  'project-with-cert',
  'evaluation',
  'measurement',
  'endorsement',
  'update',
  'repost',
  'project-follow',
  'account-follow',
] as const

/** One public item kind understood by the view feed contract. */
export type ViewKind = (typeof VIEW_KINDS)[number]

/** Account reference accepted in item and group ref unions. */
export interface ViewAccountRef {
  readonly $type: 'org.hypercerts.view.defs#accountRef'
  readonly did: string
}

/** Record reference accepted in item and group ref unions. */
export interface ViewRecordRef {
  readonly $type: 'org.hypercerts.view.defs#recordRef'
  readonly uri: string
  readonly cid?: string
}

/** Account or record reference; external parties are not part of the view contract. */
export type ViewPartyRef = ViewAccountRef | ViewRecordRef

/** Side of a group that carries the shared anchor reference. */
export type ViewGroupAnchor = 'actor' | 'subject'

/** One kind's grouping participation, declared for the grouping engine. */
export interface ViewGroupingRule {
  readonly kind: ViewKind
  readonly anchor: ViewGroupAnchor
}

/** Supported UTC time bucket windows for grouped rows. */
export type ViewGroupingWindow = 'hour'

/** Per-feed grouping declaration; bucket windows stay service configuration. */
export interface ViewGroupingConfig {
  readonly window: ViewGroupingWindow
  readonly rules: readonly ViewGroupingRule[]
  /** Maximum items in one group before a new group starts; defaults to 200. */
  readonly maxGroupSize?: number
  /** Maximum distinct refs retained per group arrays; defaults to 10. */
  readonly maxRefs?: number
  /** Maximum raw rows scanned for one page; defaults to 2000. */
  readonly maxScanRows?: number
}

/** Shared record view variants a feed may hydrate. */
export type SharedRecordViewType =
  | 'recordViewBasic'
  | 'activityRecordView'
  | 'collectionRecordView'
  | 'updateRecordView'

/** Record view variants supported by one feed, including feed-owned custom views. */
export interface ViewRecordViewsConfig {
  readonly shared: readonly SharedRecordViewType[]
  readonly custom: readonly string[]
}

/** Input passed to a feed-owned custom record view builder. */
export interface ViewCustomRecordViewInput {
  readonly uri: string
  readonly context: ViewRecordContext | undefined
  readonly fallbackCid: string | undefined
  readonly hydrated?: unknown
}

/** Result of one feed-owned record and custom-data hydration batch. */
export interface ViewRecordHydration {
  readonly records: ReadonlyMap<string, ViewRecordContext>
  readonly custom?: ReadonlyMap<string, unknown>
}

/** Feed-owned custom record view variant with its builder and generated lexicon validator. */
export interface ViewCustomRecordViewDefinition {
  readonly $type: string
  readonly build: (input: ViewCustomRecordViewInput) => unknown
  readonly validate: Schema
}

/** Public parameter description used directly by describeViews. */
export interface ViewParamInfo {
  readonly name: string
  readonly description: string
}

/** Shared feed parameters after request validation; each feed extends this with its own fields. */
export interface NormalizedViewParams {
  readonly kinds: readonly ViewKind[]
}

/** Feed-owned parser and normalizer for one feed's accepted params object. */
export type ViewFeedParamsParser<
  Params extends NormalizedViewParams = NormalizedViewParams,
> = (rawParams: Readonly<Record<string, unknown>>) => Params

/** Validated request passed to a feed's page loader. */
export interface ViewFeedPageRequest<
  Params extends NormalizedViewParams = NormalizedViewParams,
> {
  readonly viewerDid?: string
  readonly params: Params
  readonly limit: number
  readonly cursor?: string
}

/** Validated request paired with the selected feed registration. */
export interface ResolvedViewFeedRequest<
  Params extends NormalizedViewParams = NormalizedViewParams,
> {
  readonly feed: ViewFeedConfig<Params>
  readonly request: ViewFeedPageRequest<Params>
}

/** One selected record projected into the fields needed for itemView. */
export interface ViewFeedRow {
  readonly uri: string
  readonly cid?: string
  readonly actorDid: string
  readonly kind: ViewKind
  readonly sortAt: string
  readonly createdAt?: string
  readonly subject?: ViewPartyRef
  readonly context?: ViewPartyRef
}

/** One underlying selected row position used by the feed-scoped cursor. */
export interface ViewCursorPosition {
  readonly sortAt: string
  readonly uri: string
}

/** One ungrouped item entry in a selected page. */
export interface ViewFeedItemEntry {
  readonly type: 'item'
  readonly row: ViewFeedRow
}

/** One complete grouped row in a selected page; refs are already distinct newest first and capped. */
export interface ViewFeedGroupEntry {
  readonly type: 'group'
  readonly kind: ViewKind
  readonly anchor: ViewGroupAnchor
  readonly count: number
  readonly actors: readonly ViewPartyRef[]
  readonly subjects?: readonly ViewPartyRef[]
  readonly sortAt: string
  readonly from: string
}

/** One final feed entry before public view projection. */
export type ViewFeedEntry = ViewFeedItemEntry | ViewFeedGroupEntry

/** Pure grouping result: complete rows plus the position for the next cursor. */
export interface ViewFeedCursorPositionResult {
  readonly entries: readonly ViewFeedEntry[]
  readonly nextPosition?: ViewCursorPosition
}

/** One selected page and its feed-scoped cursor. */
export interface ViewFeedPage {
  readonly rows: readonly ViewFeedEntry[]
  readonly cursor?: string
}

/** Registry metadata shared by every feed config and describeViews. */
export interface ViewFeedMetadata {
  readonly id: string
  readonly description: string
  readonly requiresViewer: boolean
  readonly paramsType: string
  readonly acceptedParams: readonly ViewParamInfo[]
  readonly supportedKinds: readonly ViewKind[]
  readonly defaultLimit: number
  readonly maxLimit: number
  readonly grouping?: ViewGroupingConfig
  readonly recordViews: ViewRecordViewsConfig
  readonly customRecordViews?: readonly ViewCustomRecordViewDefinition[]
  readonly hydrateRecords?: (
    uris: readonly string[],
  ) => Promise<ViewRecordHydration>
}

/** View feed metadata and loader accepted by registry construction before parser validation. */
export interface ViewFeedRegistration<
  Params extends NormalizedViewParams = NormalizedViewParams,
> extends ViewFeedMetadata {
  readonly parseParams?: ViewFeedParamsParser<Params>
  loadPage(request: ViewFeedPageRequest<Params>): Promise<ViewFeedPage>
}

/** One validated registered view feed consumed by registries, validation, and procedures. */
export interface ViewFeedConfig<
  Params extends NormalizedViewParams = NormalizedViewParams,
> extends ViewFeedRegistration<Params> {
  readonly parseParams: ViewFeedParamsParser<Params>
}

/** Public description of one registered feed. */
export interface ViewInfo {
  readonly id: string
  readonly description: string
  readonly requiresViewer: boolean
  readonly kinds: readonly ViewKind[]
  readonly params: readonly ViewParamInfo[]
  readonly paramsType: string
  readonly recordTypes: readonly string[]
}

/** Public describeViews response. */
export interface ViewDescribeOutput {
  readonly views: readonly ViewInfo[]
}
