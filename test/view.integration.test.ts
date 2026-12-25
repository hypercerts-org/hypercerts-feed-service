import { DEFAULT_VIEW_IMAGE_URLS } from '../src/views/image-urls.js'
import { randomUUID } from 'node:crypto'

import { jsonToLex, type $Typed, type JsonObject } from '@atproto/lex'
import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import {
  engagementView,
  type GroupView,
} from '../src/lexicons/org/hypercerts/view/defs.js'
import { $output as feedOutput } from '../src/lexicons/org/hypercerts/view/getFeed.js'
import { $output as skeletonOutput } from '../src/lexicons/org/hypercerts/view/getFeedSkeleton.js'
import {
  PostgresViewActorReader,
  type ViewActorQueryRow,
} from '../src/views/actor-reader.js'
import {
  PostgresViewRecordReader,
  type ViewRecordQueryRow,
} from '../src/views/record-reader.js'
import { ViewFeedRegistry } from '../src/views/registry.js'
import { resolveViewFeedRequest } from '../src/views/request.js'
import {
  ViewFeedSkeletonService,
  ViewHydratedFeedService,
} from '../src/views/service.js'
import type { ViewActorReader } from '../src/views/actor-reader.js'
import type { ViewRecordReader } from '../src/views/record-reader.js'
import type { ViewFeedOutputRow } from '../src/views/view-types.js'
import {
  CERTIFIED_NETWORK_FEED_ID,
  CERTIFIED_NETWORK_GROUPING,
  CERTIFIED_NETWORK_PARAMS_TYPE,
  createCertifiedNetworkFeed,
  type CertifiedNetworkViewQueryRow,
} from '../views/certified-network/config.js'
import {
  FOLLOWING_ACTIVITY_FEED_ID,
  FOLLOWING_ACTIVITY_PARAMS_TYPE,
  createFollowingActivityFeed,
  type FollowingActivityViewQueryRow,
} from '../views/following-activity/config.js'

const connectionString = process.env.TEST_DATABASE_URL
if (connectionString === undefined || connectionString === '') {
  throw new Error(
    'TEST_DATABASE_URL is required for integration tests; point it at an empty disposable Postgres 16+ database.',
  )
}

// The session-local temp tables live on this one connection, so it must never idle out.
const pool = new Pool({ connectionString, max: 1, idleTimeoutMillis: 0 })
const did = () => `did:web:${randomUUID()}.test`
const cid = 'bafyreia3tbsfxe3cc75xrxyyn6qc42oupi73fxiox76prlyi5bpx7hr72u'
const blobCid = 'bafkreiehxpuhtr5f6v4eu4byjo2j7kkrhjvd7psmfu4imnpdzb3bdqb7vy'

const protocolBlob = (overrides: JsonObject = {}): unknown =>
  jsonToLex(
    {
      $type: 'blob',
      ref: { $link: blobCid },
      mimeType: 'image/png',
      size: 128,
      ...overrides,
    },
    { strict: true },
  )

const certifiedFeed = createCertifiedNetworkFeed(
  {
    database: {
      query: (
        text: string,
        values: readonly unknown[] = [],
      ): Promise<{ readonly rows: readonly CertifiedNetworkViewQueryRow[] }> =>
        pool.query<CertifiedNetworkViewQueryRow>(text, [...values]),
    },
  },
  [],
)

const followingFeed = createFollowingActivityFeed({
  database: {
    query: (
      text: string,
      values: readonly unknown[] = [],
    ): Promise<{ readonly rows: readonly FollowingActivityViewQueryRow[] }> =>
      pool.query<FollowingActivityViewQueryRow>(text, [...values]),
  },
})

const actorReader = new PostgresViewActorReader({
  query: (
    text: string,
    values: readonly unknown[] = [],
  ): Promise<{ readonly rows: readonly ViewActorQueryRow[] }> =>
    pool.query<ViewActorQueryRow>(text, [...values]),
})

const recordReader = new PostgresViewRecordReader({
  query: (
    text: string,
    values: readonly unknown[] = [],
  ): Promise<{ readonly rows: readonly ViewRecordQueryRow[] }> =>
    pool.query<ViewRecordQueryRow>(text, [...values]),
})

const itemViewUris = (feed: readonly ViewFeedOutputRow[]): string[] =>
  feed.flatMap((row) =>
    row.$type === 'org.hypercerts.view.defs#itemView' ? [row.uri] : [],
  )

const itemViews = (feed: readonly ViewFeedOutputRow[]) =>
  feed.filter(
    (row): row is Extract<ViewFeedOutputRow, { uri: string }> =>
      row.$type === 'org.hypercerts.view.defs#itemView',
  )

const groupViews = (feed: readonly ViewFeedOutputRow[]): $Typed<GroupView>[] =>
  feed.filter(
    (row): row is $Typed<GroupView> =>
      row.$type === 'org.hypercerts.view.defs#groupView',
  )

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const decodeViewCursor = (
  cursor: string,
): {
  readonly version: number
  readonly feedId: string
  readonly value: { readonly value: string; readonly uri: string }
} => {
  const parsed: unknown = JSON.parse(
    Buffer.from(cursor, 'base64url').toString('utf8'),
  )
  if (
    !isRecord(parsed) ||
    typeof parsed.version !== 'number' ||
    typeof parsed.feedId !== 'string' ||
    !isRecord(parsed.value) ||
    typeof parsed.value.value !== 'string' ||
    typeof parsed.value.uri !== 'string'
  ) {
    throw new Error('Expected a version 1 view cursor payload')
  }
  return {
    version: parsed.version,
    feedId: parsed.feedId,
    value: { value: parsed.value.value, uri: parsed.value.uri },
  }
}

const viewDatabase = {
  query: (
    text: string,
    values: readonly unknown[] = [],
  ): Promise<{ readonly rows: readonly CertifiedNetworkViewQueryRow[] }> =>
    pool.query<CertifiedNetworkViewQueryRow>(text, [...values]),
}

