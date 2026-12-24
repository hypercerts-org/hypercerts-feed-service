import { DEFAULT_VIEW_IMAGE_URLS } from '../src/views/image-urls.js'
import { jsonToLex, type JsonObject } from '@atproto/lex'
import { describe, expect, it } from 'vitest'

import { engagementView } from '../src/lexicons/org/hypercerts/view/defs.js'
import { $output as feedOutput } from '../src/lexicons/org/hypercerts/view/getFeed.js'
import type {
  ViewActorContext,
  ViewActorReader,
} from '../src/views/actor-reader.js'
import type {
  ViewRecordContext,
  ViewRecordReader,
} from '../src/views/record-reader.js'
import { buildRecordView } from '../src/views/record-views.js'
import {
  ViewFeedSkeletonService,
  ViewHydratedFeedService,
} from '../src/views/service.js'
import type {
  NormalizedViewParams,
  ResolvedViewFeedRequest,
  ViewCustomRecordViewDefinition,
  ViewFeedConfig,
  ViewFeedEntry,
  ViewFeedRow,
  ViewRecordHydration,
  ViewRecordViewsConfig,
} from '../src/views/types.js'
import type { ViewGetFeedOutput } from '../src/views/view-types.js'
import {
  PostgresViewEngagementReader,
  type ViewEngagementCounts,
  type ViewEngagementHydration,
  type ViewEngagementQueryExecutor,
  type ViewEngagementQueryRow,
} from '../views/following-activity/engagement-reader.js'
import { FOLLOWING_ACTIVITY_ENGAGEMENT_VIEW } from '../views/following-activity/engagement-view.js'

const viewerDid = 'did:plc:ar7c4by46qjdydhdevvrndac'
const actorDid = 'did:plc:ewvi7nxzyoun6zhxrhs64oiz'
const otherDid = 'did:plc:ragtjsm2j2vknwkz3zp4oxrd'
const activityUri = `at://${actorDid}/org.hypercerts.claim.activity/3kpn`
const collectionUri = `at://${actorDid}/org.hypercerts.collection/3kpn`
const updateUri = `at://${actorDid}/org.hypercerts.context.attachment/3kpn`
const targetUri = `at://${actorDid}/org.hypercerts.claim.activity/target`
const missingUri = `at://${actorDid}/org.hypercerts.claim.activity/missing`
const cid = 'bafyreia3tbsfxe3cc75xrxyyn6qc42oupi73fxiox76prlyi5bpx7hr72u'
const otherCid = 'bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm'
const createdAt = '2026-07-21T10:00:00.000Z'
const sortValue = '2026-07-21T10:00:00.000000Z'
const engagementFeedId = 'following-activity'
const engagementParamsType =
  'org.hypercerts.view.followingActivity#followingParams' as const
const emptyParams: NormalizedViewParams = {
  kinds: [],
}

const followingRecordViews: ViewRecordViewsConfig = {
  shared: ['recordViewBasic', 'updateRecordView'],
  custom: [engagementView.$type],
}

const certifiedRecordViews: ViewRecordViewsConfig = {
  shared: [
    'recordViewBasic',
    'activityRecordView',
    'collectionRecordView',
    'updateRecordView',
  ],
  custom: [],
}

const uriImage = (uri = 'https://example.com/image.png'): JsonObject => ({
  $type: 'org.hypercerts.defs#uri',
  uri,
})

const smallImage = (overrides: JsonObject = {}): JsonObject => ({
  $type: 'org.hypercerts.defs#smallImage',
  image: {
    $type: 'blob',
    ref: {
      $link: 'bafkreiehxpuhtr5f6v4eu4byjo2j7kkrhjvd7psmfu4imnpdzb3bdqb7vy',
    },
    mimeType: 'image/png',
    size: 128,
    ...overrides,
  },
})

const largeImage = (): JsonObject => ({
  $type: 'org.hypercerts.defs#largeImage',
  image: {
    $type: 'blob',
    ref: {
      $link: 'bafkreiehxpuhtr5f6v4eu4byjo2j7kkrhjvd7psmfu4imnpdzb3bdqb7vy',
    },
    mimeType: 'image/png',
    size: 128,
  },
})

