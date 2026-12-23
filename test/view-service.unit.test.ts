import type { QueryResultRow } from 'pg'
import { describe, expect, it, vi } from 'vitest'

import { FeedError, FeedErrorCode } from '../src/feed/errors.js'
import { $output as skeletonOutput } from '../src/lexicons/org/hypercerts/view/getFeedSkeleton.js'
import { buildItemView } from '../src/views/item-view.js'
import type { ViewSqlQueryExecutor } from '../src/views/sql-feed.js'
import type {
  NormalizedViewParams,
  ResolvedViewFeedRequest,
  ViewFeedConfig,
  ViewFeedRow,
} from '../src/views/types.js'
import { ViewFeedSkeletonService } from '../src/views/service.js'
import {
  CERTIFIED_NETWORK_FEED_ID,
  CERTIFIED_NETWORK_GROUPING,
  CERTIFIED_NETWORK_KINDS,
  CERTIFIED_NETWORK_PARAMS_TYPE,
  createCertifiedNetworkFeed,
  type CertifiedNetworkViewParams,
  type CertifiedNetworkViewQueryRow,
} from '../views/certified-network/config.js'

const viewerDid = 'did:plc:ar7c4by46qjdydhdevvrndac'
const actorDid = 'did:plc:ewvi7nxzyoun6zhxrhs64oiz'
const targetUri = `at://${actorDid}/org.hypercerts.claim.activity/target`
const updateUri = `at://${actorDid}/org.hypercerts.context.attachment/3kpn`
const cid = 'bafyreia3tbsfxe3cc75xrxyyn6qc42oupi73fxiox76prlyi5bpx7hr72u'
const otherCid = 'bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm'
const sortValue = '2026-07-21T10:00:00.000000Z'
const createdAt = '2026-07-21T10:00:00.000Z'

const emptyParams: NormalizedViewParams = {
  kinds: [],
}
const certifiedParams: CertifiedNetworkViewParams = {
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

const resolvedFor = (
  loadPage: ViewFeedConfig['loadPage'],
): ResolvedViewFeedRequest => {
  const feed: ViewFeedConfig = {
    id: CERTIFIED_NETWORK_FEED_ID,
    description: 'Test feed',
    requiresViewer: true,
    paramsType: CERTIFIED_NETWORK_PARAMS_TYPE,
    acceptedParams: [],
    supportedKinds: ['cert'],
    defaultLimit: 20,
    maxLimit: 50,
    recordViews: {
      shared: [
        'recordViewBasic',
        'activityRecordView',
        'collectionRecordView',
        'updateRecordView',
      ],
      custom: [],
    },
    parseParams: () => emptyParams,
    loadPage,
  }
  return {
    feed,
    request: { viewerDid, params: emptyParams, limit: 2 },
  }
}

describe('item view projection', () => {
  it('maps refs and optional fields without raw source data', () => {
    const row: ViewFeedRow = {
      uri: updateUri,
      cid,
      actorDid,
      kind: 'update',
      sortAt: sortValue,
      createdAt,
      subject: {
        $type: 'org.hypercerts.view.defs#recordRef',
        uri: targetUri,
        cid: otherCid,
      },
      context: {
        $type: 'org.hypercerts.view.defs#accountRef',
        did: viewerDid,
      },
    }

    expect(buildItemView(row)).toEqual({
      $type: 'org.hypercerts.view.defs#itemView',
      uri: updateUri,
      cid,
      kind: 'update',
      actor: {
        $type: 'org.hypercerts.view.defs#accountRef',
        did: actorDid,
      },
      subject: {
        $type: 'org.hypercerts.view.defs#recordRef',
        uri: targetUri,
        cid: otherCid,
      },
      context: {
        $type: 'org.hypercerts.view.defs#accountRef',
        did: viewerDid,
      },
      sortAt: sortValue,
      createdAt,
    })
  })

  it('omits absent optional fields', () => {
    expect(
      buildItemView({
        uri: targetUri,
        actorDid,
        kind: 'cert',
        sortAt: sortValue,
      }),
    ).toEqual({
      $type: 'org.hypercerts.view.defs#itemView',
      uri: targetUri,
      kind: 'cert',
      actor: {
        $type: 'org.hypercerts.view.defs#accountRef',
        did: actorDid,
      },
      sortAt: sortValue,
    })
  })
})

describe('ViewFeedSkeletonService', () => {
  it('selects one page, maps every row, and validates the skeleton output', async () => {
    const loadPage = vi.fn<ViewFeedConfig['loadPage']>(() =>
      Promise.resolve({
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
          {
            type: 'item',
            row: {
              uri: updateUri,
              actorDid: viewerDid,
              kind: 'update',
              sortAt: sortValue,
              context: {
                $type: 'org.hypercerts.view.defs#recordRef',
                uri: targetUri,
                cid: otherCid,
              },
            },
          },
        ],
        cursor: 'page-cursor',
      }),
    )
    const resolved = resolvedFor(loadPage)
    const output = await new ViewFeedSkeletonService().getFeedSkeleton(resolved)

    expect(loadPage).toHaveBeenCalledTimes(1)
    expect(loadPage).toHaveBeenCalledWith(resolved.request)
    expect(output).toEqual({
      feed: [
        {
          $type: 'org.hypercerts.view.defs#itemView',
          uri: targetUri,
          cid,
          kind: 'cert',
          actor: {
            $type: 'org.hypercerts.view.defs#accountRef',
            did: actorDid,
          },
          sortAt: sortValue,
          createdAt,
        },
        {
          $type: 'org.hypercerts.view.defs#itemView',
          uri: updateUri,
          kind: 'update',
          actor: {
            $type: 'org.hypercerts.view.defs#accountRef',
            did: viewerDid,
          },
          context: {
            $type: 'org.hypercerts.view.defs#recordRef',
            uri: targetUri,
            cid: otherCid,
          },
          sortAt: sortValue,
        },
      ],
      cursor: 'page-cursor',
    })
    expect('actors' in output).toBe(false)
    expect('records' in output).toBe(false)
    expect(() => skeletonOutput.schema.parse(output)).not.toThrow()
  })

  it('returns an empty validated page without a cursor', async () => {
    const resolved = resolvedFor(() => Promise.resolve({ rows: [] }))
    const output = await new ViewFeedSkeletonService().getFeedSkeleton(resolved)

    expect(output).toEqual({ feed: [] })
    expect(() => skeletonOutput.schema.parse(output)).not.toThrow()
  })
})