const registry = new ViewFeedRegistry([certifiedFeed, followingFeed])
const skeletonService = new ViewFeedSkeletonService()
const imageUrls = DEFAULT_VIEW_IMAGE_URLS
const hydratedService = new ViewHydratedFeedService(
  actorReader,
  recordReader,
  imageUrls,
)

interface SeedOptions {
  readonly key?: string
  readonly createdAt?: string | null
  readonly indexedAt?: string | null
  readonly cid?: string
  readonly rawRecord?: string
}

const seedRef = async (
  sourceUri: string,
  targetUri: string,
  collection: string,
): Promise<void> => {
  await pool.query(
    'INSERT INTO happyview_record_refs (source_uri, target_uri, collection) VALUES ($1,$2,$3)',
    [sourceUri, targetUri, collection],
  )
}

const seed = async (
  actor: string,
  collection: string,
  body: Readonly<Record<string, unknown>>,
  options: SeedOptions = {},
): Promise<string> => {
  const uri = `at://${actor}/${collection}/${options.key ?? randomUUID()}`
  const createdAt =
    options.createdAt === undefined ? '2026-07-21T10:00:00Z' : options.createdAt
  const record =
    options.rawRecord ??
    JSON.stringify({
      $type: collection,
      ...(createdAt === null ? {} : { createdAt }),
      ...body,
    })
  const fallbackIndexedAt = createdAt ?? null
  const indexedAt =
    options.indexedAt === undefined ? fallbackIndexedAt : options.indexedAt
  await pool.query(
    'INSERT INTO happyview_records (uri, did, collection, cid, record, indexed_at) VALUES ($1,$2,$3,$4,$5,$6)',
    [uri, actor, collection, options.cid ?? cid, record, indexedAt],
  )
  return uri
}

const resolveRequest = (
  input: Readonly<Record<string, unknown>>,
  selectedRegistry: ViewFeedRegistry = registry,
) =>
  resolveViewFeedRequest(input, {
    registry: selectedRegistry,
  })

