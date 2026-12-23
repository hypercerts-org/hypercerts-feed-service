import { buildActorViewBasic } from './actor-views.js'
import type { ViewActorContext, ViewActorReader } from './actor-reader.js'
import { buildItemView } from './item-view.js'
import type { ViewRecordContext, ViewRecordReader } from './record-reader.js'
import { buildRecordView } from './record-views.js'
import { validCid } from './refs.js'
import type {
  ResolvedViewFeedRequest,
  ViewCustomRecordViewDefinition,
  ViewFeedEntry,
  ViewFeedGroupEntry,
  ViewPartyRef,
} from './types.js'
import type {
  ViewFeedOutputRow,
  ViewGetFeedOutput,
  ViewGroupMember,
  ViewGroupView,
  ViewSkeletonOutput,
} from './view-types.js'

export interface ViewFeedSkeletonReader {
  getFeedSkeleton(input: ResolvedViewFeedRequest): Promise<ViewSkeletonOutput>
}

export interface ViewFeedReader {
  getFeed(input: ResolvedViewFeedRequest): Promise<ViewGetFeedOutput>
}

const groupMembers = (refs: readonly ViewPartyRef[]): ViewGroupMember[] =>
  refs.map((ref) => ({ ref }))

const buildGroupView = (entry: ViewFeedGroupEntry): ViewGroupView => ({
  $type: 'org.hypercerts.view.defs#groupView',
  kind: entry.kind,
  count: entry.count,
  anchor: entry.anchor,
  actors: groupMembers(entry.actors),
  ...(entry.subjects === undefined || entry.subjects.length === 0
    ? {}
    : { subjects: groupMembers(entry.subjects) }),
  from: entry.from,
  sortAt: entry.sortAt,
})

const buildFeedEntry = (entry: ViewFeedEntry): ViewFeedOutputRow =>
  entry.type === 'item' ? buildItemView(entry.row) : buildGroupView(entry)

const addPartyRef = (
  ref: ViewPartyRef | undefined,
  actorDids: Set<string>,
): void => {
  if (ref?.$type === 'org.hypercerts.view.defs#accountRef') {
    actorDids.add(ref.did)
  }
}

const collectActorDids = (feed: readonly ViewFeedOutputRow[]): string[] => {
  const dids = new Set<string>()
  for (const row of feed) {
    if (row.$type === 'org.hypercerts.view.defs#itemView') {
      addPartyRef(row.actor, dids)
      addPartyRef(row.subject, dids)
      addPartyRef(row.context, dids)
    } else {
      for (const member of row.actors) addPartyRef(member.ref, dids)
      for (const member of row.subjects ?? []) addPartyRef(member.ref, dids)
    }
  }
  return [...dids]
}

const collectRecordUris = (
  feed: readonly ViewFeedOutputRow[],
): {
  readonly uris: readonly string[]
  readonly fallbacks: ReadonlyMap<string, string | undefined>
} => {
  const fallbacks = new Map<string, string | undefined>()
  const add = (uri: string, cid: string | undefined): void => {
    const valid = validCid(cid)
    const existing = fallbacks.get(uri)
    if (
      !fallbacks.has(uri) ||
      (existing === undefined && valid !== undefined)
    ) {
      fallbacks.set(uri, valid)
    }
  }
  const addRef = (ref: ViewPartyRef | undefined): void => {
    if (ref?.$type === 'org.hypercerts.view.defs#recordRef') {
      add(ref.uri, ref.cid)
    }
  }
  for (const row of feed) {
    if (row.$type === 'org.hypercerts.view.defs#itemView') {
      add(row.uri, row.cid)
      addRef(row.subject)
      addRef(row.context)
    } else {
      for (const member of row.actors) addRef(member.ref)
      for (const member of row.subjects ?? []) addRef(member.ref)
    }
  }
  return { uris: [...fallbacks.keys()], fallbacks }
}

/** Projects a selected page into ordered item and group rows without hydration queries. */
export class ViewFeedSkeletonService implements ViewFeedSkeletonReader {
  async getFeedSkeleton(
    resolved: ResolvedViewFeedRequest,
  ): Promise<ViewSkeletonOutput> {
    const page = await resolved.feed.loadPage(resolved.request)
    return {
      feed: page.rows.map(buildFeedEntry),
      ...(page.cursor === undefined ? {} : { cursor: page.cursor }),
    }
  }
}

/**
 * Coordinates one selection page and at most two bounded hydration batches.
 * Empty pages skip both readers; requested identities are deduplicated before querying.
 * Group rows contribute only refs present in their emitted capped arrays.
 */
export class ViewHydratedFeedService implements ViewFeedReader {
  constructor(
    private readonly actors: ViewActorReader,
    private readonly records: ViewRecordReader,
  ) {}

  async getFeed(resolved: ResolvedViewFeedRequest): Promise<ViewGetFeedOutput> {
    const page = await resolved.feed.loadPage(resolved.request)
    const feed = page.rows.map(buildFeedEntry)
    const cursor = page.cursor === undefined ? {} : { cursor: page.cursor }
    if (feed.length === 0) {
      return { feed, actors: [], records: [], ...cursor }
    }

    const actorDids = collectActorDids(feed)
    const recordRequests = collectRecordUris(feed)
    const actorContexts =
      actorDids.length === 0
        ? new Map<string, ViewActorContext>()
        : await this.actors.getByDids(actorDids)
    const recordBatch =
      recordRequests.uris.length === 0
        ? { records: new Map<string, ViewRecordContext>() }
        : await this.readRecords(resolved, recordRequests.uris)

    const actors = actorDids.map((did) =>
      buildActorViewBasic(did, actorContexts.get(did)),
    )
    const records = recordRequests.uris.map((uri) =>
      buildRecordView(
        uri,
        recordBatch.records.get(uri),
        recordRequests.fallbacks.get(uri),
        resolved.feed.recordViews,
        recordBatch.customRecordViews,
        recordBatch.custom?.get(uri),
      ),
    )

    return { feed, actors, records, ...cursor }
  }

  // A feed-owned hydrator replaces the generic record batch, not adds to it.
  // Its failure degrades to generic records without custom views so one broken query cannot fail the page.
  private async readRecords(
    resolved: ResolvedViewFeedRequest,
    uris: readonly string[],
  ): Promise<{
    readonly records: ReadonlyMap<string, ViewRecordContext>
    readonly custom?: ReadonlyMap<string, unknown>
    readonly customRecordViews?:
      readonly ViewCustomRecordViewDefinition[] | undefined
  }> {
    if (resolved.feed.hydrateRecords !== undefined) {
      try {
        const hydration = await resolved.feed.hydrateRecords(uris)
        return {
          ...hydration,
          ...(resolved.feed.customRecordViews === undefined
            ? {}
            : { customRecordViews: resolved.feed.customRecordViews }),
        }
      } catch {
        return { records: await this.records.getByUris(uris) }
      }
    }
    return {
      records: await this.records.getByUris(uris),
      ...(resolved.feed.customRecordViews === undefined
        ? {}
        : { customRecordViews: resolved.feed.customRecordViews }),
    }
  }
}
