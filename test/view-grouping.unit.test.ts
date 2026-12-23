import type { AtUriString, CidString, DidString } from '@atproto/lex'
import { describe, expect, it } from 'vitest'

import {
  DEFAULT_MAX_GROUP_REFS,
  DEFAULT_MAX_GROUP_SIZE,
  DEFAULT_MAX_SCAN_ROWS,
  groupViewFeedRows,
  resolveViewGroupingLimits,
  viewGroupingBucket,
  viewPartyRefKey,
} from '../src/views/grouping.js'
import type {
  ViewFeedEntry,
  ViewFeedGroupEntry,
  ViewFeedRow,
  ViewGroupingConfig,
  ViewPartyRef,
} from '../src/views/types.js'

const actorDid = 'did:plc:actor01'
const viewerDid = 'did:plc:viewer01'
const subjectDid = 'did:plc:subject01'
const projectUri = 'at://did:plc:project01/org.hypercerts.collection/project01'
const recordCid = 'bafyreia3tbsfxe3cc75xrxyyn6qc42oupi73fxiox76prlyi5bpx7hr72u'
const otherCid = 'bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm'

const account = (did: DidString): ViewPartyRef => ({
  $type: 'org.hypercerts.view.defs#accountRef',
  did,
})
const record = (uri: AtUriString, cid?: CidString): ViewPartyRef => ({
  $type: 'org.hypercerts.view.defs#recordRef',
  uri,
  ...(cid === undefined ? {} : { cid }),
})

const row = (
  overrides: Partial<ViewFeedRow> & Pick<ViewFeedRow, 'uri'>,
): ViewFeedRow => ({
  actorDid,
  kind: 'endorsement',
  sortAt: '2026-07-21T10:00:00.000000Z',
  ...overrides,
})

const actorGrouping: ViewGroupingConfig = {
  window: 'hour',
  rules: [{ kind: 'endorsement', anchor: 'actor' }],
}

const subjectGrouping: ViewGroupingConfig = {
  window: 'hour',
  rules: [
    { kind: 'project-follow', anchor: 'subject' },
    { kind: 'account-follow', anchor: 'subject' },
  ],
}

const groupEntries = (
  entries: readonly ViewFeedEntry[],
): readonly ViewFeedGroupEntry[] =>
  entries.filter((entry): entry is ViewFeedGroupEntry => entry.type === 'group')

const itemUris = (entries: readonly ViewFeedEntry[]): string[] =>
  entries.flatMap((entry) => (entry.type === 'item' ? [entry.row.uri] : []))

describe('grouping configuration and keys', () => {
  it('resolves documented default limits and rejects an unclosable scan budget', () => {
    expect(resolveViewGroupingLimits(actorGrouping)).toEqual({
      maxGroupSize: DEFAULT_MAX_GROUP_SIZE,
      maxRefs: DEFAULT_MAX_GROUP_REFS,
      maxScanRows: DEFAULT_MAX_SCAN_ROWS,
    })
    expect(DEFAULT_MAX_GROUP_SIZE).toBe(200)
    expect(DEFAULT_MAX_GROUP_REFS).toBe(10)
    expect(DEFAULT_MAX_SCAN_ROWS).toBe(2000)

    expect(
      resolveViewGroupingLimits({
        ...actorGrouping,
        maxGroupSize: 8,
        maxScanRows: 10,
        maxRefs: 3,
      }),
    ).toMatchObject({ maxGroupSize: 8, maxScanRows: 10, maxRefs: 3 })

    expect(() =>
      resolveViewGroupingLimits({
        ...actorGrouping,
        maxGroupSize: 11,
        maxScanRows: 10,
      }),
    ).toThrow('cannot exceed maxScanRows')
    expect(() =>
      resolveViewGroupingLimits({ ...actorGrouping, maxRefs: 0 }),
    ).toThrow('positive integer')
  })

  it('uses ref kind plus DID or URI as ref identity and ignores CID', () => {
    expect(viewPartyRefKey(account(subjectDid))).toBe(`account:${subjectDid}`)
    expect(viewPartyRefKey(record(projectUri, recordCid))).toBe(
      `record:${projectUri}`,
    )
    expect(viewPartyRefKey(record(projectUri, recordCid))).toBe(
      viewPartyRefKey(record(projectUri, otherCid)),
    )
    expect(viewPartyRefKey(record(projectUri))).not.toBe(
      viewPartyRefKey(account(subjectDid)),
    )
  })

  it('buckets sort timestamps into UTC hours, including offset inputs', () => {
    expect(viewGroupingBucket('2026-07-21T10:59:59.999999Z', 'hour')).toBe(
      '2026-07-21T10',
    )
    expect(viewGroupingBucket('2026-07-21T10:30:00+05:30', 'hour')).toBe(
      '2026-07-21T05',
    )
    expect(() => viewGroupingBucket('not-a-date', 'hour')).toThrow(
      'invalid sortAt timestamp',
    )
  })
})