const certifiedRequest = (
  viewerDid: string,
  extra: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> => ({
  feedId: CERTIFIED_NETWORK_FEED_ID,
  viewerDid,
  params: { $type: CERTIFIED_NETWORK_PARAMS_TYPE },
  ...extra,
})

const followingRequest = (
  viewerDid: string,
  extra: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> => ({
  feedId: FOLLOWING_ACTIVITY_FEED_ID,
  viewerDid,
  params: { $type: FOLLOWING_ACTIVITY_PARAMS_TYPE },
  ...extra,
})

interface SeededActivity {
  readonly activity: string
  readonly collection: string
  readonly update: string
}

const seedCertifiedFeedData = async (): Promise<{
  readonly viewer: string
  readonly author: string
  readonly seeded: SeededActivity
}> => {
  const viewer = did()
  const author = did()
  await seed(viewer, 'app.certified.graph.follow', { subject: author })

  await seed(
    author,
    'app.certified.actor.profile',
    {
      displayName: 'Certified Author',
      avatar: {
        $type: 'org.hypercerts.defs#uri',
        uri: 'https://example.com/avatar.png',
      },
    },
    { key: 'self' },
  )
  await seed(
    author,
    'app.certified.actor.organization',
    { legalName: 'Author Org', secretOrgField: 'not-hydrated' },
    { key: 'self' },
  )

  const activity = await seed(
    author,
    'org.hypercerts.claim.activity',
    {
      title: 'Restore the watershed',
      shortDescription: 'Native forest restoration',
      image: {
        $type: 'org.hypercerts.defs#smallImage',
        image: {
          $type: 'blob',
          ref: { $link: blobCid },
          mimeType: 'image/png',
          size: 128,
        },
      },
      startDate: '2026-07-01T00:00:00Z',
      endDate: '2026-07-31T00:00:00Z',
      locations: [
        { uri: `at://${author}/app.certified.location/1`, cid },
        { uri: `at://${author}/app.certified.location/2`, cid },
      ],
    },
    { createdAt: '2026-07-21T10:00:00Z' },
  )
  const collection = await seed(
    author,
    'org.hypercerts.collection',
    {
      type: 'project',
      title: 'Watershed projects',
      shortDescription: 'Projects',
      avatar: {
        $type: 'org.hypercerts.defs#uri',
        uri: 'https://example.com/collection.png',
      },
      items: [
        { itemIdentifier: { uri: activity, cid } },
        { itemIdentifier: { uri: activity, cid } },
      ],
    },
    { createdAt: '2026-07-21T09:00:00Z' },
  )
  const update = await seed(
    author,
    'org.hypercerts.context.attachment',
    {
      contentType: 'update',
      title: 'Field report',
      shortDescription: 'Update summary',
      content: [
        {
          $type: 'org.hypercerts.defs#uri',
          uri: 'https://example.com/report.png',
        },
      ],
      subjects: [{ uri: activity, cid }],
      secretUpdateField: 'raw-secret',
    },
    { createdAt: '2026-07-21T08:00:00Z' },
  )
  return {
    viewer,
    author,
    seeded: { activity, collection, update },
  }
}

beforeAll(async () => {
  await pool.query(`CREATE TEMP TABLE happyview_records (
    uri text PRIMARY KEY,
    did text NOT NULL,
    collection text NOT NULL,
    cid text NOT NULL,
    record text NOT NULL,
    indexed_at text
  )`)
  await pool.query(`CREATE TEMP TABLE happyview_labels (
    src text NOT NULL,
    uri text NOT NULL,
    val text NOT NULL,
    cts text NOT NULL,
    exp text
  )`)
  await pool.query(`CREATE TEMP TABLE happyview_record_refs (
    source_uri text NOT NULL,
    target_uri text NOT NULL,
    collection text NOT NULL,
    PRIMARY KEY (source_uri, target_uri)
  )`)
  await pool.query(
    'CREATE INDEX happyview_record_refs_target_idx ON happyview_record_refs (target_uri, collection)',
  )
})

beforeEach(async () => {
  await pool.query(
    'TRUNCATE happyview_records, happyview_labels, happyview_record_refs',
  )
})

afterAll(async () => {
  await pool.end()
})

describe('view procedures against Postgres', () => {
  it('serves certified-network skeleton without hydration and hydrated typed views with page cursors', async () => {
    const { viewer, author, seeded } = await seedCertifiedFeedData()
    const firstResolved = resolveRequest(certifiedRequest(viewer, { limit: 2 }))

    const skeleton = await skeletonService.getFeedSkeleton(firstResolved)
    expect(skeletonOutput.schema.parse(skeleton)).toEqual(skeleton)
    expect(skeleton.feed).toHaveLength(2)
    expect('actors' in skeleton).toBe(false)
    expect('records' in skeleton).toBe(false)
    expect(typeof skeleton.cursor).toBe('string')

    const firstPage = await hydratedService.getFeed(firstResolved)
    expect(feedOutput.schema.parse(firstPage)).toEqual(firstPage)
    expect(firstPage.feed).toHaveLength(2)
    expect(firstPage.feed).toEqual(skeleton.feed)
    expect(itemViewUris(firstPage.feed)).toEqual(itemViewUris(skeleton.feed))
    expect(firstPage.actors).toContainEqual({
      did: author,
      displayName: 'Certified Author',
      avatar: {
        $type: 'org.hypercerts.defs#uri',
        uri: 'https://example.com/avatar.png',
      },
      avatarUrl: 'https://example.com/avatar.png',
      isOrganization: true,
    })
    expect(JSON.stringify(firstPage)).not.toContain('not-hydrated')
    expect(JSON.stringify(firstPage)).not.toContain('raw-secret')
    expect(typeof firstPage.cursor).toBe('string')

    const secondResolved = resolveRequest(
      certifiedRequest(viewer, {
        limit: 2,
        cursor: firstPage.cursor,
      }),
    )
    const secondPage = await hydratedService.getFeed(secondResolved)
    expect(feedOutput.schema.parse(secondPage)).toEqual(secondPage)
    expect(secondPage.feed.length).toBeGreaterThan(0)
    expect(secondPage.cursor).toBeUndefined()

    const allUris = [
      ...itemViewUris(firstPage.feed),
      ...itemViewUris(secondPage.feed),
    ]
    expect(new Set(allUris)).toEqual(
      new Set([seeded.activity, seeded.collection, seeded.update]),
    )

    const hydratedRecords = new Map(
      [...firstPage.records, ...secondPage.records].map((record) => [
        record.uri,
        record,
      ]),
    )
    expect(hydratedRecords.get(seeded.activity)).toMatchObject({
      $type: 'org.hypercerts.view.defs#activityRecordView',
      uri: seeded.activity,
      cid,
      title: 'Restore the watershed',
      shortDescription: 'Native forest restoration',
      image: {
        $type: 'org.hypercerts.defs#smallImage',
        image: protocolBlob(),
      },
      imageUrl: `https://cdn.bsky.app/img/feed_thumbnail/plain/${author}/${blobCid}@jpeg`,
      startDate: '2026-07-01T00:00:00Z',
      endDate: '2026-07-31T00:00:00Z',
      locationCount: 2,
    })
    expect(hydratedRecords.get(seeded.collection)).toMatchObject({
      $type: 'org.hypercerts.view.defs#collectionRecordView',
      uri: seeded.collection,
      cid,
      collectionType: 'project',
      title: 'Watershed projects',
      shortDescription: 'Projects',
      image: {
        $type: 'org.hypercerts.defs#uri',
        uri: 'https://example.com/collection.png',
      },
      imageUrl: 'https://example.com/collection.png',
      itemCount: 2,
    })
    expect(hydratedRecords.get(seeded.update)).toMatchObject({
      $type: 'org.hypercerts.view.defs#updateRecordView',
      uri: seeded.update,
      cid,
      title: 'Field report',
      shortDescription: 'Update summary',
      image: {
        $type: 'org.hypercerts.defs#uri',
        uri: 'https://example.com/report.png',
      },
      imageUrl: 'https://example.com/report.png',
      target: { uri: seeded.activity, cid },
    })
  })

  it('falls back to recordViewBasic for a missing referenced record with its ref CID', async () => {
    const viewer = did()
    const author = did()
    await seed(viewer, 'app.certified.graph.follow', { subject: author })
    const missingTarget = `at://${author}/org.hypercerts.claim.activity/missing`
    const evaluation = await seed(
      author,
      'org.hypercerts.context.evaluation',
      {
        summary: 'Good',
        subject: { uri: missingTarget, cid },
      },
      { createdAt: '2026-07-21T10:00:00Z' },
    )

    const resolved = resolveRequest(certifiedRequest(viewer))
    const output = await hydratedService.getFeed(resolved)

    expect(itemViewUris(output.feed)).toEqual([evaluation])
    expect(output.records).toEqual(
      expect.arrayContaining([
        {
          $type: 'org.hypercerts.view.defs#recordViewBasic',
          uri: missingTarget,
          cid,
        },
      ]),
    )
    expect(feedOutput.schema.parse(output)).toEqual(output)
  })

  it('serves following-activity with updateRecordView and basic record fallback for project follows', async () => {
    const viewer = did()
    const author = did()
    const viewerFollow = await seed(
      viewer,
      'app.certified.graph.follow',
      { subject: author },
      { createdAt: '2026-07-20T00:00:00Z' },
    )
    const projectUri = await seed(
      author,
      'org.hypercerts.collection',
      { type: 'project', title: 'Project collection', items: [] },
      { key: 'project', createdAt: '2026-07-20T00:00:00Z' },
    )
    const update = await seed(
      author,
      'org.hypercerts.context.attachment',
      {
        contentType: 'update',
        title: 'Following update',
        content: [
          {
            $type: 'org.hypercerts.defs#uri',
            uri: 'https://example.com/following.png',
          },
        ],
      },
      { createdAt: '2026-07-21T10:00:00Z' },
    )
    const follow = await seed(
      author,
      'app.certified.graph.entityFollow',
      {
        subject: {
          $type: 'app.certified.defs#recordSubject',
          uri: projectUri,
        },
      },
      { createdAt: '2026-07-21T09:00:00Z' },
    )

    const resolved = resolveRequest(followingRequest(viewer))
    const skeleton = await skeletonService.getFeedSkeleton(resolved)
    expect(skeletonOutput.schema.parse(skeleton)).toEqual(skeleton)
    expect(itemViews(skeleton.feed)).toHaveLength(1)
    expect(skeleton.feed).toEqual([
      {
        $type: 'org.hypercerts.view.defs#itemView',
        uri: update,
        cid,
        kind: 'update',
        actor: {
          $type: 'org.hypercerts.view.defs#accountRef',
          did: author,
        },
        sortAt: '2026-07-21T10:00:00.000000Z',
        createdAt: '2026-07-21T10:00:00Z',
      },
      {
        $type: 'org.hypercerts.view.defs#groupView',
        kind: 'project-follow',
        count: 1,
        anchor: 'subject',
        actors: [
          {
            ref: {
              $type: 'org.hypercerts.view.defs#accountRef',
              did: author,
            },
          },
        ],
        subjects: [
          {
            ref: {
              $type: 'org.hypercerts.view.defs#recordRef',
              uri: projectUri,
            },
          },
        ],
        from: '2026-07-21T09:00:00.000000Z',
        sortAt: '2026-07-21T09:00:00.000000Z',
      },
      {
        $type: 'org.hypercerts.view.defs#groupView',
        kind: 'account-follow',
        count: 1,
        anchor: 'subject',
        actors: [
          {
            ref: {
              $type: 'org.hypercerts.view.defs#accountRef',
              did: viewer,
            },
          },
        ],
        subjects: [
          {
            ref: {
              $type: 'org.hypercerts.view.defs#accountRef',
              did: author,
            },
          },
        ],
        from: '2026-07-20T00:00:00.000000Z',
        sortAt: '2026-07-20T00:00:00.000000Z',
      },
    ])
    expect(follow).toBeTruthy()
    expect(viewerFollow).toBeTruthy()

    const output = await hydratedService.getFeed(resolved)
    expect(feedOutput.schema.parse(output)).toEqual(output)
    expect(output.feed).toEqual(skeleton.feed)

    const records = new Map(
      output.records.map((record) => [record.uri, record]),
    )
    expect(records.get(update)).toEqual({
      $type: engagementView.$type,
      uri: update,
      cid,
      likeCount: 0,
      repostCount: 0,
      replyCount: 0,
    })
    expect(records.get(projectUri)).toEqual({
      $type: engagementView.$type,
      uri: projectUri,
      cid,
      likeCount: 0,
      repostCount: 0,
      replyCount: 0,
    })
  })

  it('emits engagementView counts from happyview_record_refs with exact like, repost, and reply semantics', async () => {
    const viewer = did()
    const author = did()
    const likerA = did()
    const likerB = did()
    const likerC = did()
    const reposterA = did()
    const commenter = did()
    const other = did()
    await seed(
      viewer,
      'app.certified.graph.follow',
      { subject: author },
      { key: 'follow-author', createdAt: '2026-07-20T00:00:00Z' },
    )
    const collection = await seed(
      author,
      'org.hypercerts.collection',
      { type: 'project', title: 'Project collection', items: [] },
      { key: 'project', createdAt: '2026-07-20T00:00:00Z' },
    )
    await seed(
      viewer,
      'app.certified.graph.entityFollow',
      {
        subject: {
          $type: 'app.certified.defs#recordSubject',
          uri: collection,
        },
      },
      { key: 'viewer-project-follow', createdAt: '2026-07-20T00:00:00Z' },
    )
    const target = await seed(
      author,
      'org.hypercerts.context.attachment',
      {
        contentType: 'update',
        title: 'Engagement target',
        content: [
          {
            $type: 'org.hypercerts.defs#uri',
            uri: 'https://example.com/target.png',
          },
        ],
      },
      { key: 'target', createdAt: '2026-07-21T10:00:00Z' },
    )
    const missingTarget = `at://${author}/org.hypercerts.context.attachment/missing`

    const likeA1 = await seed(
      likerA,
      'app.certified.feed.like',
      { subject: { uri: target, cid } },
      { key: 'like-a1' },
    )
    await seedRef(likeA1, target, 'app.certified.feed.like')
    const likeA2 = await seed(
      likerA,
      'app.certified.feed.like',
      { subject: { uri: target, cid } },
      { key: 'like-a2' },
    )
    await seedRef(likeA2, target, 'app.certified.feed.like')
    const likeB = await seed(
      likerB,
      'app.certified.feed.like',
      { subject: { uri: target, cid } },
      { key: 'like-b' },
    )
    await seedRef(likeB, target, 'app.certified.feed.like')
    const likeVia = await seed(
      likerA,
      'app.certified.feed.like',
      {
        subject: { uri: target, cid },
        via: { uri: collection, cid },
      },
      { key: 'like-via' },
    )
    await seedRef(likeVia, target, 'app.certified.feed.like')
    await seedRef(likeVia, collection, 'app.certified.feed.like')
    const malformedLike = await seed(
      likerC,
      'app.certified.feed.like',
      {},
      {
        key: 'like-malformed',
        rawRecord: '{"$type":"app.certified.feed.like","subject":',
      },
    )
    await seedRef(malformedLike, target, 'app.certified.feed.like')

    const repostA = await seed(
      reposterA,
      'app.certified.feed.repost',
      { subject: { uri: target, cid } },
      { key: 'repost-a' },
    )
    await seedRef(repostA, target, 'app.certified.feed.repost')
    const repostA2 = await seed(
      reposterA,
      'app.certified.feed.repost',
      { subject: { uri: target, cid } },
      { key: 'repost-a2' },
    )
    await seedRef(repostA2, target, 'app.certified.feed.repost')
    const repostAuthor = await seed(
      author,
      'app.certified.feed.repost',
      { subject: { uri: target, cid } },
      { key: 'repost-author', createdAt: '2026-07-21T09:00:00Z' },
    )
    await seedRef(repostAuthor, target, 'app.certified.feed.repost')
    const repostMissing = await seed(
      author,
      'app.certified.feed.repost',
      { subject: { uri: missingTarget, cid } },
      { key: 'repost-missing', createdAt: '2026-07-21T08:00:00Z' },
    )
    await seedRef(repostMissing, missingTarget, 'app.certified.feed.repost')

    const comment1 = await seed(
      commenter,
      'org.hypercerts.context.attachment',
      {
        contentType: 'comment',
        subjects: [
          { uri: target, cid },
          { uri: target, cid },
        ],
      },
      { key: 'comment-1' },
    )
    await seedRef(comment1, target, 'org.hypercerts.context.attachment')
    const comment2 = await seed(
      commenter,
      'org.hypercerts.context.attachment',
      { contentType: 'comment', subjects: [{ uri: target, cid }] },
      { key: 'comment-2' },
    )
    await seedRef(comment2, target, 'org.hypercerts.context.attachment')
    const replyToReply = await seed(
      other,
      'org.hypercerts.context.attachment',
      { contentType: 'comment', subjects: [{ uri: comment1, cid }] },
      { key: 'reply-to-reply' },
    )
    await seedRef(replyToReply, comment1, 'org.hypercerts.context.attachment')
    const nonComment = await seed(
      other,
      'org.hypercerts.context.attachment',
      { contentType: 'update', subjects: [{ uri: target, cid }] },
      { key: 'non-comment' },
    )
    await seedRef(nonComment, target, 'org.hypercerts.context.attachment')
    const malformedComment = await seed(
      other,
      'org.hypercerts.context.attachment',
      {},
      { key: 'malformed-comment', rawRecord: '{not-json' },
    )
    await seedRef(malformedComment, target, 'org.hypercerts.context.attachment')

    const updateRequest = followingRequest(viewer, {
      params: {
        $type: FOLLOWING_ACTIVITY_PARAMS_TYPE,
        kinds: ['update'],
      },
    })
    const updatePage = await hydratedService.getFeed(
      resolveRequest(updateRequest),
    )
    expect(feedOutput.schema.parse(updatePage)).toEqual(updatePage)
    expect(itemViewUris(updatePage.feed)).toContain(target)
    const updateRecords = new Map(
      updatePage.records.map((record) => [record.uri, record]),
    )
    expect(updateRecords.get(target)).toEqual({
      $type: engagementView.$type,
      uri: target,
      cid,
      likeCount: 2,
      repostCount: 2,
      replyCount: 2,
    })
    expect(JSON.stringify(updatePage.feed)).not.toContain('likeCount')
    expect(JSON.stringify(updatePage.feed)).not.toContain('replyCount')

    const repostRequest = followingRequest(viewer, {
      params: {
        $type: FOLLOWING_ACTIVITY_PARAMS_TYPE,
        kinds: ['repost'],
      },
    })
    const repostPage = await hydratedService.getFeed(
      resolveRequest(repostRequest),
    )
    expect(feedOutput.schema.parse(repostPage)).toEqual(repostPage)
    expect(itemViews(repostPage.feed)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          uri: repostAuthor,
          kind: 'repost',
          subject: {
            $type: 'org.hypercerts.view.defs#recordRef',
            uri: target,
            cid,
          },
        }),
        expect.objectContaining({
          uri: repostMissing,
          kind: 'repost',
          subject: {
            $type: 'org.hypercerts.view.defs#recordRef',
            uri: missingTarget,
            cid,
          },
        }),
      ]),
    )
    const repostRecords = new Map(
      repostPage.records.map((record) => [record.uri, record]),
    )
    expect(repostRecords.get(target)).toEqual({
      $type: engagementView.$type,
      uri: target,
      cid,
      likeCount: 2,
      repostCount: 2,
      replyCount: 2,
    })
    expect(repostRecords.get(repostAuthor)).toEqual({
      $type: engagementView.$type,
      uri: repostAuthor,
      cid,
      likeCount: 0,
      repostCount: 0,
      replyCount: 0,
    })
    expect(repostRecords.get(missingTarget)).toEqual({
      $type: engagementView.$type,
      uri: missingTarget,
      cid,
      likeCount: 0,
      repostCount: 1,
      replyCount: 0,
    })
    expect(new Set(repostPage.records.map((record) => record.uri)).size).toBe(
      repostPage.records.length,
    )

    const projectFollowPage = await hydratedService.getFeed(
      resolveRequest(
        followingRequest(viewer, {
          params: {
            $type: FOLLOWING_ACTIVITY_PARAMS_TYPE,
            kinds: ['project-follow'],
          },
        }),
      ),
    )
    expect(feedOutput.schema.parse(projectFollowPage)).toEqual(
      projectFollowPage,
    )
    const projectRecords = new Map(
      projectFollowPage.records.map((record) => [record.uri, record]),
    )
    expect(projectRecords.get(collection)).toEqual({
      $type: engagementView.$type,
      uri: collection,
      cid,
      likeCount: 0,
      repostCount: 0,
      replyCount: 0,
    })

    const likerD = did()
    const likeD = await seed(
      likerD,
      'app.certified.feed.like',
      { subject: { uri: target, cid } },
      { key: 'like-d' },
    )
    await seedRef(likeD, target, 'app.certified.feed.like')
    const afterInsert = await hydratedService.getFeed(
      resolveRequest(updateRequest),
    )
    expect(
      new Map(afterInsert.records.map((record) => [record.uri, record])).get(
        target,
      ),
    ).toMatchObject({ likeCount: 3 })
    await pool.query(
      'DELETE FROM happyview_record_refs WHERE source_uri = $1',
      [likeD],
    )
    await pool.query('DELETE FROM happyview_records WHERE uri = $1', [likeD])
    const afterDelete = await hydratedService.getFeed(
      resolveRequest(updateRequest),
    )
    expect(
      new Map(afterDelete.records.map((record) => [record.uri, record])).get(
        target,
      ),
    ).toMatchObject({ likeCount: 2 })
  })

  it('falls back to shared record views when count hydration is unavailable', async () => {
    const viewer = did()
    const author = did()
    await seed(
      viewer,
      'app.certified.graph.follow',
      { subject: author },
      { key: 'follow-author', createdAt: '2026-07-20T00:00:00Z' },
    )
    const update = await seed(
      author,
      'org.hypercerts.context.attachment',
      { contentType: 'update', title: 'Fallback update' },
      { key: 'fallback-update', createdAt: '2026-07-21T10:00:00Z' },
    )
    const failingFeed = {
      ...followingFeed,
      hydrateRecords: () =>
        Promise.reject(new Error('count query unavailable for test')),
    }
    const fallbackRegistry = new ViewFeedRegistry([certifiedFeed, failingFeed])
    const fallbackService = new ViewHydratedFeedService(
      actorReader,
      recordReader,
      imageUrls,
    )
    const output = await fallbackService.getFeed(
      resolveRequest(
        followingRequest(viewer, {
          params: {
            $type: FOLLOWING_ACTIVITY_PARAMS_TYPE,
            kinds: ['update'],
          },
        }),
        fallbackRegistry,
      ),
    )

    expect(feedOutput.schema.parse(output)).toEqual(output)
    expect(itemViewUris(output.feed)).toEqual([update])
    expect(output.records).toEqual([
      {
        $type: 'org.hypercerts.view.defs#updateRecordView',
        uri: update,
        cid,
        title: 'Fallback update',
        createdAt: '2026-07-21T10:00:00Z',
      },
    ])
    expect(JSON.stringify(output)).not.toContain('likeCount')
  })

  it('skips both hydration readers for an empty selected page', async () => {
    let actorCalls = 0
    let recordCalls = 0
    const countingActors: ViewActorReader = {
      getByDids: (dids) => {
        actorCalls += 1
        return actorReader.getByDids(dids)
      },
    }
    const countingRecords: ViewRecordReader = {
      getByUris: (uris) => {
        recordCalls += 1
        return recordReader.getByUris(uris)
      },
    }
    const service = new ViewHydratedFeedService(
      countingActors,
      countingRecords,
      imageUrls,
    )
    const viewer = did()
    const resolved = resolveRequest(certifiedRequest(viewer))

    const output = await service.getFeed(resolved)

    expect(output).toEqual({ feed: [], actors: [], records: [] })
    expect(actorCalls).toBe(0)
    expect(recordCalls).toBe(0)
  })
})