const smallBlob = (mimeType = 'image/png'): JsonObject => ({
  $type: 'org.hypercerts.defs#smallBlob',
  blob: {
    $type: 'blob',
    ref: {
      $link: 'bafkreiehxpuhtr5f6v4eu4byjo2j7kkrhjvd7psmfu4imnpdzb3bdqb7vy',
    },
    mimeType,
    size: 128,
  },
})

const recordContext = (
  uri: string,
  collection: string,
  record: unknown,
  contextCid = cid,
): ViewRecordContext => ({ uri, cid: contextCid, collection, record })

const itemRow = (
  uri: string,
  overrides: Partial<ViewFeedRow> = {},
): ViewFeedRow => ({
  uri,
  cid,
  actorDid,
  kind: 'update',
  sortAt: sortValue,
  createdAt,
  ...overrides,
})

class FakeActorReader implements ViewActorReader {
  readonly calls: (readonly string[])[] = []

  constructor(
    private readonly contexts: ReadonlyMap<
      string,
      ViewActorContext
    > = new Map(),
  ) {}

  getByDids(
    dids: readonly string[],
  ): Promise<ReadonlyMap<string, ViewActorContext>> {
    this.calls.push(dids)
    return Promise.resolve(this.contexts)
  }
}

class FakeRecordReader implements ViewRecordReader {
  readonly calls: (readonly string[])[] = []

  constructor(
    private readonly contexts: ReadonlyMap<
      string,
      ViewRecordContext
    > = new Map(),
  ) {}

  getByUris(
    uris: readonly string[],
  ): Promise<ReadonlyMap<string, ViewRecordContext>> {
    this.calls.push(uris)
    return Promise.resolve(this.contexts)
  }
}

const toFeedEntry = (row: ViewFeedRow | ViewFeedEntry): ViewFeedEntry =>
  'type' in row ? row : { type: 'item', row }

const resolvedFor = (
  rows: readonly (ViewFeedRow | ViewFeedEntry)[],
  recordViews: ViewRecordViewsConfig,
  options: {
    readonly customRecordViews?: readonly ViewCustomRecordViewDefinition[]
    readonly hydrateRecords?: (
      uris: readonly string[],
    ) => Promise<ViewRecordHydration>
  } = {},
): ResolvedViewFeedRequest => {
  const feed: ViewFeedConfig = {
    id: engagementFeedId,
    description: 'Test feed',
    requiresViewer: true,
    paramsType: engagementParamsType,
    acceptedParams: [],
    supportedKinds: [],
    defaultLimit: 20,
    maxLimit: 50,
    recordViews,
    ...(options.customRecordViews === undefined
      ? {}
      : { customRecordViews: options.customRecordViews }),
    ...(options.hydrateRecords === undefined
      ? {}
      : { hydrateRecords: options.hydrateRecords }),
    parseParams: () => emptyParams,
    loadPage: () =>
      Promise.resolve({
        rows: rows.map(toFeedEntry),
      }),
  }
  return {
    feed,
    request: { viewerDid, params: emptyParams, limit: 20 },
  }
}

const parsedBlob = (value: unknown): unknown => {
  if (typeof value !== 'object' || value === null) return value
  return jsonToLex(value, { strict: true })
}

const validRow = (
  uri: string,
  overrides: Partial<ViewEngagementQueryRow> = {},
): ViewEngagementQueryRow => ({
  uri,
  cid,
  collection: 'org.hypercerts.context.attachment',
  record: JSON.stringify({
    $type: 'org.hypercerts.context.attachment',
    title: 'Record',
  }),
  like_count: '0',
  repost_count: '0',
  reply_count: '0',
  ...overrides,
})

const expectValidFeedOutput = (output: unknown): void => {
  expect(() => feedOutput.schema.parse(output)).not.toThrow()
}

const engagementCountsFor = (
  uris: readonly string[],
  counts: ViewEngagementCounts,
): ViewEngagementHydration => ({
  records: new Map(),
  custom: new Map(uris.map((uri) => [uri, counts])),
})

const imageUrls = DEFAULT_VIEW_IMAGE_URLS