describe('pure grouped row emission', () => {
  it('emits a forward subject-anchored group with one shared subject and capped varying actors', () => {
    const rows = Array.from({ length: 12 }, (_, index) =>
      row({
        uri: `at://did:plc:actor${String(index + 1).padStart(2, '0')}/app.certified.graph.entityFollow/${String(index)}`,
        actorDid: `did:plc:actor${String(index + 1).padStart(2, '0')}`,
        kind: 'project-follow',
        subject: record(projectUri),
        sortAt: `2026-07-21T10:${String(59 - index).padStart(2, '0')}:00.000000Z`,
      }),
    )

    const result = groupViewFeedRows({
      rows,
      endOfStream: true,
      limit: 10,
      grouping: subjectGrouping,
    })

    expect(result.nextPosition).toBeUndefined()
    expect(result.entries).toEqual([
      {
        type: 'group',
        kind: 'project-follow',
        anchor: 'subject',
        count: 12,
        actors: rows.slice(0, 10).map((entry) => account(entry.actorDid)),
        subjects: [record(projectUri)],
        sortAt: '2026-07-21T10:59:00.000000Z',
        from: '2026-07-21T10:48:00.000000Z',
      },
    ])
    const group = groupEntries(result.entries)[0]
    expect(group?.actors).toHaveLength(10)
    expect(group?.subjects).toEqual([record(projectUri)])
    expect(group?.count).toBe(12)
  })

  it('emits a reverse actor-anchored group with one shared actor and capped varying subjects newest first', () => {
    const rows = Array.from({ length: 13 }, (_, index) =>
      row({
        uri: `at://did:plc:actor01/app.certified.badge.award/${String(index)}`,
        kind: 'endorsement',
        subject: account(
          `did:plc:subject${String(index + 1).padStart(2, '0')}`,
        ),
        sortAt: `2026-07-21T10:${String(59 - index).padStart(2, '0')}:00.000000Z`,
      }),
    )

    const result = groupViewFeedRows({
      rows,
      endOfStream: true,
      limit: 10,
      grouping: actorGrouping,
    })

    expect(result.entries).toEqual([
      {
        type: 'group',
        kind: 'endorsement',
        anchor: 'actor',
        count: 13,
        actors: [account(actorDid)],
        subjects: rows.slice(0, 10).map((entry) => entry.subject),
        sortAt: '2026-07-21T10:59:00.000000Z',
        from: '2026-07-21T10:47:00.000000Z',
      },
    ])
    const group = groupEntries(result.entries)[0]
    expect(group?.subjects).toHaveLength(10)
    expect(group?.subjects?.map(viewPartyRefKey)).toEqual(
      rows
        .slice(0, 10)
        .map((entry) => viewPartyRefKey(entry.subject ?? account(subjectDid))),
    )
  })

  it('names the configured anchor when both arrays hold a single ref and omits absent subjects', () => {
    const singleSubjectGroup = groupViewFeedRows({
      rows: [
        row({
          uri: `at://${actorDid}/app.certified.badge.award/1`,
          subject: account(subjectDid),
        }),
      ],
      endOfStream: true,
      limit: 5,
      grouping: actorGrouping,
    })
    expect(singleSubjectGroup.entries).toEqual([
      {
        type: 'group',
        kind: 'endorsement',
        anchor: 'actor',
        count: 1,
        actors: [account(actorDid)],
        subjects: [account(subjectDid)],
        sortAt: '2026-07-21T10:00:00.000000Z',
        from: '2026-07-21T10:00:00.000000Z',
      },
    ])

    const singleActorGroup = groupViewFeedRows({
      rows: [
        row({
          uri: `at://${actorDid}/app.certified.badge.award/2`,
          kind: 'endorsement',
          subject: account(subjectDid),
        }),
      ],
      endOfStream: true,
      limit: 5,
      grouping: {
        window: 'hour',
        rules: [{ kind: 'endorsement', anchor: 'subject' }],
      },
    })
    expect(singleActorGroup.entries).toMatchObject([
      {
        type: 'group',
        kind: 'endorsement',
        anchor: 'subject',
        count: 1,
        actors: [account(actorDid)],
        subjects: [account(subjectDid)],
      },
    ])

    const noSubjectRows = [
      row({ uri: `at://${actorDid}/app.certified.badge.award/3` }),
      row({ uri: `at://${actorDid}/app.certified.badge.award/4` }),
    ]
    const actorWithoutSubjects = groupViewFeedRows({
      rows: noSubjectRows,
      endOfStream: true,
      limit: 5,
      grouping: actorGrouping,
    })
    expect(actorWithoutSubjects.entries).toEqual([
      {
        type: 'group',
        kind: 'endorsement',
        anchor: 'actor',
        count: 2,
        actors: [account(actorDid)],
        sortAt: '2026-07-21T10:00:00.000000Z',
        from: '2026-07-21T10:00:00.000000Z',
      },
    ])
    expect(groupEntries(actorWithoutSubjects.entries)[0]).not.toHaveProperty(
      'subjects',
    )
  })

  it('deduplicates repeated refs by kind and DID/URI and keeps the newest ref CID', () => {
    const rows = [
      row({
        uri: `at://${actorDid}/app.certified.badge.award/1`,
        subject: record(projectUri, recordCid),
        sortAt: '2026-07-21T10:03:00.000000Z',
      }),
      row({
        uri: `at://${actorDid}/app.certified.badge.award/2`,
        subject: record(projectUri, otherCid),
        sortAt: '2026-07-21T10:02:00.000000Z',
      }),
      row({
        uri: `at://${actorDid}/app.certified.badge.award/3`,
        subject: account(subjectDid),
        sortAt: '2026-07-21T10:01:00.000000Z',
      }),
      row({
        uri: `at://${actorDid}/app.certified.badge.award/4`,
        subject: record(projectUri, otherCid),
        sortAt: '2026-07-21T10:00:00.000000Z',
      }),
    ]

    const result = groupViewFeedRows({
      rows,
      endOfStream: true,
      limit: 5,
      grouping: actorGrouping,
    })

    expect(result.entries).toEqual([
      {
        type: 'group',
        kind: 'endorsement',
        anchor: 'actor',
        count: 4,
        actors: [account(actorDid)],
        subjects: [record(projectUri, recordCid), account(subjectDid)],
        sortAt: '2026-07-21T10:03:00.000000Z',
        from: '2026-07-21T10:00:00.000000Z',
      },
    ])
  })

  it('honors a raised or lowered ref cap and keeps count exact', () => {
    const rows = Array.from({ length: 6 }, (_, index) =>
      row({
        uri: `at://${actorDid}/app.certified.badge.award/${String(index)}`,
        subject: account(`did:plc:subject${String(index)}`),
        sortAt: `2026-07-21T10:0${String(5 - index)}:00.000000Z`,
      }),
    )
    const result = groupViewFeedRows({
      rows,
      endOfStream: true,
      limit: 5,
      grouping: { ...actorGrouping, maxRefs: 2 },
    })
    expect(groupEntries(result.entries)[0]).toMatchObject({
      count: 6,
      subjects: [account('did:plc:subject0'), account('did:plc:subject1')],
    })
  })

  it('splits same kind and anchor across UTC hour buckets in stream order', () => {
    const rows = [
      row({
        uri: `at://${actorDid}/app.certified.badge.award/1`,
        subject: account('did:plc:subject01'),
        sortAt: '2026-07-21T11:20:00.000000Z',
      }),
      row({
        uri: `at://${actorDid}/app.certified.badge.award/2`,
        subject: account('did:plc:subject02'),
        sortAt: '2026-07-21T11:05:00.000000Z',
      }),
      row({
        uri: `at://${actorDid}/app.certified.badge.award/3`,
        subject: account('did:plc:subject03'),
        sortAt: '2026-07-21T10:55:00.000000Z',
      }),
      row({
        uri: `at://${actorDid}/app.certified.badge.award/4`,
        subject: account('did:plc:subject04'),
        sortAt: '2026-07-21T10:10:00.000000Z',
      }),
    ]
    const result = groupViewFeedRows({
      rows,
      endOfStream: true,
      limit: 5,
      grouping: actorGrouping,
    })
    expect(groupEntries(result.entries)).toEqual([
      {
        type: 'group',
        kind: 'endorsement',
        anchor: 'actor',
        count: 2,
        actors: [account(actorDid)],
        subjects: [account('did:plc:subject01'), account('did:plc:subject02')],
        sortAt: '2026-07-21T11:20:00.000000Z',
        from: '2026-07-21T11:05:00.000000Z',
      },
      {
        type: 'group',
        kind: 'endorsement',
        anchor: 'actor',
        count: 2,
        actors: [account(actorDid)],
        subjects: [account('did:plc:subject03'), account('did:plc:subject04')],
        sortAt: '2026-07-21T10:55:00.000000Z',
        from: '2026-07-21T10:10:00.000000Z',
      },
    ])
  })

  it('closes runs on key changes and starts a new group when the same key returns later', () => {
    const rows = [
      row({
        uri: `at://${actorDid}/app.certified.badge.award/1`,
        subject: account('did:plc:subject01'),
        sortAt: '2026-07-21T10:04:00.000000Z',
      }),
      row({
        uri: `at://${actorDid}/org.hypercerts.claim.activity/cert`,
        kind: 'cert',
        sortAt: '2026-07-21T10:03:00.000000Z',
      }),
      row({
        uri: `at://${actorDid}/app.certified.badge.award/2`,
        subject: account('did:plc:subject01'),
        sortAt: '2026-07-21T10:02:00.000000Z',
      }),
      row({
        uri: `at://${actorDid}/app.certified.badge.award/3`,
        subject: account('did:plc:subject01'),
        sortAt: '2026-07-21T09:59:00.000000Z',
      }),
    ]
    const result = groupViewFeedRows({
      rows,
      endOfStream: true,
      limit: 5,
      grouping: actorGrouping,
    })
    expect(result.entries.map((entry) => entry.type)).toEqual([
      'group',
      'item',
      'group',
      'group',
    ])
    expect(itemUris(result.entries)).toEqual([
      `at://${actorDid}/org.hypercerts.claim.activity/cert`,
    ])
    expect(groupEntries(result.entries).map((group) => group.count)).toEqual([
      1, 1, 1,
    ])
  })

  it('leaves ungrouped kinds as item entries and subject-anchored items without subjects as items', () => {
    const result = groupViewFeedRows({
      rows: [
        row({
          uri: `at://${actorDid}/app.certified.badge.award/1`,
          kind: 'endorsement',
        }),
        row({
          uri: `at://${viewerDid}/org.hypercerts.context.attachment/update`,
          actorDid: viewerDid,
          kind: 'update',
        }),
        row({
          uri: `at://${actorDid}/app.certified.graph.entityFollow/1`,
          actorDid: actorDid,
          kind: 'project-follow',
        }),
        row({
          uri: `at://${actorDid}/app.certified.graph.entityFollow/2`,
          subject: record(projectUri),
          kind: 'project-follow',
          sortAt: '2026-07-21T09:00:00.000000Z',
        }),
      ],
      endOfStream: true,
      limit: 10,
      grouping: subjectGrouping,
    })

    expect(result.entries.map((entry) => entry.type)).toEqual([
      'item',
      'item',
      'item',
      'group',
    ])
    expect(itemUris(result.entries)).toEqual([
      `at://${actorDid}/app.certified.badge.award/1`,
      `at://${viewerDid}/org.hypercerts.context.attachment/update`,
      `at://${actorDid}/app.certified.graph.entityFollow/1`,
    ])
    expect(groupEntries(result.entries)[0]).toMatchObject({
      kind: 'project-follow',
      anchor: 'subject',
      count: 1,
      subjects: [record(projectUri)],
    })
  })

  it('handles empty input and emits a one-item group when a single row is grouped', () => {
    expect(
      groupViewFeedRows({
        rows: [],
        endOfStream: true,
        limit: 5,
        grouping: actorGrouping,
      }),
    ).toEqual({ entries: [] })

    const one = groupViewFeedRows({
      rows: [row({ uri: `at://${actorDid}/app.certified.badge.award/1` })],
      endOfStream: true,
      limit: 1,
      grouping: actorGrouping,
    })
    expect(one).toEqual({
      entries: [
        {
          type: 'group',
          kind: 'endorsement',
          anchor: 'actor',
          count: 1,
          actors: [account(actorDid)],
          sortAt: '2026-07-21T10:00:00.000000Z',
          from: '2026-07-21T10:00:00.000000Z',
        },
      ],
    })
  })
})

