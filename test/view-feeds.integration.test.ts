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

describe('certified-network scope, ordering and trust rules', () => {
  const follow = (viewer: string, subject: string) =>
    seed(viewer, 'app.certified.graph.follow', { subject })

  const activity = (actor: string, createdAt: string) =>
    seed(actor, 'org.hypercerts.claim.activity', {}, { createdAt })

  const uris = async (
    viewer: string,
    options: PageOptions = {},
  ): Promise<string[]> =>
    itemEntries((await loadPage(certifiedFeed, viewer, options)).rows).map(
      (entry) => entry.row.uri,
    )

  it('takes scope only from valid current follows', async () => {
    const viewer = did()
    const author = did()
    const stranger = did()
    await follow(viewer, author)
    await follow(viewer, 'not-a-did')
    const followed = await activity(author, '2026-07-21T01:00:00Z')
    await activity(stranger, '2026-07-21T02:00:00Z')
    await activity('not-a-did', '2026-07-21T03:00:00Z')

    expect(await uris(viewer)).toEqual([followed])
  })

  it('does not truncate a scope of more than 500 follows', async () => {
    const viewer = did()
    const followed = Array.from({ length: 501 }, did)
    await Promise.all(followed.map((subject) => follow(viewer, subject)))
    const last = await activity(followed[500] ?? '', '2026-07-21T01:00:00Z')

    expect(await uris(viewer)).toEqual([last])
  }, 30_000)

  it('orders by valid createdAt with a finite indexed_at fallback, then URI', async () => {
    const viewer = did()
    const author = did()
    await follow(viewer, author)
    const measurement = (
      key: string,
      createdAt: string | null,
      indexedAt: string | null,
    ) =>
      seed(
        author,
        'org.hypercerts.context.measurement',
        {},
        { key, createdAt, indexedAt },
      )
    const offsetIndexed = await measurement('a', null, '2026-07-21 10:00:00-04')
    const utcIndexed = await measurement('b', null, '2026-07-21 13:30:00+00')
    const fromRecord = await measurement(
      'c',
      '2026-07-21T12:00:00Z',
      '2026-07-21 15:00:00+00',
    )
    const tied = await measurement('d', '2026-07-21T12:00:00Z', null)
    const impossibleDate = await measurement(
      'e',
      '2026-02-31T11:00:00Z',
      '2026-07-21 11:00:00+00',
    )
    const dateOnly = await measurement(
      'f',
      '2026-07-21',
      '2026-07-21 10:00:00+00',
    )
    const malformedJson = await measurement('g', null, '2026-07-21 09:00:00+00')
    await pool.query(
      "UPDATE happyview_records SET record = '{malformed' WHERE uri = $1",
      [malformedJson],
    )
    await measurement('h', null, null)
    await measurement('i', null, 'infinity')
    await measurement('j', null, '-infinity')
    await measurement('k', null, '2999-01-01')

    const expected = [
      offsetIndexed,
      utcIndexed,
      tied,
      fromRecord,
      impossibleDate,
      dateOnly,
      malformedJson,
    ]
    expect(await uris(viewer)).toEqual(expected)
    expect(
      itemEntries(
        await collectEntries(certifiedFeed, viewer, { limit: 3 }),
      ).map((entry) => entry.row.uri),
    ).toEqual(expected)
  })

  it('pairs a project using the indexed_at fallback and admits only update attachments', async () => {
    const viewer = did()
    const author = did()
    await follow(viewer, author)
    const paired = await seed(
      author,
      'org.hypercerts.claim.activity',
      {},
      { createdAt: 'not-a-date', indexedAt: '2026-07-21T11:00:30Z' },
    )
    const project = await seed(
      author,
      'org.hypercerts.collection',
      { items: [{ itemIdentifier: { uri: paired, cid } }] },
      { createdAt: null, indexedAt: '2026-07-21T11:00:00Z' },
    )
    await seed(author, 'org.hypercerts.context.attachment', {
      contentType: 'audit',
    })

    expect(await uris(viewer)).toEqual([project])
    expect(await uris(viewer, { kinds: ['project-with-cert'] })).toEqual([
      project,
    ])
  })

  it('applies trusted organization quality labels', async () => {
    const viewer = did()
    const labeler = did()
    const feed = createCertifiedNetworkFeed(
      {
        database: {
          query: (text: string, values: readonly unknown[] = []) =>
            pool.query<CertifiedNetworkViewQueryRow>(text, [...values]),
        },
      },
      [labeler],
    )
    const expected = new Map<string, string>()
    let hour = 23
    const account = async (
      name: string,
      organizationKey: string | undefined,
    ): Promise<string> => {
      const actor = did()
      await follow(viewer, actor)
      if (organizationKey !== undefined) {
        await seed(
          actor,
          'app.certified.actor.organization',
          {},
          { key: organizationKey },
        )
      }
      expected.set(
        name,
        await activity(actor, `2026-07-21T${String(hour--)}:00:00Z`),
      )
      return actor
    }
    const label = async (
      actor: string,
      val: string,
      {
        src = labeler,
        cts = '2026-07-20 00:00:00+00',
        exp = null as string | null,
      } = {},
    ) => {
      await pool.query(
        'INSERT INTO happyview_labels (src, uri, val, cts, exp) VALUES ($1,$2,$3,$4,$5)',
        [src, actor, val, cts, exp],
      )
    }

    await label(await account('allowed', 'self'), 'high-quality')
    await label(await account('disallowed', 'self'), 'likely-test')
    for (const [name, exp] of [
      ['expired', '2000-01-01 00:00:00+00'],
      ['malformedExpiry', 'not-a-timestamp'],
      ['dateOnlyExpiry', '2999-01-01'],
      ['infiniteExpiry', 'infinity'],
    ] as const) {
      await label(await account(name, 'self'), 'high-quality', { exp })
    }
    for (const [name, cts] of [
      ['infiniteCts', '-infinity'],
      ['dateOnlyCts', '2999-01-01'],
    ] as const) {
      await label(await account(name, 'self'), 'high-quality', { cts })
    }
    await label(await account('untrusted', 'self'), 'high-quality', {
      src: did(),
    })
    const recordLabelled = await account('recordLabel', 'self')
    await label(
      `at://${recordLabelled}/app.certified.actor.organization/self`,
      'high-quality',
    )
    await account('unrated', 'self')
    await account('person', undefined)
    await account('nonSelfOrganization', 'profile')

    const select = async (includeUnrated: boolean): Promise<string[]> => {
      const page = await feed.loadPage({
        viewerDid: viewer,
        params: {
          kinds: [],
          trustedEvaluators: [],
          organizationQuality: { allowed: ['high-quality'], includeUnrated },
        },
        limit: 50,
      })
      return itemEntries(page.rows).map((entry) => entry.row.uri)
    }
    const urisFor = (names: readonly string[]) =>
      names.map((name) => expected.get(name))

    expect(await select(false)).toEqual(
      urisFor(['allowed', 'person', 'nonSelfOrganization']),
    )
    expect(await select(true)).toEqual(
      urisFor([...expected.keys()].filter((name) => name !== 'disallowed')),
    )
  })

  it('admits only account endorsements from allowed issuers that are not rejected', async () => {
    const viewer = did()
    const evaluator = did()
    const other = did()
    await follow(viewer, evaluator)
    const definition = (body: Readonly<Record<string, unknown>> = {}) =>
      seed(evaluator, 'app.certified.badge.definition', {
        badgeType: 'endorsement',
        ...body,
      })
    const open = await definition()
    const restricted = await definition({ allowedIssuers: [other] })
    const malformedIssuers = await definition({
      allowedIssuers: { did: evaluator },
    })
    const award = (badge: string, subject: unknown) =>
      seed(evaluator, 'app.certified.badge.award', {
        badge: { uri: badge, cid },
        subject,
      })
    const account = (subject: string) => ({
      $type: 'app.certified.defs#did',
      did: subject,
    })
    const respond = (
      subject: string,
      awardUri: string,
      response: string,
      indexedAt: string,
      createdAt: string | null = null,
    ) =>
      seed(
        subject,
        'app.certified.badge.response',
        { badgeAward: { uri: awardUri, cid }, response },
        { createdAt, indexedAt },
      )

    // createdAt wins over indexed_at.
    const reaccepted = did()
    const reacceptedAward = await award(open, account(reaccepted))
    await respond(
      reaccepted,
      reacceptedAward,
      'rejected',
      '2026-07-21T06:00:00Z',
      '2026-07-21T04:00:00Z',
    )
    await respond(
      reaccepted,
      reacceptedAward,
      'accepted',
      '2026-07-21T03:30:00Z',
      '2026-07-21T05:00:00Z',
    )
    // Offsets compare as instants, not text.
    const offset = did()
    const offsetAward = await award(open, account(offset))
    await respond(offset, offsetAward, 'rejected', '2026-07-21 13:30:00+00')
    await respond(offset, offsetAward, 'accepted', '2026-07-21 10:00:00-04')

    const excluded = [did(), did(), did()]
    await award(restricted, account(excluded[0] ?? ''))
    await award(malformedIssuers, account(excluded[1] ?? ''))
    await award(open, { $type: 'example.invalid#did', did: excluded[2] })
    await award(open, { uri: open, cid })
    await award(open, account(evaluator))
    await award(open, account('not-a-did'))
    for (const subject of [...excluded, 'not-a-did']) {
      await activity(subject, '2026-07-21T02:00:00Z')
    }
    const expanded = [
      await activity(reaccepted, '2026-07-21T01:00:00Z'),
      await activity(offset, '2026-07-21T00:30:00Z'),
    ]

    const page = await loadPage(certifiedFeed, viewer, {
      trustedEvaluators: [evaluator],
    })

    expect(itemEntries(page.rows).map((entry) => entry.row.uri)).toEqual(
      expanded,
    )
    expect(
      page.rows.flatMap((entry) =>
        entry.type === 'group' && entry.kind === 'endorsement'
          ? (entry.subjects ?? [])
          : [],
      ),
    ).toEqual(
      expect.arrayContaining(
        [reaccepted, offset].map((subject) => ({
          $type: 'org.hypercerts.view.defs#accountRef',
          did: subject,
        })),
      ),
    )
    expect(
      page.rows.reduce(
        (total, entry) => total + (entry.type === 'group' ? entry.count : 0),
        0,
      ),
    ).toBe(2)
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

describe('following-activity query edges against Postgres', () => {
  const follow = (
    actor: string,
    subject: string,
    extra: Readonly<Record<string, unknown>> = {},
    options: { readonly createdAt?: string } = {},
  ) => seed(actor, 'app.certified.graph.follow', { subject, ...extra }, options)
  const entityFollow = (
    actor: string,
    uri: string,
    extra: Readonly<Record<string, unknown>> = {},
    options: { readonly createdAt?: string } = {},
  ) =>
    seed(
      actor,
      'app.certified.graph.entityFollow',
      {
        subject: { $type: 'app.certified.defs#recordSubject', uri },
        ...extra,
      },
      options,
    )
  const update = (
    actor: string,
    body: Readonly<Record<string, unknown>> = {},
    options: {
      readonly createdAt?: string | null
      readonly indexedAt?: string | null
    } = {},
  ) =>
    seed(
      actor,
      'org.hypercerts.context.attachment',
      { contentType: 'update', ...body },
      options,
    )
  const repost = (
    actor: string,
    subject: Readonly<Record<string, unknown>>,
    options: { readonly createdAt?: string } = {},
  ) => seed(actor, 'app.certified.feed.repost', { subject }, options)
  const projectUri = (actor: string, key = 'project') =>
    `at://${actor}/org.hypercerts.collection/${key}`
  const postUri = (actor: string, key = 'post') =>
    `at://${actor}/org.hypercerts.context.attachment/${key}`
  const activityUri = (actor: string, key = 'activity') =>
    `at://${actor}/org.hypercerts.claim.activity/${key}`
  const minutesFromNow = (minutes: number) =>
    new Date(Date.now() + minutes * 60_000).toISOString()

  it('resolves only current project collections and their current listed activities', async () => {
    const viewer = did()
    const author = did()
    const owner = did()
    const stranger = did()
    const other = did()
    const listed = activityUri(owner, 'listed')
    const old = activityUri(owner, 'old')
    const nested = projectUri(other, 'nested')
    const real = await seed(
      owner,
      'org.hypercerts.collection',
      {
        type: 'project',
        title: 'Project',
        items: [{ itemIdentifier: { uri: old, cid } }],
      },
      { key: 'real' },
    )
    const favorites = await seed(
      owner,
      'org.hypercerts.collection',
      { type: 'favorites', items: [] },
      { key: 'favorites' },
    )
    const untyped = await seed(
      owner,
      'org.hypercerts.collection',
      { title: 'Untyped', items: [] },
      { key: 'untyped' },
    )
    const garbled = await seed(
      owner,
      'org.hypercerts.collection',
      { type: 'project', items: [] },
      { key: 'garbled' },
    )
    await pool.query(
      'UPDATE happyview_records SET record = $1 WHERE uri = $2',
      ['{invalid', garbled],
    )
    const missing = projectUri(owner, 'missing')

    for (const uri of [real, favorites, untyped, garbled, missing]) {
      await entityFollow(viewer, uri, {}, { createdAt: '2026-07-20T00:00:00Z' })
    }
    await follow(viewer, author, {}, { createdAt: '2026-07-20T00:00:00Z' })
    await entityFollow(author, real, {}, { createdAt: '2026-07-21T01:00:00Z' })
    const portfolio = await seed(
      owner,
      'org.hypercerts.collection',
      { type: 'portfolio' },
      { key: 'portfolio' },
    )
    await entityFollow(
      author,
      portfolio,
      {},
      { createdAt: '2026-07-21T02:00:00Z' },
    )
    await entityFollow(
      author,
      projectUri(owner, 'never-stored'),
      {},
      { createdAt: '2026-07-21T03:00:00Z' },
    )
    await entityFollow(
      stranger,
      real,
      {},
      { createdAt: '2026-07-21T04:00:00Z' },
    )

    await pool.query(
      'UPDATE happyview_records SET record = $1 WHERE uri = $2',
      [
        JSON.stringify({
          $type: 'org.hypercerts.collection',
          type: 'project',
          title: 'Project',
          createdAt: '2026-07-21T10:00:00Z',
          items: [
            { itemIdentifier: { uri: listed, cid } },
            { itemIdentifier: { uri: nested, cid } },
            { itemIdentifier: { uri: 'not-a-uri', cid } },
          ],
        }),
        real,
      ],
    )

    const ownAboutProject = await update(
      owner,
      { subjects: [{ uri: real, cid }] },
      { createdAt: '2026-07-21T10:00:00Z' },
    )
    const authorAboutListed = await update(
      author,
      { subjects: [{ uri: listed, cid }] },
      { createdAt: '2026-07-21T10:01:00Z' },
    )
    const strangerAboutListed = await update(
      stranger,
      { subjects: [{ uri: listed, cid }] },
      { createdAt: '2026-07-21T10:02:00Z' },
    )
    for (const uri of [old, nested, favorites, 'not-a-uri']) {
      await update(
        stranger,
        { subjects: [{ uri, cid }] },
        { createdAt: '2026-07-21T10:03:00Z' },
      )
    }
    await update(
      stranger,
      { subjects: [{ uri: listed, cid }] },
      { createdAt: '2099-01-01T00:00:00Z' },
    )

    const projectFollows = await loadPage(followingActivityFeed, viewer, {
      kinds: ['project-follow'],
      limit: 50,
    })
    const projectGroups = projectFollows.rows.filter(
      (entry) => entry.type === 'group',
    )
    expect(projectGroups.reduce((total, entry) => total + entry.count, 0)).toBe(
      3,
    )
    for (const group of projectGroups) {
      expect(group.subjects).toEqual([
        {
          $type: 'org.hypercerts.view.defs#recordRef',
          uri: real,
        },
      ])
    }

    const updates = await loadPage(followingActivityFeed, viewer, {
      kinds: ['update'],
      limit: 50,
    })
    expect(
      itemEntries(updates.rows)
        .map((entry) => entry.row.uri)
        .sort(),
    ).toEqual([ownAboutProject, authorAboutListed, strangerAboutListed].sort())
    const actorFiltered = await loadPage(followingActivityFeed, viewer, {
      kinds: ['update'],
      actorDid: stranger,
      limit: 50,
    })
    expect(
      itemEntries(actorFiltered.rows).map((entry) => entry.row.uri),
    ).toEqual([strangerAboutListed])
  })

  it('keeps only direct follows and drops mediated, mismatched, and overlong targets', async () => {
    const viewer = did()
    const author = did()
    const stranger = did()
    const target = did()
    const projectOwner = did()
    const project = await seed(
      projectOwner,
      'org.hypercerts.collection',
      { type: 'project' },
      { key: 'project', createdAt: '2026-07-21T10:00:00Z' },
    )
    const projectUrl = projectUri(projectOwner)

    await follow(viewer, author, {}, { createdAt: '2026-07-21T10:00:00Z' })
    await follow(
      author,
      target,
      { via: null },
      { createdAt: '2026-07-21T10:01:00Z' },
    )
    await follow(stranger, author, {}, { createdAt: '2026-07-21T10:02:00Z' })
    await follow(
      author,
      did(),
      { via: { uri: projectUrl, cid } },
      { createdAt: '2026-07-21T10:03:00Z' },
    )
    await follow(
      author,
      `did:web:${'a'.repeat(2041)}`,
      {},
      { createdAt: '2026-07-21T10:04:00Z' },
    )
    await seed(
      author,
      'app.certified.graph.follow',
      { $type: 'app.certified.graph.entityFollow', subject: did() },
      { createdAt: '2026-07-21T10:05:00Z' },
    )

    await entityFollow(
      viewer,
      projectUrl,
      { via: null },
      { createdAt: '2026-07-21T10:06:00Z' },
    )
    await entityFollow(
      author,
      projectUrl,
      {},
      { createdAt: '2026-07-21T10:07:00Z' },
    )
    await entityFollow(
      author,
      projectUrl,
      { via: { uri: projectUrl, cid } },
      { createdAt: '2026-07-21T10:08:00Z' },
    )
    await entityFollow(
      author,
      projectUri(projectOwner, 'missing'),
      {},
      { createdAt: '2026-07-21T10:09:00Z' },
    )
    await seed(
      author,
      'app.certified.graph.entityFollow',
      {
        $type: 'app.certified.graph.follow',
        subject: {
          $type: 'app.certified.defs#recordSubject',
          uri: projectUrl,
        },
      },
      { createdAt: '2026-07-21T10:10:00Z' },
    )
    await seed(
      author,
      'app.certified.graph.entityFollow',
      {
        subject: { $type: 'app.future#entity', uri: projectUrl },
      },
      { createdAt: '2026-07-21T10:11:00Z' },
    )

    const accountGroups = (
      await loadPage(followingActivityFeed, viewer, {
        kinds: ['account-follow'],
        limit: 50,
      })
    ).rows.filter((entry) => entry.type === 'group')
    expect(accountGroups.reduce((total, entry) => total + entry.count, 0)).toBe(
      3,
    )
    const accountSubjectCount = (subjectDid: string): number =>
      accountGroups
        .filter(
          (group) =>
            group.subjects?.some(
              (ref) =>
                ref.$type === 'org.hypercerts.view.defs#accountRef' &&
                ref.did === subjectDid,
            ) === true,
        )
        .reduce((total, group) => total + group.count, 0)
    expect(accountSubjectCount(author)).toBe(2)
    expect(accountSubjectCount(target)).toBe(1)

    const projectFollows = await loadPage(followingActivityFeed, viewer, {
      kinds: ['project-follow'],
      limit: 50,
    })
    expect(projectFollows.rows).toHaveLength(1)
    expect(projectFollows.rows[0]).toMatchObject({
      type: 'group',
      kind: 'project-follow',
      anchor: 'subject',
      count: 2,
      subjects: [
        {
          $type: 'org.hypercerts.view.defs#recordRef',
          uri: project,
        },
      ],
    })
  })

  it('returns only followed-account reposts with output-safe post targets', async () => {
    const viewer = did()
    const author = did()
    const stranger = did()
    await follow(viewer, author)
    const validUri = postUri(stranger)
    const valid = await repost(author, { uri: validUri, cid })
    const longestKey = await repost(author, {
      uri: postUri(stranger, 'k'.repeat(512)),
      cid,
    })
    const longestAuthority = await repost(author, {
      uri: postUri(`did:web:${'a'.repeat(2040)}`),
      cid,
    })
    await repost(author, { uri: postUri(stranger, '..'), cid })
    await repost(author, { uri: postUri(stranger, '.'), cid })
    await repost(author, { uri: postUri(stranger, 'k'.repeat(513)), cid })
    await repost(author, {
      uri: postUri(`did:web:${'a'.repeat(2041)}`),
      cid,
    })
    await repost(author, {
      uri: `at://${stranger}/org.hypercerts.collection/project`,
      cid,
    })
    await repost(author, { uri: validUri })
    await repost(author, { uri: validUri, cid: '' })
    await repost(stranger, { uri: postUri(viewer), cid })
    await repost(viewer, { uri: validUri, cid })

    const page = await loadPage(followingActivityFeed, viewer, {
      kinds: ['repost'],
      limit: 50,
    })
    const items = itemEntries(page.rows)
    expect(items.map((entry) => entry.row.uri).sort()).toEqual(
      [valid, longestKey, longestAuthority].sort(),
    )
    expect(items.find((entry) => entry.row.uri === valid)?.row.subject).toEqual(
      {
        $type: 'org.hypercerts.view.defs#recordRef',
        uri: validUri,
        cid,
      },
    )
  })

  it('pages tied instants and falls back to indexed_at for malformed timestamps or JSON', async () => {
    const viewer = did()
    const author = did()
    await follow(viewer, author)
    const valid = await update(author, {
      createdAt: '2026-10-14T14:00:00.123456+02:00',
    })
    const tie = await update(author, {
      createdAt: '2026-10-14T12:00:00.123456Z',
    })
    const fallback = await update(
      author,
      { createdAt: 'invalid' },
      { indexedAt: '2026-10-14 11:00:00+00' },
    )
    const impossible = await update(
      author,
      { createdAt: '2026-13-45T12:00:00Z' },
      { indexedAt: '2026-10-14 10:00:00+00' },
    )
    for (const indexedAt of ['infinity', '2026-10-14', 'invalid', null]) {
      await update(
        author,
        { createdAt: '2026-10-14T12:00:00-00:00' },
        { indexedAt },
      )
    }
    const malformed = await update(author)
    await pool.query(
      'UPDATE happyview_records SET record = $1 WHERE uri = $2',
      ['{invalid', malformed],
    )
    await seed(
      author,
      'org.hypercerts.context.attachment',
      {
        $type: 'org.hypercerts.context.other',
        contentType: 'update',
      },
      { createdAt: '2026-10-14T15:00:00Z' },
    )

    const expected = [...[valid, tie].sort().reverse(), fallback, impossible]
    const seen = itemEntries(
      await collectEntries(followingActivityFeed, viewer, {
        kinds: ['update'],
        limit: 1,
      }),
    )
    expect(seen.map((entry) => entry.row.uri)).toEqual(expected)
    expect(seen[0]?.row.sortAt).toBe('2026-10-14T12:00:00.123456Z')
  })

  it('bounds effective timestamps and hides future-dated items instead of re-dating them', async () => {
    const viewer = did()
    const author = did()
    await follow(viewer, author)
    const earlyOffset = await update(
      author,
      { createdAt: '0001-01-01T00:00:00+05:00' },
      { indexedAt: '2026-10-14 11:00:00+00' },
    )
    await update(
      author,
      { createdAt: '0001-01-01T00:00:00+05:00' },
      { indexedAt: '0001-01-01 00:00:00+05' },
    )
    const edgeMin = [
      await update(author, { createdAt: '0001-01-01T00:00:00Z' }),
      await update(author, { createdAt: '0001-01-01T00:00:00Z' }),
    ]
      .sort()
      .reverse()
    const withinSkewCreatedAt = minutesFromNow(4)
    const withinSkew = await update(author, {
      createdAt: withinSkewCreatedAt,
    })
    await update(author, { createdAt: minutesFromNow(10) })
    await update(
      author,
      { createdAt: '9999-12-31T23:59:59-01:00' },
      { indexedAt: '2026-10-14 12:00:00+00' },
    )
    await update(
      author,
      { createdAt: 'invalid' },
      { indexedAt: '2099-06-01 00:00:00+00' },
    )

    const seen = itemEntries(
      await collectEntries(followingActivityFeed, viewer, {
        kinds: ['update'],
        limit: 1,
      }),
    )
    expect(seen.map((entry) => entry.row.uri)).toEqual([
      withinSkew,
      earlyOffset,
      ...edgeMin,
    ])
    expect(seen[0]?.row.sortAt).toBe(
      withinSkewCreatedAt.replace(/\.(\d{3})Z$/, '.$1000Z'),
    )
    expect(seen.slice(1).map((entry) => entry.row.sortAt)).toEqual([
      '2026-10-14T11:00:00.000000Z',
      '0001-01-01T00:00:00.000000Z',
      '0001-01-01T00:00:00.000000Z',
    ])
  })

  it('keeps a viewer with no follows to their own updates', async () => {
    const viewer = did()
    const stranger = did()
    const own = await update(viewer)
    await update(stranger)
    await follow(stranger, viewer)
    await repost(stranger, { uri: postUri(viewer), cid })

    const page = await loadPage(followingActivityFeed, viewer, { limit: 50 })
    expect(itemEntries(page.rows).map((entry) => entry.row.uri)).toEqual([own])
    expect(
      (
        await loadPage(followingActivityFeed, viewer, {
          kinds: ['repost'],
          limit: 50,
        })
      ).rows,
    ).toEqual([])
    expect(
      (
        await loadPage(followingActivityFeed, viewer, {
          kinds: ['project-follow'],
          limit: 50,
        })
      ).rows,
    ).toEqual([])
  })

  it('does not truncate a following graph of more than 500 accounts', async () => {
    const viewer = did()
    const authors = Array.from({ length: 501 }, did)
    await Promise.all(
      authors.map((author) =>
        follow(viewer, author, {}, { createdAt: '2026-07-20T00:00:00Z' }),
      ),
    )
    const selectedAuthor = authors[500]
    if (selectedAuthor === undefined) throw new Error('Missing author')
    const selected = await update(
      selectedAuthor,
      {},
      { createdAt: '2026-07-21T01:00:00Z' },
    )
    const page = await loadPage(followingActivityFeed, viewer, {
      kinds: ['update'],
      limit: 50,
    })
    expect(itemEntries(page.rows).map((entry) => entry.row.uri)).toEqual([
      selected,
    ])
  }, 30_000)
})