describe('PostgresViewEngagementReader', () => {
  it('skips PostgreSQL for an empty batch', async () => {
    const database: ViewEngagementQueryExecutor = {
      query: () => {
        throw new Error('empty batch must not query')
      },
    }

    await expect(
      new PostgresViewEngagementReader(database).getByUris([]),
    ).resolves.toEqual({ records: new Map(), custom: new Map() })
  })

  it('queries unique target URIs once with static collection filters and guarded JSON', async () => {
    let seenQuery = ''
    const database: ViewEngagementQueryExecutor = {
      query: (text, values = []) => {
        seenQuery = text
        expect(values).toEqual([[targetUri, updateUri, missingUri]])
        return Promise.resolve({
          rows: [
            validRow(targetUri, {
              record: JSON.stringify({
                $type: 'org.hypercerts.context.attachment',
                title: 'Target',
              }),
              like_count: '2',
              repost_count: '3',
              reply_count: '1',
            }),
            validRow(updateUri, {
              record: '{malformed-json',
              like_count: '0',
              repost_count: '0',
              reply_count: '0',
            }),
            validRow(missingUri, {
              cid: null,
              collection: null,
              record: null,
              like_count: '0',
              repost_count: '0',
              reply_count: '0',
            }),
          ],
        })
      },
    }

    const hydration = await new PostgresViewEngagementReader(
      database,
    ).getByUris([targetUri, updateUri, targetUri, missingUri])

    expect(seenQuery).toContain('ref.target_uri = ANY($1::text[])')
    expect(seenQuery).toContain("'app.certified.feed.like'")
    expect(seenQuery).toContain("'app.certified.feed.repost'")
    expect(seenQuery).toContain("'org.hypercerts.context.attachment'")
    expect(seenQuery).toContain("'comment'")
    expect(seenQuery).toContain("pg_input_is_valid(source.record, 'jsonb')")
    expect(seenQuery).toContain("record_json->'subject'->>'uri'")
    expect(seenQuery).toContain("record_json->>'contentType' = 'comment'")
    expect(seenQuery).toContain('jsonb_array_elements')
    expect(seenQuery).toContain("record_json->'subjects'")
    expect(seenQuery).toContain('COUNT(DISTINCT referenced_sources.source_did)')
    expect(seenQuery).toContain('COUNT(DISTINCT referenced_sources.source_uri)')
    expect(seenQuery).not.toMatch(/union all/i)

    expect([...hydration.records.keys()]).toEqual([targetUri])
    expect(hydration.records.get(targetUri)).toEqual({
      uri: targetUri,
      cid,
      collection: 'org.hypercerts.context.attachment',
      record: {
        $type: 'org.hypercerts.context.attachment',
        title: 'Target',
      },
    })
    expect(hydration.custom).toEqual(
      new Map([
        [targetUri, { likeCount: 2, repostCount: 3, replyCount: 1 }],
        [updateUri, { likeCount: 0, repostCount: 0, replyCount: 0 }],
        [missingUri, { likeCount: 0, repostCount: 0, replyCount: 0 }],
      ]),
    )
  })

  it('omits invalid count values and rejects unrequested or duplicate rows', async () => {
    const invalidCounts: ViewEngagementQueryExecutor = {
      query: () =>
        Promise.resolve({
          rows: [
            validRow(targetUri, {
              like_count: '-1',
              repost_count: '1.5',
              reply_count: 'not-a-count',
            }),
          ],
        }),
    }
    await expect(
      new PostgresViewEngagementReader(invalidCounts).getByUris([targetUri]),
    ).resolves.toEqual({
      records: new Map([
        [
          targetUri,
          recordContext(targetUri, 'org.hypercerts.context.attachment', {
            $type: 'org.hypercerts.context.attachment',
            title: 'Record',
          }),
        ],
      ]),
      custom: new Map([[targetUri, {}]]),
    })

    await expect(
      new PostgresViewEngagementReader({
        query: () => Promise.resolve({ rows: [validRow(otherDid)] }),
      }).getByUris([targetUri]),
    ).rejects.toThrow('unrequested URI')

    await expect(
      new PostgresViewEngagementReader({
        query: () =>
          Promise.resolve({
            rows: [validRow(targetUri), validRow(targetUri)],
          }),
      }).getByUris([targetUri]),
    ).rejects.toThrow('duplicate rows')
  })
})