describe('grouped view rows against Postgres', () => {
  it('groups certified-network endorsements by actor and hour with capped subjects and cursor pages', async () => {
    const viewer = did()
    const author = did()
    await seed(
      viewer,
      'app.certified.graph.follow',
      { subject: author },
      { createdAt: '2026-07-20T00:00:00Z' },
    )
    const definition = await seed(
      author,
      'app.certified.badge.definition',
      { badgeType: 'endorsement' },
      { key: 'definition', createdAt: '2026-07-20T00:00:00Z' },
    )
    const subjectDids = Array.from({ length: 14 }, () => did())
    const hourElevenAwards: { readonly uri: string; readonly did: string }[] =
      []
    for (let index = 0; index < 12; index += 1) {
      const subjectDid = subjectDids[index]
      if (subjectDid === undefined) throw new Error('Missing subject DID')
      const minute = String(50 - index).padStart(2, '0')
      const uri = await seed(
        author,
        'app.certified.badge.award',
        {
          badge: { uri: definition, cid },
          subject: { $type: 'app.certified.defs#did', did: subjectDid },
        },
        {
          key: `award-11-${String(index)}`,
          createdAt: `2026-07-21T11:${minute}:00Z`,
        },
      )
      hourElevenAwards.push({ uri, did: subjectDid })
    }
    for (const [offset, index] of [12, 13].entries()) {
      const subjectDid = subjectDids[index]
      if (subjectDid === undefined) throw new Error('Missing subject DID')
      const minute = offset === 0 ? '30' : '20'
      await seed(
        author,
        'app.certified.badge.award',
        {
          badge: { uri: definition, cid },
          subject: { $type: 'app.certified.defs#did', did: subjectDid },
        },
        {
          key: `award-10-${String(index)}`,
          createdAt: `2026-07-21T10:${minute}:00Z`,
        },
      )
    }

    const resolved = resolveRequest(certifiedRequest(viewer))
    const skeleton = await skeletonService.getFeedSkeleton(resolved)
    const output = await hydratedService.getFeed(resolved)

    expect(skeletonOutput.schema.parse(skeleton)).toEqual(skeleton)
    expect(feedOutput.schema.parse(output)).toEqual(output)
    expect(output.feed).toEqual(skeleton.feed)
    expect(groupViews(output.feed)).toEqual([
      {
        $type: 'org.hypercerts.view.defs#groupView',
        kind: 'endorsement',
        count: 12,
        anchor: 'actor',
        actors: [
          {
            ref: {
              $type: 'org.hypercerts.view.defs#accountRef',
              did: author,
            },
          },
        ],
        subjects: subjectDids.slice(0, 10).map((did) => ({
          ref: {
            $type: 'org.hypercerts.view.defs#accountRef',
            did,
          },
        })),
        from: '2026-07-21T11:39:00.000000Z',
        sortAt: '2026-07-21T11:50:00.000000Z',
      },
      {
        $type: 'org.hypercerts.view.defs#groupView',
        kind: 'endorsement',
        count: 2,
        anchor: 'actor',
        actors: [
          {
            ref: {
              $type: 'org.hypercerts.view.defs#accountRef',
              did: author,
            },
          },
        ],
        subjects: subjectDids.slice(12, 14).map((did) => ({
          ref: {
            $type: 'org.hypercerts.view.defs#accountRef',
            did,
          },
        })),
        from: '2026-07-21T10:20:00.000000Z',
        sortAt: '2026-07-21T10:30:00.000000Z',
      },
    ])
    expect(output.records).toEqual([])
    const hydratedActorDids = new Set(output.actors.map((actor) => actor.did))
    for (const did of [
      author,
      ...subjectDids.slice(0, 10),
      ...subjectDids.slice(12, 14),
    ]) {
      expect(hydratedActorDids).toContain(did)
    }
    expect(hydratedActorDids).not.toContain(subjectDids[10])
    expect(hydratedActorDids).not.toContain(subjectDids[11])
    expect(output.actors).toHaveLength(13)

    const pageOne = await hydratedService.getFeed(
      resolveRequest(certifiedRequest(viewer, { limit: 1 })),
    )
    expect(groupViews(pageOne.feed)).toMatchObject([{ count: 12 }])
    if (pageOne.cursor === undefined)
      throw new Error('Expected page one cursor')
    expect(decodeViewCursor(pageOne.cursor)).toEqual({
      version: 1,
      feedId: CERTIFIED_NETWORK_FEED_ID,
      value: {
        value: '2026-07-21T11:39:00.000000Z',
        uri: hourElevenAwards[11]?.uri,
      },
    })
    expect(
      await skeletonService.getFeedSkeleton(
        resolveRequest(certifiedRequest(viewer, { limit: 1 })),
      ),
    ).toMatchObject({ feed: pageOne.feed, cursor: pageOne.cursor })

    const pageTwo = await hydratedService.getFeed(
      resolveRequest(
        certifiedRequest(viewer, { limit: 1, cursor: pageOne.cursor }),
      ),
    )
    expect(feedOutput.schema.parse(pageTwo)).toEqual(pageTwo)
    expect(groupViews(pageTwo.feed)).toMatchObject([{ count: 2 }])
    expect(pageTwo.cursor).toBeUndefined()
  })

  it('splits and drops trailing groups with a max size and scan budget override without losing items', async () => {
    const viewer = did()
    const author = did()
    await seed(
      viewer,
      'app.certified.graph.follow',
      { subject: author },
      { createdAt: '2026-07-20T00:00:00Z' },
    )
    const definition = await seed(
      author,
      'app.certified.badge.definition',
      { badgeType: 'endorsement' },
      { key: 'definition', createdAt: '2026-07-20T00:00:00Z' },
    )
    const subjectDids = Array.from({ length: 5 }, () => did())
    const awardUris: string[] = []
    for (let index = 0; index < 5; index += 1) {
      const subjectDid = subjectDids[index]
      if (subjectDid === undefined) throw new Error('Missing subject DID')
      awardUris.push(
        await seed(
          author,
          'app.certified.badge.award',
          {
            badge: { uri: definition, cid },
            subject: { $type: 'app.certified.defs#did', did: subjectDid },
          },
          {
            key: `award-${String(index)}`,
            createdAt: `2026-07-21T10:0${String(5 - index)}:00Z`,
          },
        ),
      )
    }
    const limitedFeed = createCertifiedNetworkFeed(
      { database: viewDatabase },
      [],
      {
        ...CERTIFIED_NETWORK_GROUPING,
        maxGroupSize: 3,
        maxScanRows: 5,
      },
    )
    const limitedRegistry = new ViewFeedRegistry([limitedFeed, followingFeed])

    const pageOne = await hydratedService.getFeed(
      resolveRequest(certifiedRequest(viewer), limitedRegistry),
    )
    expect(feedOutput.schema.parse(pageOne)).toEqual(pageOne)
    expect(groupViews(pageOne.feed)).toEqual([
      {
        $type: 'org.hypercerts.view.defs#groupView',
        kind: 'endorsement',
        count: 3,
        anchor: 'actor',
        actors: [
          {
            ref: {
              $type: 'org.hypercerts.view.defs#accountRef',
              did: author,
            },
          },
        ],
        subjects: subjectDids.slice(0, 3).map((did) => ({
          ref: {
            $type: 'org.hypercerts.view.defs#accountRef',
            did,
          },
        })),
        from: '2026-07-21T10:03:00.000000Z',
        sortAt: '2026-07-21T10:05:00.000000Z',
      },
    ])
    if (pageOne.cursor === undefined)
      throw new Error('Expected page one cursor')
    expect(decodeViewCursor(pageOne.cursor)).toEqual({
      version: 1,
      feedId: CERTIFIED_NETWORK_FEED_ID,
      value: {
        value: '2026-07-21T10:03:00.000000Z',
        uri: awardUris[2],
      },
    })
    expect(new Set(pageOne.actors.map((actor) => actor.did))).toEqual(
      new Set([author, ...subjectDids.slice(0, 3)]),
    )

    const pageTwo = await hydratedService.getFeed(
      resolveRequest(
        certifiedRequest(viewer, { cursor: pageOne.cursor }),
        limitedRegistry,
      ),
    )
    expect(feedOutput.schema.parse(pageTwo)).toEqual(pageTwo)
    expect(groupViews(pageTwo.feed)).toEqual([
      {
        $type: 'org.hypercerts.view.defs#groupView',
        kind: 'endorsement',
        count: 2,
        anchor: 'actor',
        actors: [
          {
            ref: {
              $type: 'org.hypercerts.view.defs#accountRef',
              did: author,
            },
          },
        ],
        subjects: subjectDids.slice(3, 5).map((did) => ({
          ref: {
            $type: 'org.hypercerts.view.defs#accountRef',
            did,
          },
        })),
        from: '2026-07-21T10:01:00.000000Z',
        sortAt: '2026-07-21T10:02:00.000000Z',
      },
    ])
    expect(pageTwo.cursor).toBeUndefined()
    expect(
      [...groupViews(pageOne.feed), ...groupViews(pageTwo.feed)].reduce(
        (count, group) => count + group.count,
        0,
      ),
    ).toBe(5)
  })

  it('groups following-activity project follows by shared subject hour with capped varying actors', async () => {
    const viewer = did()
    const projectAuthor = did()
    const projectUri = await seed(
      projectAuthor,
      'org.hypercerts.collection',
      { type: 'project', title: 'Project collection', items: [] },
      { key: 'project', createdAt: '2026-07-20T00:00:00Z' },
    )
    const viewerFollow = await seed(
      viewer,
      'app.certified.graph.entityFollow',
      {
        subject: {
          $type: 'app.certified.defs#recordSubject',
          uri: projectUri,
        },
      },
      { key: 'viewer-follow', createdAt: '2026-07-21T08:00:00Z' },
    )
    const strangers = Array.from({ length: 12 }, () => did())
    for (let index = 0; index < strangers.length; index += 1) {
      const actor = strangers[index]
      if (actor === undefined) throw new Error('Missing stranger DID')
      await seed(
        actor,
        'app.certified.graph.entityFollow',
        {
          subject: {
            $type: 'app.certified.defs#recordSubject',
            uri: projectUri,
          },
        },
        {
          key: `follow-${String(index)}`,
          createdAt: `2026-07-21T10:${String(59 - index)}:00Z`,
        },
      )
    }

    const pageOne = await hydratedService.getFeed(
      resolveRequest(followingRequest(viewer, { limit: 1 })),
    )
    expect(feedOutput.schema.parse(pageOne)).toEqual(pageOne)
    expect(groupViews(pageOne.feed)).toEqual([
      {
        $type: 'org.hypercerts.view.defs#groupView',
        kind: 'project-follow',
        count: 12,
        anchor: 'subject',
        actors: strangers.slice(0, 10).map((did) => ({
          ref: {
            $type: 'org.hypercerts.view.defs#accountRef',
            did,
          },
        })),
        subjects: [
          {
            ref: {
              $type: 'org.hypercerts.view.defs#recordRef',
              uri: projectUri,
            },
          },
        ],
        from: '2026-07-21T10:48:00.000000Z',
        sortAt: '2026-07-21T10:59:00.000000Z',
      },
    ])
    expect(new Set(pageOne.actors.map((actor) => actor.did))).toEqual(
      new Set(strangers.slice(0, 10)),
    )
    expect(pageOne.records).toEqual([
      {
        $type: engagementView.$type,
        uri: projectUri,
        cid,
        likeCount: 0,
        repostCount: 0,
        replyCount: 0,
      },
    ])
    expect(pageOne.cursor).toBeDefined()
    expect(
      await skeletonService.getFeedSkeleton(
        resolveRequest(followingRequest(viewer, { limit: 1 })),
      ),
    ).toMatchObject({ feed: pageOne.feed, cursor: pageOne.cursor })
    if (pageOne.cursor === undefined)
      throw new Error('Expected page one cursor')

    const pageTwo = await hydratedService.getFeed(
      resolveRequest(
        followingRequest(viewer, { limit: 1, cursor: pageOne.cursor }),
      ),
    )
    expect(feedOutput.schema.parse(pageTwo)).toEqual(pageTwo)
    expect(groupViews(pageTwo.feed)).toEqual([
      {
        $type: 'org.hypercerts.view.defs#groupView',
        kind: 'project-follow',
        count: 1,
        anchor: 'subject',
        actors: [
          {
            ref: {
              $type: 'org.hypercerts.view.defs#accountRef',
              did: viewer,
            },
          },
        ],
        subjects: [
          {
            ref: {
              $type: 'org.hypercerts.view.defs#recordRef',
              uri: projectUri,
            },
          },
        ],
        from: '2026-07-21T08:00:00.000000Z',
        sortAt: '2026-07-21T08:00:00.000000Z',
      },
    ])
    expect(pageTwo.cursor).toBeUndefined()
    expect(pageOne.actors.map((actor) => actor.did)).not.toContain(viewer)
    expect(pageTwo.actors.map((actor) => actor.did)).toEqual([viewer])
    expect(viewerFollow).toBeTruthy()
  })

  it('groups following-activity account follows by shared subject hour with capped varying actors', async () => {
    const viewer = did()
    const targetDid = did()
    await seed(
      viewer,
      'app.certified.graph.follow',
      { subject: targetDid },
      { key: 'viewer-follow', createdAt: '2026-07-21T08:00:00Z' },
    )
    const strangers = Array.from({ length: 12 }, () => did())
    for (let index = 0; index < strangers.length; index += 1) {
      const actor = strangers[index]
      if (actor === undefined) throw new Error('Missing stranger DID')
      await seed(
        actor,
        'app.certified.graph.follow',
        { subject: targetDid },
        {
          key: `follow-${String(index)}`,
          createdAt: `2026-07-21T10:${String(59 - index)}:00Z`,
        },
      )
    }

    const resolved = resolveRequest(
      followingRequest(viewer, {
        params: {
          $type: FOLLOWING_ACTIVITY_PARAMS_TYPE,
          kinds: ['account-follow'],
        },
      }),
    )
    const skeleton = await skeletonService.getFeedSkeleton(resolved)
    const output = await hydratedService.getFeed(resolved)

    expect(skeletonOutput.schema.parse(skeleton)).toEqual(skeleton)
    expect(feedOutput.schema.parse(output)).toEqual(output)
    expect(output.feed).toEqual(skeleton.feed)
    expect(groupViews(output.feed)).toEqual([
      {
        $type: 'org.hypercerts.view.defs#groupView',
        kind: 'account-follow',
        count: 12,
        anchor: 'subject',
        actors: strangers.slice(0, 10).map((did) => ({
          ref: {
            $type: 'org.hypercerts.view.defs#accountRef',
            did,
          },
        })),
        subjects: [
          {
            ref: {
              $type: 'org.hypercerts.view.defs#accountRef',
              did: targetDid,
            },
          },
        ],
        from: '2026-07-21T10:48:00.000000Z',
        sortAt: '2026-07-21T10:59:00.000000Z',
      },
      {
        $type: 'org.hypercerts.view.defs#groupView',
        kind: 'account-follow',
        count: 1,
        anchor: 'subject',
        actors: [
          {
            ref: {
              $type: 'org.hypercerts.view.defs#accountRef',
              did: viewer,
            },
          },
        ],
        subjects: [
          {
            ref: {
              $type: 'org.hypercerts.view.defs#accountRef',
              did: targetDid,
            },
          },
        ],
        from: '2026-07-21T08:00:00.000000Z',
        sortAt: '2026-07-21T08:00:00.000000Z',
      },
    ])
    expect(output.records).toEqual([])
    const actorDids = new Set(output.actors.map((actor) => actor.did))
    for (const did of [targetDid, viewer, ...strangers.slice(0, 10)]) {
      expect(actorDids).toContain(did)
    }
    expect(actorDids).not.toContain(strangers[10])
    expect(actorDids).not.toContain(strangers[11])
    expect(output.actors).toHaveLength(12)
  })
})