describe('group limits, page boundaries, and cursor positions', () => {
  it('splits runs at max group size and keeps cursors on each last underlying item', () => {
    const rows = Array.from({ length: 5 }, (_, index) =>
      row({
        uri: `at://${actorDid}/app.certified.badge.award/${String(index)}`,
        subject: account(`did:plc:subject${String(index)}`),
        sortAt: `2026-07-21T10:0${String(4 - index)}:00.000000Z`,
      }),
    )
    const grouping = { ...actorGrouping, maxGroupSize: 2, maxScanRows: 10 }
    const pageOne = groupViewFeedRows({
      rows,
      endOfStream: true,
      limit: 2,
      grouping,
    })
    expect(groupEntries(pageOne.entries).map((group) => group.count)).toEqual([
      2, 2,
    ])
    expect(pageOne.nextPosition).toEqual({
      sortAt: rows[3]?.sortAt,
      uri: rows[3]?.uri,
    })

    const consumedThrough = rows.findIndex(
      (entry) => entry.uri === pageOne.nextPosition?.uri,
    )
    const pageTwo = groupViewFeedRows({
      rows: rows.slice(consumedThrough + 1),
      endOfStream: true,
      limit: 2,
      grouping,
    })
    expect(groupEntries(pageTwo.entries)).toMatchObject([
      {
        count: 1,
        sortAt: rows[4]?.sortAt,
        from: rows[4]?.sortAt,
      },
    ])
    expect(pageTwo.nextPosition).toBeUndefined()
  })

  it('completes a trailing group past the page limit and resumes after its oldest item', () => {
    const rows = [
      row({
        uri: `at://${actorDid}/app.certified.badge.award/1`,
        subject: account('did:plc:subject01'),
        sortAt: '2026-07-21T10:04:00.000000Z',
      }),
      row({
        uri: `at://${actorDid}/app.certified.badge.award/2`,
        subject: account('did:plc:subject02'),
        sortAt: '2026-07-21T10:03:00.000000Z',
      }),
      row({
        uri: `at://${actorDid}/app.certified.badge.award/3`,
        subject: account('did:plc:subject03'),
        sortAt: '2026-07-21T10:02:00.000000Z',
      }),
      row({
        uri: `at://${actorDid}/org.hypercerts.claim.activity/next`,
        kind: 'cert',
        sortAt: '2026-07-21T09:59:00.000000Z',
      }),
    ]

    const first = groupViewFeedRows({
      rows,
      endOfStream: true,
      limit: 1,
      grouping: actorGrouping,
    })
    expect(groupEntries(first.entries)).toMatchObject([
      {
        count: 3,
        sortAt: rows[0]?.sortAt,
        from: rows[2]?.sortAt,
        subjects: [
          account('did:plc:subject01'),
          account('did:plc:subject02'),
          account('did:plc:subject03'),
        ],
      },
    ])
    expect(first.entries).toHaveLength(1)
    expect(first.nextPosition).toEqual({
      sortAt: rows[2]?.sortAt,
      uri: rows[2]?.uri,
    })

    const nextIndex =
      rows.findIndex((entry) => entry.uri === first.nextPosition?.uri) + 1
    const second = groupViewFeedRows({
      rows: rows.slice(nextIndex),
      endOfStream: true,
      limit: 1,
      grouping: actorGrouping,
    })
    expect(itemUris(second.entries)).toEqual([
      `at://${actorDid}/org.hypercerts.claim.activity/next`,
    ])
    expect(second.nextPosition).toBeUndefined()
  })

  it('closes a trailing group at end-of-stream even when the page limit is reached', () => {
    const rows = Array.from({ length: 4 }, (_, index) =>
      row({
        uri: `at://${actorDid}/app.certified.badge.award/${String(index)}`,
        subject: account(`did:plc:subject${String(index)}`),
        sortAt: `2026-07-21T10:0${String(3 - index)}:00.000000Z`,
      }),
    )
    const result = groupViewFeedRows({
      rows,
      endOfStream: true,
      limit: 1,
      grouping: actorGrouping,
    })
    expect(groupEntries(result.entries)).toMatchObject([{ count: 4 }])
    expect(result.nextPosition).toBeUndefined()
  })

  it('drops an incomplete trailing group at the scan budget and resumes it on the next page', () => {
    const rows = [
      row({
        uri: `at://${actorDid}/org.hypercerts.claim.activity/item`,
        kind: 'cert',
        sortAt: '2026-07-21T10:59:00.000000Z',
      }),
      ...Array.from({ length: 5 }, (_, index) =>
        row({
          uri: `at://${actorDid}/app.certified.badge.award/${String(index)}`,
          subject: account(`did:plc:subject${String(index)}`),
          sortAt: `2026-07-21T10:${String(58 - index).padStart(2, '0')}:00.000000Z`,
        }),
      ),
    ]
    const grouping = { ...actorGrouping, maxGroupSize: 3, maxScanRows: 5 }
    const pages: ReturnType<typeof groupViewFeedRows>[] = []
    let offset = 0
    let cursor: string | undefined
    for (let page = 0; page < 5; page += 1) {
      const slice = rows.slice(offset, offset + 5)
      const result = groupViewFeedRows({
        rows: slice,
        endOfStream: offset + slice.length >= rows.length,
        limit: 10,
        grouping,
      })
      pages.push(result)
      if (result.nextPosition === undefined) {
        cursor = undefined
        break
      }
      cursor = result.nextPosition.uri
      const index = rows.findIndex((entry) => entry.uri === cursor)
      expect(index).toBeGreaterThanOrEqual(offset)
      offset = index + 1
    }

    expect(cursor).toBeUndefined()
    expect(pages).toHaveLength(2)
    expect(pages[0]?.entries.map((entry) => entry.type)).toEqual([
      'item',
      'group',
    ])
    expect(
      groupEntries(pages[0]?.entries ?? []).map((group) => group.count),
    ).toEqual([3])
    expect(pages[0]?.nextPosition).toEqual({
      sortAt: rows[3]?.sortAt,
      uri: rows[3]?.uri,
    })
    expect(
      groupEntries(pages[1]?.entries ?? []).map((group) => group.count),
    ).toEqual([2])
    expect(pages[1]?.nextPosition).toBeUndefined()

    const totalItems =
      itemUris(pages.flatMap((page) => page.entries)).length +
      groupEntries(pages.flatMap((page) => page.entries)).reduce(
        (sum, group) => sum + group.count,
        0,
      )
    expect(totalItems).toBe(rows.length)
  })

  it('is deterministic and never overlaps members across rows', () => {
    const rows = [
      row({
        uri: `at://${actorDid}/app.certified.badge.award/1`,
        subject: account('did:plc:subject01'),
        sortAt: '2026-07-21T10:05:00.000000Z',
      }),
      row({
        uri: `at://${actorDid}/app.certified.badge.award/2`,
        subject: account('did:plc:subject02'),
        sortAt: '2026-07-21T10:04:00.000000Z',
      }),
      row({
        uri: `at://${actorDid}/org.hypercerts.claim.activity/item`,
        kind: 'cert',
        sortAt: '2026-07-21T10:03:00.000000Z',
      }),
      row({
        uri: `at://${viewerDid}/app.certified.badge.award/3`,
        actorDid: viewerDid,
        subject: account('did:plc:subject03'),
        sortAt: '2026-07-21T10:02:00.000000Z',
      }),
    ]
    const first = groupViewFeedRows({
      rows,
      endOfStream: true,
      limit: 10,
      grouping: actorGrouping,
    })
    const second = groupViewFeedRows({
      rows,
      endOfStream: true,
      limit: 10,
      grouping: actorGrouping,
    })
    expect(first).toEqual(second)
    expect(first.entries).toHaveLength(3)
    expect(
      first.entries.reduce(
        (count, entry) => count + (entry.type === 'group' ? entry.count : 1),
        0,
      ),
    ).toBe(rows.length)
  })
})