describe('engagement record views', () => {
  const engagementCustomRecordViews = [FOLLOWING_ACTIVITY_ENGAGEMENT_VIEW]

  it('maps counts into engagementView with optional counts, cid, and output validation', () => {
    const context = recordContext(
      updateUri,
      'org.hypercerts.context.attachment',
      {
        $type: 'org.hypercerts.context.attachment',
        title: 'Update',
        content: [uriImage()],
      },
    )
    const view = buildRecordView(
      updateUri,
      context,
      undefined,
      followingRecordViews,
      imageUrls,
      engagementCustomRecordViews,
      { likeCount: 2, repostCount: 0, replyCount: 1 },
    )
    expect(view).toEqual({
      $type: engagementView.$type,
      uri: updateUri,
      cid,
      likeCount: 2,
      repostCount: 0,
      replyCount: 1,
    })
    expectValidFeedOutput({
      feed: [],
      actors: [],
      records: [view],
    } satisfies ViewGetFeedOutput)

    expect(
      buildRecordView(
        updateUri,
        context,
        undefined,
        followingRecordViews,
        imageUrls,
        engagementCustomRecordViews,
        {},
      ),
    ).toEqual({
      $type: engagementView.$type,
      uri: updateUri,
      cid,
    })

    expect(
      buildRecordView(
        missingUri,
        undefined,
        otherCid,
        followingRecordViews,
        imageUrls,
        engagementCustomRecordViews,
        { likeCount: 0, repostCount: 1.5, replyCount: -1 },
      ),
    ).toEqual({
      $type: engagementView.$type,
      uri: missingUri,
      cid: otherCid,
      likeCount: 0,
    })

    expect(
      buildRecordView(
        missingUri,
        undefined,
        undefined,
        followingRecordViews,
        imageUrls,
        engagementCustomRecordViews,
        { likeCount: 0, repostCount: 0, replyCount: 0 },
      ),
    ).toEqual({
      $type: engagementView.$type,
      uri: missingUri,
      likeCount: 0,
      repostCount: 0,
      replyCount: 0,
    })
  })

  it('keeps shared typed views when engagement is not configured or unavailable', () => {
    const context = recordContext(
      updateUri,
      'org.hypercerts.context.attachment',
      {
        $type: 'org.hypercerts.context.attachment',
        title: 'Update',
        subjects: [{ uri: targetUri, cid }],
      },
    )
    const counts: ViewEngagementCounts = {
      likeCount: 3,
      repostCount: 2,
      replyCount: 1,
    }

    expect(
      buildRecordView(
        updateUri,
        context,
        undefined,
        certifiedRecordViews,
        imageUrls,
        undefined,
        counts,
      ),
    ).toEqual({
      $type: 'org.hypercerts.view.defs#updateRecordView',
      uri: updateUri,
      cid,
      title: 'Update',
      target: { uri: targetUri, cid },
    })
    expect(
      buildRecordView(
        updateUri,
        context,
        undefined,
        followingRecordViews,
        imageUrls,
        engagementCustomRecordViews,
      ),
    ).toEqual({
      $type: 'org.hypercerts.view.defs#updateRecordView',
      uri: updateUri,
      cid,
      title: 'Update',
      target: { uri: targetUri, cid },
    })
  })

  it('falls back to the shared view when the engagement builder emits an invalid view', () => {
    const context = recordContext(
      updateUri,
      'org.hypercerts.context.attachment',
      {
        $type: 'org.hypercerts.context.attachment',
        title: 'Update',
      },
    )
    const invalidEngagement: ViewCustomRecordViewDefinition = {
      $type: engagementView.$type,
      build: () => ({
        $type: engagementView.$type,
        uri: updateUri,
        likeCount: -1,
      }),
      validate: engagementView,
    }

    expect(
      buildRecordView(
        updateUri,
        context,
        undefined,
        followingRecordViews,
        imageUrls,
        [invalidEngagement],
        { likeCount: 1 },
      ),
    ).toEqual({
      $type: 'org.hypercerts.view.defs#updateRecordView',
      uri: updateUri,
      cid,
      title: 'Update',
    })
    expect(
      buildRecordView(
        missingUri,
        undefined,
        otherCid,
        followingRecordViews,
        imageUrls,
        [invalidEngagement],
        { likeCount: 1 },
      ),
    ).toEqual({
      $type: 'org.hypercerts.view.defs#recordViewBasic',
      uri: missingUri,
      cid: otherCid,
    })
  })

  it('adds typed record view edge cases for titles, targets, and image unions', () => {
    expect(
      buildRecordView(
        collectionUri,
        recordContext(collectionUri, 'org.hypercerts.collection', {
          $type: 'org.hypercerts.collection',
          shortDescription: 'Collection without title',
        }),
        undefined,
        certifiedRecordViews,
        imageUrls,
      ),
    ).toEqual({
      $type: 'org.hypercerts.view.defs#recordViewBasic',
      uri: collectionUri,
      cid,
      subtype: 'collection',
      shortDescription: 'Collection without title',
    })

    expect(
      buildRecordView(
        updateUri,
        recordContext(updateUri, 'org.hypercerts.context.attachment', {
          $type: 'org.hypercerts.context.attachment',
          subjects: [{ uri: targetUri }, { uri: otherCid, cid }],
        }),
        undefined,
        certifiedRecordViews,
        imageUrls,
      ),
    ).toEqual({
      $type: 'org.hypercerts.view.defs#updateRecordView',
      uri: updateUri,
      cid,
    })

    const activityWithLargeImage = buildRecordView(
      activityUri,
      recordContext(activityUri, 'org.hypercerts.claim.activity', {
        $type: 'org.hypercerts.claim.activity',
        title: 'Activity',
        image: largeImage(),
      }),
      undefined,
      certifiedRecordViews,
      imageUrls,
    )
    expect(activityWithLargeImage).toEqual({
      $type: 'org.hypercerts.view.defs#activityRecordView',
      uri: activityUri,
      cid,
      title: 'Activity',
    })

    const collectionWithoutLargeCompatibleImage = buildRecordView(
      collectionUri,
      recordContext(collectionUri, 'org.hypercerts.collection', {
        $type: 'org.hypercerts.collection',
        title: 'Collection',
        banner: uriImage('https://example.com/banner.png'),
      }),
      undefined,
      certifiedRecordViews,
      imageUrls,
    )
    expect(collectionWithoutLargeCompatibleImage).toMatchObject({
      $type: 'org.hypercerts.view.defs#collectionRecordView',
      image: {
        $type: 'org.hypercerts.defs#uri',
        uri: 'https://example.com/banner.png',
      },
    })

    const updateWithWrongImageUnion = buildRecordView(
      updateUri,
      recordContext(updateUri, 'org.hypercerts.context.attachment', {
        $type: 'org.hypercerts.context.attachment',
        title: 'Update',
        content: [smallImage()],
      }),
      undefined,
      certifiedRecordViews,
      imageUrls,
    )
    expect(updateWithWrongImageUnion).toEqual({
      $type: 'org.hypercerts.view.defs#updateRecordView',
      uri: updateUri,
      cid,
      title: 'Update',
    })

    const updateWithBlobImage = buildRecordView(
      updateUri,
      recordContext(updateUri, 'org.hypercerts.context.attachment', {
        $type: 'org.hypercerts.context.attachment',
        content: [smallBlob('image/png')],
      }),
      undefined,
      certifiedRecordViews,
      imageUrls,
    )
    expect(updateWithBlobImage).toMatchObject({
      $type: 'org.hypercerts.view.defs#updateRecordView',
      image: {
        $type: 'org.hypercerts.defs#smallBlob',
        blob: parsedBlob(smallBlob().blob),
      },
    })
  })
})

