import type { QueryResultRow } from 'pg'
import { describe, expect, it } from 'vitest'

import { encodeCursor, timestampUriCursor } from '../src/feed/cursor.js'
import { FEED_COLLECTIONS } from '../src/feed/types.js'
import type { ViewSqlQueryExecutor } from '../src/views/sql-feed.js'
import type { NormalizedViewParams, ViewFeedRow } from '../src/views/types.js'
import {
  CERTIFIED_NETWORK_FEED_ID,
  CERTIFIED_NETWORK_GROUPING,
  CERTIFIED_NETWORK_KINDS,
  CERTIFIED_NETWORK_PARAMS_TYPE,
  createCertifiedNetworkFeed,
  mapCertifiedNetworkViewRow,
  type CertifiedNetworkViewQueryRow,
} from '../views/certified-network/config.js'
import {
  MAEARTH_FOLLOWING_FEED_ID,
  MAEARTH_FOLLOWING_KINDS,
  MAEARTH_FOLLOWING_PARAMS_TYPE,
  createMaearthFollowingFeed,
  mapMaearthFollowingViewRow,
  type MaearthFollowingViewQueryRow,
} from '../views/maearth-following/config.js'

const viewerDid = 'did:plc:ar7c4by46qjdydhdevvrndac'
const actorDid = 'did:plc:ewvi7nxzyoun6zhxrhs64oiz'
const evaluatorDid = 'did:plc:ragtjsm2j2vknwkz3zp4oxrd'
const trustedLabeler = 'did:plc:ragtjsm2j2vknwkz3zp4oxrd'
const targetDid = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb'
const cid = 'bafyreia3tbsfxe3cc75xrxyyn6qc42oupi73fxiox76prlyi5bpx7hr72u'
const otherCid = 'bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm'
const targetUri = `at://${actorDid}/org.hypercerts.claim.activity/target`
const updateUri = `at://${actorDid}/org.hypercerts.context.attachment/3kpn`
const sortValue = '2026-07-21T10:00:00.000000Z'
const createdAt = '2026-07-21T10:00:00.000Z'

const emptyParams: NormalizedViewParams = {
  kinds: [],
  trustedEvaluators: [],
}

class FakeViewQueryExecutor<
  Row extends QueryResultRow,
> implements ViewSqlQueryExecutor<Row> {
  readonly calls: {
    readonly text: string
    readonly values: readonly unknown[]
  }[] = []

  constructor(private readonly responses: readonly (readonly Row[])[] = []) {}

  query(
    text: string,
    values: readonly unknown[] = [],
  ): Promise<{ readonly rows: readonly Row[] }> {
    this.calls.push({ text, values })
    return Promise.resolve({
      rows: this.responses[this.calls.length - 1] ?? [],
    })
  }
}

const certifiedRow = (
  overrides: Partial<CertifiedNetworkViewQueryRow> = {},
): CertifiedNetworkViewQueryRow => ({
  uri: targetUri,
  cid,
  actor_did: actorDid,
  kind: 'cert',
  sort_value: sortValue,
  created_at: createdAt,
  subject_did: null,
  subject_uri: null,
  subject_cid: null,
  context_uri: null,
  context_cid: null,
  ...overrides,
})

const maearthRow = (
  overrides: Partial<MaearthFollowingViewQueryRow> = {},
): MaearthFollowingViewQueryRow => ({
  uri: updateUri,
  cid,
  actor_did: actorDid,
  kind: 'update',
  sort_value: sortValue,
  created_at: createdAt,
  reposted_post_uri: null,
  repost_subject_cid: null,
  followed_project_uri: null,
  followed_did: null,
  context_uri: null,
  ...overrides,
})

