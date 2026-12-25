import { randomUUID } from 'node:crypto'

import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type {
  ViewFeedConfig,
  ViewFeedEntry,
  ViewFeedItemEntry,
  ViewKind,
} from '../src/views/types.js'
import {
  CERTIFIED_NETWORK_FEED_ID,
  createCertifiedNetworkFeed,
  type CertifiedNetworkViewQueryRow,
} from '../views/certified-network/config.js'
import {
  FOLLOWING_ACTIVITY_FEED_ID,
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
const staleCid = 'bafyreia3tbsfxe3cc75xrxyyn6qc42oupi73fxiox76prlyi5bpx7hr72a'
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
const followingActivityFeed = createFollowingActivityFeed({
  database: {
    query: (
      text: string,
      values: readonly unknown[] = [],
    ): Promise<{ readonly rows: readonly FollowingActivityViewQueryRow[] }> =>
      pool.query<FollowingActivityViewQueryRow>(text, [...values]),
  },
})

interface SeedOptions {
  readonly key?: string
  readonly createdAt?: string | null
  readonly indexedAt?: string | null
  readonly cid?: string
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
  const record = JSON.stringify({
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

interface PageOptions {
  readonly kinds?: readonly ViewKind[]
  readonly trustedEvaluators?: readonly string[]
  readonly actorDid?: string
  readonly limit?: number
  readonly cursor?: string
}

const loadPage = (
  feed: Pick<ViewFeedConfig, 'loadPage'>,
  viewerDid: string,
  options: PageOptions = {},
) => {
  const params = {
    kinds: options.kinds ?? [],
    ...(options.trustedEvaluators === undefined
      ? {}
      : { trustedEvaluators: options.trustedEvaluators }),
    ...(options.actorDid === undefined ? {} : { actorDid: options.actorDid }),
  }
  return feed.loadPage({
    viewerDid,
    params,
    limit: options.limit ?? 50,
    ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
  })
}

const collectEntries = async (
  feed: Pick<ViewFeedConfig, 'loadPage'>,
  viewerDid: string,
  options: PageOptions = {},
): Promise<ViewFeedEntry[]> => {
  const entries: ViewFeedEntry[] = []
  let cursor: string | undefined
  for (let pageCount = 0; pageCount < 20; pageCount++) {
    const page = await loadPage(feed, viewerDid, {
      ...options,
      ...(cursor === undefined ? {} : { cursor }),
    })
    entries.push(...page.rows)
    cursor = page.cursor
    if (cursor === undefined) return entries
  }
  throw new Error('Pagination did not finish within the test page limit')
}

const itemEntries = (
  entries: readonly ViewFeedEntry[],
): readonly ViewFeedItemEntry[] =>
  entries.filter((entry): entry is ViewFeedItemEntry => entry.type === 'item')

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

describe('certified-network view query against Postgres', () => {
  it('selects all public kinds, pairing, endorsement subjects, refs, and ordering', async () => {
    const viewer = did()
    const author = did()
    const endorsed = did()
    await seed(
      viewer,
      'app.certified.graph.follow',
      { subject: author },
      {
        createdAt: '2026-07-20T00:00:00Z',
      },
    )

    const certActivity = await seed(
      author,
      'org.hypercerts.claim.activity',
      { title: 'Cert activity' },
      { createdAt: '2026-07-21T10:00:00Z' },
    )
    const pairedActivity = await seed(
      author,
      'org.hypercerts.claim.activity',
      { title: 'Paired activity' },
      { createdAt: '2026-07-21T08:00:30Z' },
    )
    const projectCollection = await seed(
      author,
      'org.hypercerts.collection',
      {
        title: 'Project',
        items: [{ itemIdentifier: { uri: pairedActivity, cid } }],
      },
      { createdAt: '2026-07-21T08:00:00Z' },
    )
    const plainCollection = await seed(
      author,
      'org.hypercerts.collection',
      { title: 'Collection' },
      { createdAt: '2026-07-21T07:00:00Z' },
    )
    const evaluation = await seed(
      author,
      'org.hypercerts.context.evaluation',
      {
        summary: 'Good',
        subject: { uri: certActivity, cid },
      },
      { createdAt: '2026-07-21T06:00:00Z' },
    )
    const measurement = await seed(
      author,
      'org.hypercerts.context.measurement',
      {
        metric: 'hectares',
        comment: 'ok',
        subjects: [{ uri: certActivity, cid }],
      },
      { createdAt: '2026-07-21T05:00:00Z' },
    )
    const update = await seed(
      author,
      'org.hypercerts.context.attachment',
      {
        contentType: 'update',
        title: 'Update',
        subjects: [{ uri: certActivity, cid }],
      },
      { createdAt: '2026-07-21T04:00:00Z' },
    )
    const definition = await seed(
      author,
      'app.certified.badge.definition',
      { badgeType: 'endorsement' },
      { createdAt: '2026-07-20T00:00:00Z' },
    )
    await seed(
      author,
      'app.certified.badge.award',
      {
        badge: { uri: definition, cid },
        subject: { $type: 'app.certified.defs#did', did: endorsed },
      },
      { createdAt: '2026-07-21T03:00:00Z' },
    )

    const page = await loadPage(certifiedFeed, viewer)
    const items = itemEntries(page.rows)
    expect(items.map((entry) => entry.row.uri)).toEqual([
      certActivity,
      projectCollection,
      plainCollection,
      evaluation,
      measurement,
      update,
    ])
    expect(
      page.rows.map((entry) =>
        entry.type === 'item' ? entry.row.kind : entry.kind,
      ),
    ).toEqual([
      'cert',
      'project-with-cert',
      'collection',
      'evaluation',
      'measurement',
      'update',
      'endorsement',
    ])
    expect(items.map((entry) => entry.row.uri)).not.toContain(pairedActivity)
    expect(page.rows[6]).toEqual({
      type: 'group',
      kind: 'endorsement',
      anchor: 'actor',
      count: 1,
      actors: [{ $type: 'org.hypercerts.view.defs#accountRef', did: author }],
      subjects: [
        { $type: 'org.hypercerts.view.defs#accountRef', did: endorsed },
      ],
      sortAt: '2026-07-21T03:00:00.000000Z',
      from: '2026-07-21T03:00:00.000000Z',
    })

    const [
      certEntry,
      projectEntry,
      collectionEntry,
      evaluationEntry,
      measurementEntry,
      updateEntry,
    ] = items
    expect(certEntry?.row).toEqual({
      uri: certActivity,
      cid,
      actorDid: author,
      kind: 'cert',
      sortAt: '2026-07-21T10:00:00.000000Z',
      createdAt: '2026-07-21T10:00:00Z',
    })
    expect(projectEntry?.row).toEqual({
      uri: projectCollection,
      cid,
      actorDid: author,
      kind: 'project-with-cert',
      sortAt: '2026-07-21T08:00:00.000000Z',
      createdAt: '2026-07-21T08:00:00Z',
      subject: {
        $type: 'org.hypercerts.view.defs#recordRef',
        uri: pairedActivity,
        cid,
      },
    })
    expect(collectionEntry?.row.subject).toBeUndefined()
    expect(collectionEntry?.row.context).toBeUndefined()
    expect(evaluationEntry?.row.subject).toEqual({
      $type: 'org.hypercerts.view.defs#recordRef',
      uri: certActivity,
      cid,
    })
    expect(measurementEntry?.row.context).toEqual({
      $type: 'org.hypercerts.view.defs#recordRef',
      uri: certActivity,
      cid,
    })
    expect(updateEntry?.row.context).toEqual({
      $type: 'org.hypercerts.view.defs#recordRef',
      uri: certActivity,
      cid,
    })

    const filtered = await loadPage(certifiedFeed, viewer, {
      kinds: ['update', 'endorsement'],
    })
    expect(
      filtered.rows.map((entry) =>
        entry.type === 'item' ? entry.row.kind : entry.kind,
      ),
    ).toEqual(['update', 'endorsement'])

    expect(await collectEntries(certifiedFeed, viewer, { limit: 2 })).toEqual(
      page.rows,
    )
    expect(
      JSON.parse(
        Buffer.from(
          (await loadPage(certifiedFeed, viewer, { limit: 2 })).cursor ?? '',
          'base64url',
        ).toString('utf8'),
      ),
    ).toMatchObject({ feedId: CERTIFIED_NETWORK_FEED_ID })
  })

  it('expands evaluator scope when an award references a stale definition CID', async () => {
    const viewer = did()
    const evaluator = did()
    const endorsed = did()
    const definition = await seed(
      evaluator,
      'app.certified.badge.definition',
      { badgeType: 'endorsement' },
      { createdAt: '2026-07-20T00:00:00Z' },
    )
    await seed(
      evaluator,
      'app.certified.badge.award',
      {
        badge: { uri: definition, cid: staleCid },
        subject: { $type: 'app.certified.defs#did', did: endorsed },
      },
      { createdAt: '2026-07-21T03:00:00Z' },
    )
    const endorsedActivity = await seed(
      endorsed,
      'org.hypercerts.claim.activity',
      { title: 'Endorsed activity' },
      { createdAt: '2026-07-21T04:00:00Z' },
    )

    const page = await loadPage(certifiedFeed, viewer, {
      trustedEvaluators: [evaluator],
    })
    expect(page.rows).toHaveLength(1)
    const items = itemEntries(page.rows)
    expect(items.map((entry) => entry.row.uri)).toEqual([endorsedActivity])
  })

  it('pairs a collection with an activity referenced by a stale CID', async () => {
    const viewer = did()
    const author = did()
    await seed(
      viewer,
      'app.certified.graph.follow',
      { subject: author },
      { createdAt: '2026-07-20T00:00:00Z' },
    )
    const activity = await seed(
      author,
      'org.hypercerts.claim.activity',
      { title: 'Edited activity' },
      { createdAt: '2026-07-21T10:00:00Z' },
    )
    const collection = await seed(
      author,
      'org.hypercerts.collection',
      {
        title: 'Project',
        items: [{ itemIdentifier: { uri: activity, cid: staleCid } }],
      },
      { createdAt: '2026-07-21T10:00:10Z' },
    )

    const page = await loadPage(certifiedFeed, viewer)
    expect(page.rows).toEqual([
      {
        type: 'item',
        row: {
          uri: collection,
          cid,
          actorDid: author,
          kind: 'project-with-cert',
          sortAt: '2026-07-21T10:00:10.000000Z',
          createdAt: '2026-07-21T10:00:10Z',
          subject: {
            $type: 'org.hypercerts.view.defs#recordRef',
            uri: activity,
            cid,
          },
        },
      },
    ])
  })

  it('honors an award response whose badgeAward CID is stale', async () => {
    const viewer = did()
    const evaluator = did()
    const subject = did()
    await seed(
      viewer,
      'app.certified.graph.follow',
      { subject: evaluator },
      { createdAt: '2026-07-20T00:00:00Z' },
    )
    const definition = await seed(
      evaluator,
      'app.certified.badge.definition',
      { badgeType: 'endorsement' },
      { createdAt: '2026-07-21T01:00:00Z' },
    )
    const award = await seed(
      evaluator,
      'app.certified.badge.award',
      {
        badge: { uri: definition, cid },
        subject: { $type: 'app.certified.defs#did', did: subject },
      },
      { createdAt: '2026-07-21T02:00:00Z' },
    )
    await seed(
      subject,
      'app.certified.badge.response',
      {
        badgeAward: { uri: award, cid: staleCid },
        response: 'rejected',
      },
      { createdAt: '2026-07-21T03:00:00Z' },
    )
    await seed(
      subject,
      'org.hypercerts.claim.activity',
      { title: 'Excluded activity' },
      { createdAt: '2026-07-21T04:00:00Z' },
    )

    const followed = await loadPage(certifiedFeed, viewer)
    expect(followed.rows).toEqual([])

    const expanded = await loadPage(certifiedFeed, viewer, {
      trustedEvaluators: [evaluator],
    })
    expect(expanded.rows).toEqual([])
  })

  it('ignores awards whose definition strong reference lacks a valid CID', async () => {
    const viewer = did()
    const evaluator = did()
    const endorsed = did()
    await seed(
      viewer,
      'app.certified.graph.follow',
      { subject: evaluator },
      { createdAt: '2026-07-20T00:00:00Z' },
    )
    const definition = await seed(
      evaluator,
      'app.certified.badge.definition',
      { badgeType: 'endorsement' },
      { createdAt: '2026-07-20T01:00:00Z' },
    )
    await seed(
      evaluator,
      'app.certified.badge.award',
      {
        badge: { uri: definition },
        subject: { $type: 'app.certified.defs#did', did: endorsed },
      },
      { createdAt: '2026-07-21T02:00:00Z' },
    )
    await seed(
      evaluator,
      'app.certified.badge.award',
      {
        badge: { uri: definition, cid: '' },
        subject: { $type: 'app.certified.defs#did', did: endorsed },
      },
      { createdAt: '2026-07-21T02:30:00Z' },
    )
    await seed(
      endorsed,
      'org.hypercerts.claim.activity',
      { title: 'Must not enter scope' },
      { createdAt: '2026-07-21T03:00:00Z' },
    )

    const page = await loadPage(certifiedFeed, viewer, {
      trustedEvaluators: [evaluator],
    })
    expect(page.rows).toEqual([])
  })

  it('ignores rejection responses whose badgeAward strong reference lacks a valid CID', async () => {
    const viewer = did()
    const evaluator = did()
    const subject = did()
    await seed(
      viewer,
      'app.certified.graph.follow',
      { subject: evaluator },
      { createdAt: '2026-07-20T00:00:00Z' },
    )
    const definition = await seed(
      evaluator,
      'app.certified.badge.definition',
      { badgeType: 'endorsement' },
      { createdAt: '2026-07-21T01:00:00Z' },
    )
    const award = await seed(
      evaluator,
      'app.certified.badge.award',
      {
        badge: { uri: definition, cid },
        subject: { $type: 'app.certified.defs#did', did: subject },
      },
      { createdAt: '2026-07-21T02:00:00Z' },
    )
    const activity = await seed(
      subject,
      'org.hypercerts.claim.activity',
      { title: 'Still active' },
      { createdAt: '2026-07-21T04:00:00Z' },
    )
    await seed(
      subject,
      'app.certified.badge.response',
      {
        badgeAward: { uri: award },
        response: 'rejected',
      },
      { createdAt: '2026-07-21T05:00:00Z' },
    )
    await seed(
      subject,
      'app.certified.badge.response',
      {
        badgeAward: { uri: award, cid: '' },
        response: 'rejected',
      },
      { createdAt: '2026-07-21T06:00:00Z' },
    )

    const followed = await loadPage(certifiedFeed, viewer)
    expect(followed.rows).toEqual([
      {
        type: 'group',
        kind: 'endorsement',
        anchor: 'actor',
        count: 1,
        actors: [
          { $type: 'org.hypercerts.view.defs#accountRef', did: evaluator },
        ],
        subjects: [
          { $type: 'org.hypercerts.view.defs#accountRef', did: subject },
        ],
        sortAt: '2026-07-21T02:00:00.000000Z',
        from: '2026-07-21T02:00:00.000000Z',
      },
    ])

    const expanded = await loadPage(certifiedFeed, viewer, {
      trustedEvaluators: [evaluator],
    })
    expect(
      expanded.rows.map((entry) =>
        entry.type === 'item' ? entry.row.kind : entry.kind,
      ),
    ).toEqual(['cert', 'endorsement'])
    expect(itemEntries(expanded.rows).map((entry) => entry.row.uri)).toEqual([
      activity,
    ])
  })

  it('does not pair collection items whose strong references lack a valid CID', async () => {
    const viewer = did()
    const author = did()
    await seed(
      viewer,
      'app.certified.graph.follow',
      { subject: author },
      { createdAt: '2026-07-20T00:00:00Z' },
    )
    const missingCidActivity = await seed(
      author,
      'org.hypercerts.claim.activity',
      { title: 'Missing item CID activity' },
      { createdAt: '2026-07-21T10:00:00Z' },
    )
    const emptyCidActivity = await seed(
      author,
      'org.hypercerts.claim.activity',
      { title: 'Empty item CID activity' },
      { createdAt: '2026-07-21T10:00:15Z' },
    )
    const collection = await seed(
      author,
      'org.hypercerts.collection',
      {
        title: 'Collection with invalid item CIDs',
        items: [
          { itemIdentifier: { uri: missingCidActivity } },
          { itemIdentifier: { uri: emptyCidActivity, cid: '' } },
        ],
      },
      { createdAt: '2026-07-21T10:00:20Z' },
    )

    const page = await loadPage(certifiedFeed, viewer)
    expect(page.rows).toHaveLength(3)
    expect(
      page.rows.map((entry) =>
        entry.type === 'item' ? entry.row.kind : entry.kind,
      ),
    ).toEqual(['collection', 'cert', 'cert'])
    expect(itemEntries(page.rows).map((entry) => entry.row.uri)).toEqual([
      collection,
      emptyCidActivity,
      missingCidActivity,
    ])
  })

  it('falls back to indexed_at for sortAt and omits an invalid createdAt', async () => {
    const viewer = did()
    const author = did()
    await seed(viewer, 'app.certified.graph.follow', { subject: author })
    const update = await seed(
      author,
      'org.hypercerts.context.attachment',
      { contentType: 'update' },
      {
        createdAt: 'not-a-date',
        indexedAt: '2026-07-22 12:00:00+00',
      },
    )

    const page = await loadPage(certifiedFeed, viewer)
    expect(page.rows).toEqual([
      {
        type: 'item',
        row: {
          uri: update,
          cid,
          actorDid: author,
          kind: 'update',
          sortAt: '2026-07-22T12:00:00.000000Z',
        },
      },
    ])
  })
})

describe('following-activity view query against Postgres', () => {
  it('selects follows, updates, reposts, contexts, future cutoff, filters, and pagination', async () => {
    const viewer = did()
    const author = did()
    const projectDid = did()
    const stranger = did()
    const targetDid = did()

    await seed(
      viewer,
      'app.certified.graph.follow',
      { subject: author },
      { createdAt: '2026-07-20T00:00:00Z' },
    )
    const projectUri = await seed(
      projectDid,
      'org.hypercerts.collection',
      { type: 'project', title: 'Project', items: [] },
      { key: 'project', createdAt: '2026-07-20T00:00:00Z' },
    )
    await seed(
      viewer,
      'app.certified.graph.entityFollow',
      {
        subject: {
          $type: 'app.certified.defs#recordSubject',
          uri: projectUri,
        },
      },
      { createdAt: '2026-07-19T00:00:00Z' },
    )
    const authorUpdate = await seed(
      author,
      'org.hypercerts.context.attachment',
      { contentType: 'update', title: 'Author update' },
      { createdAt: '2026-07-21T10:00:00Z' },
    )
    const ownUpdate = await seed(
      viewer,
      'org.hypercerts.context.attachment',
      { contentType: 'update' },
      { createdAt: '2026-07-21T09:00:00Z' },
    )
    const targetUpdate = await seed(
      stranger,
      'org.hypercerts.context.attachment',
      {
        contentType: 'update',
        subjects: [{ uri: projectUri, cid }],
      },
      { createdAt: '2026-07-21T08:00:00Z' },
    )
    const repost = await seed(
      author,
      'app.certified.feed.repost',
      { subject: { uri: authorUpdate, cid } },
      { createdAt: '2026-07-21T07:00:00Z' },
    )
    await seed(
      author,
      'app.certified.graph.follow',
      { subject: targetDid },
      { createdAt: '2026-07-21T06:00:00Z' },
    )
    await seed(
      author,
      'app.certified.graph.entityFollow',
      {
        subject: {
          $type: 'app.certified.defs#recordSubject',
          uri: projectUri,
        },
      },
      { createdAt: '2026-07-21T05:00:00Z' },
    )
    const futureUpdate = await seed(
      author,
      'org.hypercerts.context.attachment',
      { contentType: 'update' },
      { createdAt: '2099-01-01T00:00:00Z' },
    )

    const page = await loadPage(followingActivityFeed, viewer)
    const items = itemEntries(page.rows)
    expect(items.map((entry) => entry.row.uri)).toEqual([
      authorUpdate,
      ownUpdate,
      targetUpdate,
      repost,
    ])
    expect(
      page.rows.map((entry) =>
        entry.type === 'item' ? entry.row.kind : entry.kind,
      ),
    ).toEqual([
      'update',
      'update',
      'update',
      'repost',
      'account-follow',
      'project-follow',
      'account-follow',
      'project-follow',
    ])
    expect(items.map((entry) => entry.row.uri)).not.toContain(futureUpdate)
    expect(page.rows.slice(4)).toEqual([
      {
        type: 'group',
        kind: 'account-follow',
        anchor: 'subject',
        count: 1,
        actors: [{ $type: 'org.hypercerts.view.defs#accountRef', did: author }],
        subjects: [
          { $type: 'org.hypercerts.view.defs#accountRef', did: targetDid },
        ],
        sortAt: '2026-07-21T06:00:00.000000Z',
        from: '2026-07-21T06:00:00.000000Z',
      },
      {
        type: 'group',
        kind: 'project-follow',
        anchor: 'subject',
        count: 1,
        actors: [{ $type: 'org.hypercerts.view.defs#accountRef', did: author }],
        subjects: [
          { $type: 'org.hypercerts.view.defs#recordRef', uri: projectUri },
        ],
        sortAt: '2026-07-21T05:00:00.000000Z',
        from: '2026-07-21T05:00:00.000000Z',
      },
      {
        type: 'group',
        kind: 'account-follow',
        anchor: 'subject',
        count: 1,
        actors: [{ $type: 'org.hypercerts.view.defs#accountRef', did: viewer }],
        subjects: [
          { $type: 'org.hypercerts.view.defs#accountRef', did: author },
        ],
        sortAt: '2026-07-20T00:00:00.000000Z',
        from: '2026-07-20T00:00:00.000000Z',
      },
      {
        type: 'group',
        kind: 'project-follow',
        anchor: 'subject',
        count: 1,
        actors: [{ $type: 'org.hypercerts.view.defs#accountRef', did: viewer }],
        subjects: [
          { $type: 'org.hypercerts.view.defs#recordRef', uri: projectUri },
        ],
        sortAt: '2026-07-19T00:00:00.000000Z',
        from: '2026-07-19T00:00:00.000000Z',
      },
    ])

    expect(items[0]?.row).toEqual({
      uri: authorUpdate,
      cid,
      actorDid: author,
      kind: 'update',
      sortAt: '2026-07-21T10:00:00.000000Z',
      createdAt: '2026-07-21T10:00:00Z',
    })
    expect(items[2]?.row.context).toEqual({
      $type: 'org.hypercerts.view.defs#recordRef',
      uri: projectUri,
    })
    expect(items[3]?.row.subject).toEqual({
      $type: 'org.hypercerts.view.defs#recordRef',
      uri: authorUpdate,
      cid,
    })

    const updates = await loadPage(followingActivityFeed, viewer, {
      kinds: ['update'],
    })
    expect(itemEntries(updates.rows).map((entry) => entry.row.uri)).toEqual([
      authorUpdate,
      ownUpdate,
      targetUpdate,
    ])

    const byAuthor = await loadPage(followingActivityFeed, viewer, {
      actorDid: author,
    })
    expect(
      byAuthor.rows.map((entry) =>
        entry.type === 'item' ? entry.row.uri : entry.kind,
      ),
    ).toEqual([authorUpdate, repost, 'account-follow', 'project-follow'])

    expect(
      await collectEntries(followingActivityFeed, viewer, { limit: 3 }),
    ).toEqual(page.rows)
    expect(
      JSON.parse(
        Buffer.from(
          (await loadPage(followingActivityFeed, viewer, { limit: 3 }))
            .cursor ?? '',
          'base64url',
        ).toString('utf8'),
      ),
    ).toMatchObject({ feedId: FOLLOWING_ACTIVITY_FEED_ID })
  })
})
