import { randomUUID } from 'node:crypto'

import { jsonToLex, type JsonObject } from '@atproto/lex'
import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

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
import {
  CERTIFIED_NETWORK_FEED_ID,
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

const registry = new ViewFeedRegistry([certifiedFeed, followingFeed])
const skeletonService = new ViewFeedSkeletonService()
const hydratedService = new ViewHydratedFeedService(actorReader, recordReader)

interface SeedOptions {
  readonly key?: string
  readonly createdAt?: string | null
  readonly indexedAt?: string | null
  readonly cid?: string
  readonly rawRecord?: string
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
})

beforeEach(async () => {
  await pool.query('TRUNCATE happyview_records, happyview_labels')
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
    expect(firstPage.feed.map((row) => row.uri)).toEqual(
      skeleton.feed.map((row) => row.uri),
    )
    expect(firstPage.actors).toContainEqual({
      did: author,
      displayName: 'Certified Author',
      avatar: 'https://example.com/avatar.png',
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
      ...firstPage.feed.map((row) => row.uri),
      ...secondPage.feed.map((row) => row.uri),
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

    expect(output.feed.map((row) => row.uri)).toEqual([evaluation])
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
    expect(skeleton.feed.map((row) => row.uri)).toEqual([
      update,
      follow,
      viewerFollow,
    ])

    const output = await hydratedService.getFeed(resolved)
    expect(feedOutput.schema.parse(output)).toEqual(output)
    expect(output.feed.map((row) => row.uri)).toEqual([
      update,
      follow,
      viewerFollow,
    ])

    const records = new Map(
      output.records.map((record) => [record.uri, record]),
    )
    expect(records.get(update)).toMatchObject({
      $type: 'org.hypercerts.view.defs#updateRecordView',
      uri: update,
      title: 'Following update',
      image: {
        $type: 'org.hypercerts.defs#uri',
        uri: 'https://example.com/following.png',
      },
    })
    expect(records.get(projectUri)).toEqual({
      $type: 'org.hypercerts.view.defs#recordViewBasic',
      uri: projectUri,
      cid,
      subtype: 'collection',
      title: 'Project collection',
    })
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
    const service = new ViewHydratedFeedService(countingActors, countingRecords)
    const viewer = did()
    const resolved = resolveRequest(certifiedRequest(viewer))

    const output = await service.getFeed(resolved)

    expect(output).toEqual({ feed: [], actors: [], records: [] })
    expect(actorCalls).toBe(0)
    expect(recordCalls).toBe(0)
  })
})