describe('certified.network feed config', () => {
  it('declares metadata, grouping, record views, and binds the SQL contract', async () => {
    const database = new FakeViewQueryExecutor<CertifiedNetworkViewQueryRow>([
      [certifiedRow()],
    ])
    const feed = createCertifiedNetworkFeed({ database }, [trustedLabeler])

    expect(feed.id).toBe(CERTIFIED_NETWORK_FEED_ID)
    expect(feed.paramsType).toBe(CERTIFIED_NETWORK_PARAMS_TYPE)
    expect(feed.requiresViewer).toBe(true)
    expect(feed.supportedKinds).toEqual(CERTIFIED_NETWORK_KINDS)
    expect(feed.acceptedParams.map((param) => param.name)).toEqual([
      'kinds',
      'trustedEvaluators',
      'organizationQuality',
    ])
    expect(feed.defaultLimit).toBe(20)
    expect(feed.maxLimit).toBe(50)
    expect(feed.grouping).toEqual({
      window: 'hour',
      rules: [{ kind: 'endorsement', anchor: 'actor' }],
    })
    expect(feed.recordViews).toEqual({
      shared: [
        'recordViewBasic',
        'activityView',
        'collectionView',
        'updateView',
      ],
      custom: [],
    })

    const page = await feed.loadPage({
      viewerDid,
      params: {
        kinds: ['endorsement'],
        trustedEvaluators: [evaluatorDid],
        organizationQuality: {
          allowed: ['high-quality'],
          includeUnrated: true,
        },
      },
      limit: 2,
    })

    expect(page).toEqual({
      rows: [
        {
          type: 'item',
          row: {
            uri: targetUri,
            cid,
            actorDid,
            kind: 'cert',
            sortAt: sortValue,
            createdAt,
          },
        },
      ],
    })
    expect(database.calls).toHaveLength(1)
    expect(database.calls[0]?.values).toEqual([
      viewerDid,
      [evaluatorDid],
      true,
      ['high-quality'],
      true,
      [trustedLabeler],
      ['endorsement'],
      null,
      null,
      2000,
      FEED_COLLECTIONS,
    ])
    const sql = database.calls[0]?.text ?? ''
    expect(sql).toContain("THEN 'project-with-cert'")
    expect(sql).toContain("THEN 'endorsement'")
    expect(sql).not.toContain('cert.create')
    expect(sql).not.toContain('endorsement.award')
    expect(sql).not.toContain('selected_source')
    expect(sql).toContain('LIMIT $10::integer')
  })

  it('binds absent organization quality as disabled', async () => {
    const database = new FakeViewQueryExecutor<CertifiedNetworkViewQueryRow>([
      [certifiedRow()],
    ])
    const feed = createCertifiedNetworkFeed({ database }, [trustedLabeler])

    await feed.loadPage({
      viewerDid,
      params: emptyParams,
      limit: 5,
    })

    expect(database.calls[0]?.values).toEqual([
      viewerDid,
      [],
      false,
      [],
      false,
      [trustedLabeler],
      [],
      null,
      null,
      2000,
      FEED_COLLECTIONS,
    ])
  })

  it('maps public kinds to account and record subject/context refs', () => {
    const base: ViewFeedRow = {
      uri: targetUri,
      cid,
      actorDid,
      kind: 'cert',
      sortAt: sortValue,
      createdAt,
    }

    expect(mapCertifiedNetworkViewRow(certifiedRow())).toEqual(base)
    expect(
      mapCertifiedNetworkViewRow(
        certifiedRow({
          kind: 'collection',
          subject_did: viewerDid,
          subject_uri: targetUri,
        }),
      ),
    ).toEqual({ ...base, kind: 'collection' })
    expect(
      mapCertifiedNetworkViewRow(
        certifiedRow({ kind: 'endorsement', subject_did: viewerDid }),
      ),
    ).toEqual({
      ...base,
      kind: 'endorsement',
      subject: {
        $type: 'org.hypercerts.view.defs#accountRef',
        did: viewerDid,
      },
    })
    expect(
      mapCertifiedNetworkViewRow(
        certifiedRow({
          kind: 'evaluation',
          subject_uri: targetUri,
          subject_cid: otherCid,
        }),
      ),
    ).toEqual({
      ...base,
      kind: 'evaluation',
      subject: {
        $type: 'org.hypercerts.view.defs#recordRef',
        uri: targetUri,
        cid: otherCid,
      },
    })
    expect(
      mapCertifiedNetworkViewRow(
        certifiedRow({
          kind: 'project-with-cert',
          subject_uri: targetUri,
          subject_cid: otherCid,
        }),
      ),
    ).toEqual({
      ...base,
      kind: 'project-with-cert',
      subject: {
        $type: 'org.hypercerts.view.defs#recordRef',
        uri: targetUri,
        cid: otherCid,
      },
    })
    for (const kind of ['update', 'measurement'] as const) {
      expect(
        mapCertifiedNetworkViewRow(
          certifiedRow({
            kind,
            context_uri: targetUri,
            context_cid: otherCid,
          }),
        ),
      ).toEqual({
        ...base,
        kind,
        context: {
          $type: 'org.hypercerts.view.defs#recordRef',
          uri: targetUri,
          cid: otherCid,
        },
      })
    }
  })

  it('omits malformed optional fields per field and rejects incomplete metadata', () => {
    expect(
      mapCertifiedNetworkViewRow(
        certifiedRow({
          kind: 'evaluation',
          cid: 'not-a-cid',
          created_at: 'not-a-datetime',
          subject_uri: 'not-an-at-uri',
          subject_cid: 'not-a-cid',
        }),
      ),
    ).toEqual({
      uri: targetUri,
      actorDid,
      kind: 'evaluation',
      sortAt: sortValue,
    })
    expect(
      mapCertifiedNetworkViewRow(
        certifiedRow({
          kind: 'endorsement',
          subject_did: 'not-a-did',
        }),
      ),
    ).toEqual({
      uri: targetUri,
      cid,
      actorDid,
      kind: 'endorsement',
      sortAt: sortValue,
      createdAt,
    })

    for (const patch of [
      { uri: null },
      { actor_did: null },
      { kind: null },
      { kind: 'post' },
      { sort_value: null },
    ] satisfies Partial<CertifiedNetworkViewQueryRow>[]) {
      expect(() => mapCertifiedNetworkViewRow(certifiedRow(patch))).toThrow(
        'metadata invariant failed',
      )
    }
  })

  it('paginates with the scan budget, emits a feed-scoped cursor, and decodes its position', async () => {
    const first = certifiedRow({ uri: `${targetUri}-b`, cid })
    const second = certifiedRow({
      uri: `${targetUri}-a`,
      cid,
      sort_value: '2026-07-21T09:00:00.000000Z',
    })
    const database = new FakeViewQueryExecutor<CertifiedNetworkViewQueryRow>([
      [first, second],
      [second],
    ])
    const feed = createCertifiedNetworkFeed({ database }, [])

    const firstPage = await feed.loadPage({
      viewerDid,
      params: emptyParams,
      limit: 1,
    })
    expect(firstPage.rows).toHaveLength(1)
    expect(firstPage.rows[0]).toMatchObject({
      type: 'item',
      row: { uri: first.uri },
    })
    if (firstPage.cursor === undefined) throw new Error('Expected a cursor')
    expect(
      JSON.parse(Buffer.from(firstPage.cursor, 'base64url').toString('utf8')),
    ).toEqual({
      version: 1,
      feedId: CERTIFIED_NETWORK_FEED_ID,
      value: { value: sortValue, uri: first.uri },
    })

    const secondPage = await feed.loadPage({
      viewerDid,
      params: emptyParams,
      limit: 1,
      cursor: firstPage.cursor,
    })
    expect(secondPage).toEqual({
      rows: [
        {
          type: 'item',
          row: {
            uri: second.uri,
            cid,
            actorDid,
            kind: 'cert',
            sortAt: second.sort_value,
            createdAt,
          },
        },
      ],
    })
    expect(database.calls[1]?.values[7]).toBe(sortValue)
    expect(database.calls[1]?.values[8]).toBe(first.uri)
  })

  it('rejects cursors from another feed and rows beyond the SQL limit', async () => {
    const database = new FakeViewQueryExecutor<CertifiedNetworkViewQueryRow>([
      [certifiedRow()],
    ])
    const feed = createCertifiedNetworkFeed({ database }, [])
    const wrongCursor = encodeCursor(
      MAEARTH_FOLLOWING_FEED_ID,
      { uri: targetUri, sortValue },
      timestampUriCursor,
    )

    await expect(
      feed.loadPage({
        viewerDid,
        params: emptyParams,
        limit: 1,
        cursor: wrongCursor,
      }),
    ).rejects.toMatchObject({ code: 'InvalidCursor' })
    expect(database.calls).toEqual([])

    const overflowing = createCertifiedNetworkFeed(
      {
        database: new FakeViewQueryExecutor<CertifiedNetworkViewQueryRow>([
          [
            certifiedRow({ uri: `${targetUri}-1` }),
            certifiedRow({ uri: `${targetUri}-2` }),
            certifiedRow({ uri: `${targetUri}-3` }),
          ],
        ]),
      },
      [],
      {
        ...CERTIFIED_NETWORK_GROUPING,
        maxGroupSize: 2,
        maxScanRows: 2,
      },
    )
    await expect(
      overflowing.loadPage({ viewerDid, params: emptyParams, limit: 1 }),
    ).rejects.toThrow('returned 3 rows after requesting at most 2')
  })
})