describe('ViewHydratedFeedService engagement batching', () => {
  it('requests following-activity records and counts in one combined batch independent of page size', async () => {
    const rows = Array.from({ length: 25 }, (_, index) =>
      itemRow(
        `at://${actorDid}/org.hypercerts.context.attachment/${String(index)}`,
        {
          kind: 'update',
          subject: {
            $type: 'org.hypercerts.view.defs#recordRef',
            uri: targetUri,
            cid,
          },
        },
      ),
    )
    const expectedUris = [
      ...new Set(rows.flatMap((row) => [row.uri, targetUri])),
    ]
    const databaseCalls: {
      readonly text: string
      readonly values: readonly unknown[]
    }[] = []
    const database: ViewEngagementQueryExecutor = {
      query: (text, values = []) => {
        databaseCalls.push({ text, values })
        const list = Array.isArray(values[0])
          ? values[0].filter(
              (value): value is string => typeof value === 'string',
            )
          : []
        return Promise.resolve({
          rows: list.map((uri) =>
            validRow(uri, {
              collection: 'org.hypercerts.context.attachment',
              record: JSON.stringify({
                $type: 'org.hypercerts.context.attachment',
                title: 'Record',
              }),
            }),
          ),
        })
      },
    }
    const actors = new FakeActorReader()
    const records = new FakeRecordReader()
    const engagement = new PostgresViewEngagementReader(database)
    const service = new ViewHydratedFeedService(actors, records, imageUrls)

    const output = await service.getFeed(
      resolvedFor(rows, followingRecordViews, {
        customRecordViews: [FOLLOWING_ACTIVITY_ENGAGEMENT_VIEW],
        hydrateRecords: (uris) => engagement.getByUris(uris),
      }),
    )

    expect(actors.calls).toHaveLength(1)
    expect(databaseCalls).toHaveLength(1)
    expect(databaseCalls[0]?.values).toEqual([expectedUris])
    expect(records.calls).toEqual([])
    expect(output.records).toHaveLength(expectedUris.length)
    expect(new Set(output.records.map((record) => record.uri)).size).toBe(
      expectedUris.length,
    )
    for (const record of output.records) {
      expect(record).toMatchObject({
        $type: engagementView.$type,
        likeCount: 0,
        repostCount: 0,
        replyCount: 0,
      })
    }
    expectValidFeedOutput(output)

    const smallActors = new FakeActorReader()
    const smallDatabase: ViewEngagementQueryExecutor = {
      query: () =>
        Promise.resolve({
          rows: [validRow(updateUri)],
        }),
    }
    const smallEngagement = new PostgresViewEngagementReader(smallDatabase)
    const smallService = new ViewHydratedFeedService(
      smallActors,
      new FakeRecordReader(),
      imageUrls,
    )
    const smallOutput = await smallService.getFeed(
      resolvedFor([itemRow(updateUri)], followingRecordViews, {
        customRecordViews: [FOLLOWING_ACTIVITY_ENGAGEMENT_VIEW],
        hydrateRecords: (uris) => smallEngagement.getByUris(uris),
      }),
    )
    expect(smallActors.calls).toHaveLength(1)
    expect(smallOutput.records).toEqual([
      {
        $type: engagementView.$type,
        uri: updateUri,
        cid,
        likeCount: 0,
        repostCount: 0,
        replyCount: 0,
      },
    ])
  })

  it('skips hydration for empty pages and never hydrates from the skeleton', async () => {
    const actors = new FakeActorReader()
    const records = new FakeRecordReader()
    const hydrationCalls: (readonly string[])[] = []
    const options = {
      customRecordViews: [FOLLOWING_ACTIVITY_ENGAGEMENT_VIEW],
      hydrateRecords: (uris: readonly string[]) => {
        hydrationCalls.push(uris)
        return Promise.resolve(engagementCountsFor(uris, {}))
      },
    }
    const output = await new ViewHydratedFeedService(
      actors,
      records,
      imageUrls,
    ).getFeed(resolvedFor([], followingRecordViews, options))

    expect(actors.calls).toEqual([])
    expect(records.calls).toEqual([])
    expect(hydrationCalls).toEqual([])
    expect(output).toEqual({ feed: [], actors: [], records: [] })

    const skeletonService = new ViewFeedSkeletonService()
    const skeleton = await skeletonService.getFeedSkeleton(
      resolvedFor([itemRow(updateUri)], followingRecordViews, options),
    )
    expect(skeleton.feed).toHaveLength(1)
    expect('actors' in skeleton).toBe(false)
    expect('records' in skeleton).toBe(false)
    expect(actors.calls).toEqual([])
    expect(records.calls).toEqual([])
    expect(hydrationCalls).toEqual([])
  })

  it('falls back to shared views without counts when the count batch is unavailable', async () => {
    const rows = [
      itemRow(updateUri, {
        subject: {
          $type: 'org.hypercerts.view.defs#recordRef',
          uri: targetUri,
          cid: otherCid,
        },
      }),
    ]
    const actors = new FakeActorReader()
    const records = new FakeRecordReader(
      new Map([
        [
          updateUri,
          recordContext(updateUri, 'org.hypercerts.context.attachment', {
            $type: 'org.hypercerts.context.attachment',
            title: 'Update',
          }),
        ],
      ]),
    )

    const unavailable = await new ViewHydratedFeedService(
      actors,
      records,
      imageUrls,
    ).getFeed(
      resolvedFor(rows, followingRecordViews, {
        customRecordViews: [FOLLOWING_ACTIVITY_ENGAGEMENT_VIEW],
        hydrateRecords: () =>
          Promise.reject(new Error('count query unavailable')),
      }),
    )

    expect(records.calls).toEqual([[updateUri, targetUri]])
    expect(unavailable.feed).toHaveLength(1)
    expect(unavailable.records).toEqual([
      {
        $type: 'org.hypercerts.view.defs#updateRecordView',
        uri: updateUri,
        cid,
        title: 'Update',
      },
      {
        $type: 'org.hypercerts.view.defs#recordViewBasic',
        uri: targetUri,
        cid: otherCid,
      },
    ])
    expect(JSON.stringify(unavailable)).not.toContain('likeCount')
    expectValidFeedOutput(unavailable)

    const recordsWithoutCounts = await new ViewHydratedFeedService(
      actors,
      new FakeRecordReader(),
      imageUrls,
    ).getFeed(
      resolvedFor([itemRow(updateUri)], followingRecordViews, {
        customRecordViews: [FOLLOWING_ACTIVITY_ENGAGEMENT_VIEW],
        hydrateRecords: () =>
          Promise.resolve({
            records: new Map([
              [
                updateUri,
                recordContext(updateUri, 'org.hypercerts.context.attachment', {
                  $type: 'org.hypercerts.context.attachment',
                  title: 'Update',
                }),
              ],
            ]),
            custom: new Map(),
          }),
      }),
    )

    expect(recordsWithoutCounts.records).toEqual([
      {
        $type: 'org.hypercerts.view.defs#updateRecordView',
        uri: updateUri,
        cid,
        title: 'Update',
      },
    ])
    expect(JSON.stringify(recordsWithoutCounts)).not.toContain('likeCount')
    expectValidFeedOutput(recordsWithoutCounts)
  })

  it('keeps certified typed views unchanged and does not call the engagement reader', async () => {
    const rows = [
      itemRow(activityUri, { kind: 'cert' }),
      itemRow(collectionUri, { kind: 'collection' }),
      itemRow(updateUri, {
        kind: 'update',
        subject: {
          $type: 'org.hypercerts.view.defs#recordRef',
          uri: targetUri,
          cid: otherCid,
        },
      }),
    ]
    const actors = new FakeActorReader()
    const records = new FakeRecordReader(
      new Map([
        [
          activityUri,
          recordContext(activityUri, 'org.hypercerts.claim.activity', {
            $type: 'org.hypercerts.claim.activity',
            title: 'Activity',
          }),
        ],
        [
          collectionUri,
          recordContext(collectionUri, 'org.hypercerts.collection', {
            $type: 'org.hypercerts.collection',
            title: 'Collection',
          }),
        ],
        [
          updateUri,
          recordContext(updateUri, 'org.hypercerts.context.attachment', {
            $type: 'org.hypercerts.context.attachment',
            title: 'Update',
          }),
        ],
      ]),
    )

    const output = await new ViewHydratedFeedService(
      actors,
      records,
      imageUrls,
    ).getFeed(resolvedFor(rows, certifiedRecordViews))

    expect(records.calls).toEqual([
      [activityUri, collectionUri, updateUri, targetUri],
    ])
    expect(output.records).toEqual([
      {
        $type: 'org.hypercerts.view.defs#activityRecordView',
        uri: activityUri,
        cid,
        title: 'Activity',
      },
      {
        $type: 'org.hypercerts.view.defs#collectionRecordView',
        uri: collectionUri,
        cid,
        title: 'Collection',
      },
      {
        $type: 'org.hypercerts.view.defs#updateRecordView',
        uri: updateUri,
        cid,
        title: 'Update',
      },
      {
        $type: 'org.hypercerts.view.defs#recordViewBasic',
        uri: targetUri,
        cid: otherCid,
      },
    ])
    expectValidFeedOutput(output)
  })
})