describe('grouped view row projection and pagination', () => {
  it('projects anchored group entries into exact groupView shapes', async () => {
    const subjectOne = 'did:plc:subject01'
    const subjectTwo = 'did:plc:subject02'
    const projectUri =
      'at://did:plc:project01/org.hypercerts.collection/project01'
    const groupSortAt = '2026-07-21T10:05:00.000000Z'
    const groupFrom = '2026-07-21T10:01:00.000000Z'
    const resolved = resolvedFor(() =>
      Promise.resolve({
        rows: [
          {
            type: 'group',
            kind: 'endorsement',
            anchor: 'actor',
            count: 3,
            actors: [
              {
                $type: 'org.hypercerts.view.defs#accountRef',
                did: actorDid,
              },
            ],
            subjects: [
              {
                $type: 'org.hypercerts.view.defs#accountRef',
                did: subjectOne,
              },
              {
                $type: 'org.hypercerts.view.defs#accountRef',
                did: subjectTwo,
              },
            ],
            sortAt: groupSortAt,
            from: groupFrom,
          },
          {
            type: 'group',
            kind: 'project-follow',
            anchor: 'subject',
            count: 2,
            actors: [
              {
                $type: 'org.hypercerts.view.defs#accountRef',
                did: actorDid,
              },
            ],
            subjects: [
              {
                $type: 'org.hypercerts.view.defs#recordRef',
                uri: projectUri,
              },
            ],
            sortAt: groupSortAt,
            from: groupFrom,
          },
          {
            type: 'group',
            kind: 'endorsement',
            anchor: 'actor',
            count: 1,
            actors: [
              {
                $type: 'org.hypercerts.view.defs#accountRef',
                did: actorDid,
              },
            ],
            sortAt: groupSortAt,
            from: groupSortAt,
          },
        ],
      }),
    )

    const output = await new ViewFeedSkeletonService().getFeedSkeleton(resolved)

    expect(output).toEqual({
      feed: [
        {
          $type: 'org.hypercerts.view.defs#groupView',
          kind: 'endorsement',
          count: 3,
          anchor: 'actor',
          actors: [
            {
              ref: {
                $type: 'org.hypercerts.view.defs#accountRef',
                did: actorDid,
              },
            },
          ],
          subjects: [
            {
              ref: {
                $type: 'org.hypercerts.view.defs#accountRef',
                did: subjectOne,
              },
            },
            {
              ref: {
                $type: 'org.hypercerts.view.defs#accountRef',
                did: subjectTwo,
              },
            },
          ],
          from: groupFrom,
          sortAt: groupSortAt,
        },
        {
          $type: 'org.hypercerts.view.defs#groupView',
          kind: 'project-follow',
          count: 2,
          anchor: 'subject',
          actors: [
            {
              ref: {
                $type: 'org.hypercerts.view.defs#accountRef',
                did: actorDid,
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
          from: groupFrom,
          sortAt: groupSortAt,
        },
        {
          $type: 'org.hypercerts.view.defs#groupView',
          kind: 'endorsement',
          count: 1,
          anchor: 'actor',
          actors: [
            {
              ref: {
                $type: 'org.hypercerts.view.defs#accountRef',
                did: actorDid,
              },
            },
          ],
          from: groupSortAt,
          sortAt: groupSortAt,
        },
      ],
    })
    expect(output.feed[2]).not.toHaveProperty('subjects')
    expect(() => skeletonOutput.schema.parse(output)).not.toThrow()
  })

  it('paginates a grouped row with a cursor on its oldest underlying item', async () => {
    const subjectDids = [
      'did:plc:subject01',
      'did:plc:subject02',
      'did:plc:subject03',
    ]
    const endorsementRows = subjectDids.map((did, index) =>
      certifiedRow({
        uri: `at://${actorDid}/app.certified.badge.award/${String(index)}`,
        kind: 'endorsement',
        subject_did: did,
        sort_value: `2026-07-21T10:0${String(3 - index)}:00.000000Z`,
      }),
    )
    const certRow = certifiedRow({
      uri: `at://${actorDid}/org.hypercerts.claim.activity/cert`,
      kind: 'cert',
      sort_value: '2026-07-21T09:00:00.000000Z',
    })
    const database = new FakeViewQueryExecutor<CertifiedNetworkViewQueryRow>([
      [...endorsementRows, certRow],
      [certRow],
    ])
    const feed = createCertifiedNetworkFeed({ database }, [])

    const firstPage = await feed.loadPage({
      viewerDid,
      params: certifiedParams,
      limit: 1,
    })
    expect(firstPage.rows).toEqual([
      {
        type: 'group',
        kind: 'endorsement',
        anchor: 'actor',
        count: 3,
        actors: [
          {
            $type: 'org.hypercerts.view.defs#accountRef',
            did: actorDid,
          },
        ],
        subjects: subjectDids.map((did) => ({
          $type: 'org.hypercerts.view.defs#accountRef',
          did,
        })),
        sortAt: '2026-07-21T10:03:00.000000Z',
        from: '2026-07-21T10:01:00.000000Z',
      },
    ])
    expect(database.calls[0]?.values[9]).toBe(2000)
    if (firstPage.cursor === undefined) throw new Error('Expected a cursor')
    expect(
      JSON.parse(Buffer.from(firstPage.cursor, 'base64url').toString('utf8')),
    ).toEqual({
      version: 1,
      feedId: CERTIFIED_NETWORK_FEED_ID,
      value: {
        value: '2026-07-21T10:01:00.000000Z',
        uri: endorsementRows[2]?.uri,
      },
    })

    const secondPage = await feed.loadPage({
      viewerDid,
      params: certifiedParams,
      limit: 1,
      cursor: firstPage.cursor,
    })
    expect(database.calls[1]?.values.slice(7, 10)).toEqual([
      '2026-07-21T10:01:00.000000Z',
      endorsementRows[2]?.uri,
      2000,
    ])
    expect(secondPage).toEqual({
      rows: [
        {
          type: 'item',
          row: {
            uri: certRow.uri,
            cid,
            actorDid,
            kind: 'cert',
            sortAt: '2026-07-21T09:00:00.000000Z',
            createdAt,
          },
        },
      ],
    })
  })

  it('uses the scan budget bind and rejects a query returning more rows than budgeted', async () => {
    expect(CERTIFIED_NETWORK_KINDS).toContain('endorsement')
    const rows = Array.from({ length: 4 }, (_, index) =>
      certifiedRow({
        uri: `at://${actorDid}/org.hypercerts.claim.activity/${String(index)}`,
      }),
    )
    const database = new FakeViewQueryExecutor<CertifiedNetworkViewQueryRow>([
      rows,
    ])
    const feed = createCertifiedNetworkFeed({ database }, [], {
      ...CERTIFIED_NETWORK_GROUPING,
      maxGroupSize: 2,
      maxScanRows: 3,
    })

    await expect(
      feed.loadPage({ viewerDid, params: certifiedParams, limit: 1 }),
    ).rejects.toThrow('returned 4 rows after requesting at most 3')
    expect(database.calls[0]?.values[9]).toBe(3)
  })
})

describe('view feed-scoped cursors', () => {
  it('returns a valid second page using the cursor position values', async () => {
    const database = new FakeViewQueryExecutor<CertifiedNetworkViewQueryRow>([
      [
        certifiedRow({ uri: `${targetUri}-1`, sort_value: sortValue }),
        certifiedRow({
          uri: `${targetUri}-2`,
          sort_value: '2026-07-21T09:00:00.000000Z',
        }),
        certifiedRow({
          uri: `${targetUri}-3`,
          sort_value: '2026-07-21T08:00:00.000000Z',
        }),
      ],
      [
        certifiedRow({
          uri: `${targetUri}-4`,
          sort_value: '2026-07-21T07:00:00.000000Z',
        }),
      ],
    ])
    const feed = createCertifiedNetworkFeed({ database }, [])

    const first = await feed.loadPage({
      viewerDid,
      params: certifiedParams,
      limit: 2,
    })
    expect(
      first.rows.map((entry) =>
        entry.type === 'item' ? entry.row.uri : entry.kind,
      ),
    ).toEqual([`${targetUri}-1`, `${targetUri}-2`])
    expect(first.cursor).toBeDefined()
    expect(
      JSON.parse(Buffer.from(first.cursor ?? '', 'base64url').toString('utf8')),
    ).toMatchObject({ feedId: CERTIFIED_NETWORK_FEED_ID })

    const second = await feed.loadPage({
      viewerDid,
      params: certifiedParams,
      limit: 2,
      ...(first.cursor === undefined ? {} : { cursor: first.cursor }),
    })

    expect(second).toEqual({
      rows: [
        {
          type: 'item',
          row: {
            uri: `${targetUri}-4`,
            cid,
            actorDid,
            kind: 'cert',
            sortAt: '2026-07-21T07:00:00.000000Z',
            createdAt,
          },
        },
      ],
    })
    expect(database.calls[1]?.values.slice(7, 10)).toEqual([
      '2026-07-21T09:00:00.000000Z',
      `${targetUri}-2`,
      2000,
    ])
  })

  it.each([
    ['malformed base64url', 'not base64url!'],
    [
      'interim feed cursor',
      Buffer.from(
        JSON.stringify({
          version: 1,
          feedId: 'certified.network',
          value: { value: sortValue, uri: targetUri },
        }),
      ).toString('base64url'),
    ],
    [
      'legacy flat cursor',
      Buffer.from(
        JSON.stringify({
          version: 1,
          feedId: 'hypercerts',
          sortAt: sortValue,
          uri: targetUri,
        }),
      ).toString('base64url'),
    ],
    [
      'other-feed cursor',
      Buffer.from(
        JSON.stringify({
          version: 1,
          feedId: 'following-activity',
          value: { value: sortValue, uri: targetUri },
        }),
      ).toString('base64url'),
    ],
  ])('rejects %s with InvalidCursor 400', async (_label, cursor) => {
    const database = new FakeViewQueryExecutor<CertifiedNetworkViewQueryRow>()
    const feed = createCertifiedNetworkFeed({ database }, [])

    let error: unknown
    try {
      await feed.loadPage({
        viewerDid,
        params: certifiedParams,
        limit: 2,
        cursor,
      })
    } catch (cause) {
      error = cause
    }

    expect(error).toBeInstanceOf(FeedError)
    if (!(error instanceof FeedError)) throw new Error('Expected FeedError')
    expect(error).toMatchObject({
      code: FeedErrorCode.InvalidCursor,
      status: 400,
    })
    expect(database.calls).toHaveLength(0)
  })
})