describe('maearth.following feed config', () => {
  it('declares metadata, grouping, custom record view, and binds the SQL contract', async () => {
    const database = new FakeViewQueryExecutor<MaearthFollowingViewQueryRow>([
      [maearthRow()],
    ])
    const feed = createMaearthFollowingFeed({ database })

    expect(feed.id).toBe(MAEARTH_FOLLOWING_FEED_ID)
    expect(feed.paramsType).toBe(MAEARTH_FOLLOWING_PARAMS_TYPE)
    expect(feed.requiresViewer).toBe(true)
    expect(feed.supportedKinds).toEqual(MAEARTH_FOLLOWING_KINDS)
    expect(feed.acceptedParams.map((param) => param.name)).toEqual([
      'kinds',
      'actorDid',
    ])
    expect(feed.defaultLimit).toBe(20)
    expect(feed.maxLimit).toBe(50)
    expect(feed.grouping).toEqual({
      window: 'hour',
      rules: [
        { kind: 'project-follow', anchor: 'subject' },
        { kind: 'account-follow', anchor: 'subject' },
      ],
    })
    expect(feed.recordViews).toEqual({
      shared: ['recordViewBasic', 'updateView'],
      custom: ['org.hypercerts.view.maearth#engagementView'],
    })

    const page = await feed.loadPage({
      viewerDid,
      params: {
        kinds: ['update'],
        actorDid: viewerDid,
        trustedEvaluators: [],
      },
      limit: 5,
    })

    expect(page).toEqual({
      rows: [
        {
          type: 'item',
          row: {
            uri: updateUri,
            cid,
            actorDid,
            kind: 'update',
            sortAt: sortValue,
            createdAt,
          },
        },
      ],
    })
    expect(database.calls).toHaveLength(1)
    expect(database.calls[0]?.values).toEqual([
      viewerDid,
      viewerDid,
      ['update'],
      null,
      null,
      2000,
    ])
    const sql = database.calls[0]?.text ?? ''
    expect(sql).toContain("THEN 'project-follow'")
    expect(sql).toContain("THEN 'account-follow'")
    expect(sql).toContain('latest_visible_at')
    expect(sql).toContain('effective_at <= patterns.latest_visible_at')
    expect(sql).not.toContain('projectFollow')
    expect(sql).not.toContain('accountFollow')
  })

  it('maps follow, repost, and update refs per kind', () => {
    const base: ViewFeedRow = {
      uri: updateUri,
      cid,
      actorDid,
      kind: 'update',
      sortAt: sortValue,
      createdAt,
    }

    expect(mapMaearthFollowingViewRow(maearthRow())).toEqual(base)
    expect(
      mapMaearthFollowingViewRow(
        maearthRow({
          kind: 'repost',
          reposted_post_uri: targetUri,
          repost_subject_cid: otherCid,
        }),
      ),
    ).toEqual({
      ...base,
      kind: 'repost',
      subject: {
        $type: 'org.hypercerts.view.defs#recordRef',
        uri: targetUri,
        cid: otherCid,
      },
    })
    expect(
      mapMaearthFollowingViewRow(
        maearthRow({
          kind: 'project-follow',
          followed_project_uri: targetUri,
        }),
      ),
    ).toEqual({
      ...base,
      kind: 'project-follow',
      subject: {
        $type: 'org.hypercerts.view.defs#recordRef',
        uri: targetUri,
      },
    })
    expect(
      mapMaearthFollowingViewRow(
        maearthRow({
          kind: 'account-follow',
          followed_did: targetDid,
        }),
      ),
    ).toEqual({
      ...base,
      kind: 'account-follow',
      subject: {
        $type: 'org.hypercerts.view.defs#accountRef',
        did: targetDid,
      },
    })
    expect(
      mapMaearthFollowingViewRow(
        maearthRow({
          context_uri: targetUri,
        }),
      ),
    ).toEqual({
      ...base,
      context: {
        $type: 'org.hypercerts.view.defs#recordRef',
        uri: targetUri,
      },
    })
  })

  it('omits malformed optional fields and rejects incomplete metadata', () => {
    expect(
      mapMaearthFollowingViewRow(
        maearthRow({
          kind: 'repost',
          cid: 'not-a-cid',
          created_at: 'not-a-datetime',
          reposted_post_uri: targetUri,
          repost_subject_cid: 'not-a-cid',
        }),
      ),
    ).toEqual({
      uri: updateUri,
      actorDid,
      kind: 'repost',
      sortAt: sortValue,
      subject: {
        $type: 'org.hypercerts.view.defs#recordRef',
        uri: targetUri,
      },
    })

    for (const patch of [
      { uri: null },
      { actor_did: null },
      { kind: null },
      { kind: 'post' },
      { sort_value: null },
    ] satisfies Partial<MaearthFollowingViewQueryRow>[]) {
      expect(() => mapMaearthFollowingViewRow(maearthRow(patch))).toThrow(
        'metadata invariant failed',
      )
    }
  })

  it('scopes cursors to maearth.following and binds decoded positions', async () => {
    const first = maearthRow({ uri: `${updateUri}-b` })
    const second = maearthRow({
      uri: `${updateUri}-a`,
      sort_value: '2026-07-21T09:00:00.000000Z',
    })
    const database = new FakeViewQueryExecutor<MaearthFollowingViewQueryRow>([
      [first, second],
      [second],
    ])
    const feed = createMaearthFollowingFeed({ database })

    const firstPage = await feed.loadPage({
      viewerDid,
      params: emptyParams,
      limit: 1,
    })
    if (firstPage.cursor === undefined) throw new Error('Expected a cursor')
    expect(
      JSON.parse(Buffer.from(firstPage.cursor, 'base64url').toString('utf8')),
    ).toEqual({
      version: 1,
      feedId: MAEARTH_FOLLOWING_FEED_ID,
      value: { value: sortValue, uri: first.uri },
    })

    const secondPage = await feed.loadPage({
      viewerDid,
      params: emptyParams,
      limit: 1,
      cursor: firstPage.cursor,
    })
    expect(secondPage.rows[0]).toMatchObject({
      type: 'item',
      row: { uri: second.uri },
    })
    expect(secondPage.cursor).toBeUndefined()
    expect(database.calls[1]?.values).toEqual([
      viewerDid,
      null,
      [],
      sortValue,
      first.uri,
      2000,
    ])

    const wrongCursor = encodeCursor(
      CERTIFIED_NETWORK_FEED_ID,
      { uri: targetUri, sortValue },
      timestampUriCursor,
    )
    await expect(
      feed.loadPage({
        viewerDid,
        params: emptyParams,
        limit: 1,
        cursor: wrongCursor,
      }),
    ).rejects.toMatchObject({ code: 'InvalidCursor' })
  })
})
