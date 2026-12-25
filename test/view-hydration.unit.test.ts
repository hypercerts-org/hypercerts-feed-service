import { jsonToLex, l, type JsonObject } from '@atproto/lex'
import type { QueryResultRow } from 'pg'
import pino from 'pino'
import { describe, expect, it, vi } from 'vitest'

import {
  isMeaningfulCertifiedProfile,
  validateCertifiedProfile,
} from '../src/hydration/validation.js'
import { buildActorViewBasic } from '../src/views/actor-views.js'
import { DEFAULT_VIEW_IMAGE_URLS } from '../src/views/image-urls.js'
import {
  PostgresViewActorReader,
  type ViewActorContext,
  type ViewActorQueryExecutor,
  type ViewActorQueryRow,
  type ViewActorReader,
} from '../src/views/actor-reader.js'
import {
  PostgresViewRecordReader,
  type ViewRecordContext,
  type ViewRecordQueryExecutor,
  type ViewRecordQueryRow,
  type ViewRecordReader,
} from '../src/views/record-reader.js'
import {
  buildRecordView,
  buildRecordViewBasic,
} from '../src/views/record-views.js'
import { groupViewFeedRows } from '../src/views/grouping.js'
import { accountRef, recordRef } from '../src/views/refs.js'
import { defineSqlViewFeed } from '../src/views/sql-feed.js'
import type {
  NormalizedViewParams,
  ResolvedViewFeedRequest,
  ViewCustomRecordViewDefinition,
  ViewFeedConfig,
  ViewFeedEntry,
  ViewFeedRow,
  ViewGroupingConfig,
  ViewRecordViewsConfig,
} from '../src/views/types.js'
import {
  ViewFeedSkeletonService,
  ViewHydratedFeedService,
} from '../src/views/service.js'
import { $output as feedOutput } from '../src/lexicons/org/hypercerts/view/getFeed.js'
import {
  CERTIFIED_NETWORK_FEED_ID,
  CERTIFIED_NETWORK_PARAMS_TYPE,
} from '../views/certified-network/config.js'

const viewerDid = 'did:plc:ar7c4by46qjdydhdevvrndac'
const actorDid = 'did:plc:ewvi7nxzyoun6zhxrhs64oiz'
const otherDid = 'did:plc:ragtjsm2j2vknwkz3zp4oxrd'
const activityUri = `at://${actorDid}/org.hypercerts.claim.activity/3kpn`
const collectionUri = `at://${actorDid}/org.hypercerts.collection/3kpn`
const updateUri = `at://${actorDid}/org.hypercerts.context.attachment/3kpn`
const targetUri = `at://${actorDid}/org.hypercerts.claim.activity/target`
const cid = 'bafyreia3tbsfxe3cc75xrxyyn6qc42oupi73fxiox76prlyi5bpx7hr72u'
const otherCid = 'bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm'
const blobCid = 'bafkreiehxpuhtr5f6v4eu4byjo2j7kkrhjvd7psmfu4imnpdzb3bdqb7vy'
const createdAt = '2026-07-21T10:00:00.000Z'
const sortValue = '2026-07-21T10:00:00.000000Z'
const emptyParams: NormalizedViewParams = {
  kinds: [],
}
const customViewType = 'org.hypercerts.view.test#customRecordView'
const customRecordViewSchema = l.typedObject(
  'org.hypercerts.view.test',
  'customRecordView',
  l.object({
    uri: l.string({ format: 'at-uri' }),
    count: l.optional(l.integer({ minimum: 0 })),
  }),
)

const blobJson = (overrides: JsonObject = {}): JsonObject => ({
  $type: 'blob',
  ref: { $link: blobCid },
  mimeType: 'image/png',
  size: 128,
  ...overrides,
})

const uriImage = (uri = 'https://example.com/image.png'): JsonObject => ({
  $type: 'org.hypercerts.defs#uri',
  uri,
})

const smallImage = (overrides: JsonObject = {}): JsonObject => ({
  $type: 'org.hypercerts.defs#smallImage',
  image: blobJson(overrides),
})

const largeImage = (overrides: JsonObject = {}): JsonObject => ({
  $type: 'org.hypercerts.defs#largeImage',
  image: blobJson(overrides),
})

const smallBlob = (mimeType = 'image/png'): JsonObject => ({
  $type: 'org.hypercerts.defs#smallBlob',
  blob: blobJson({ mimeType }),
})

const profile = (overrides: JsonObject = {}): unknown => ({
  $type: 'app.certified.actor.profile',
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

const recordContext = (
  uri: string,
  collection: string,
  record: unknown,
  contextCid = cid,
): ViewRecordContext => ({ uri, cid: contextCid, collection, record })

const toFeedEntry = (row: ViewFeedRow | ViewFeedEntry): ViewFeedEntry =>
  'type' in row ? row : { type: 'item', row }

const resolvedFor = (
  rows: readonly (ViewFeedRow | ViewFeedEntry)[],
  recordViews: ViewRecordViewsConfig,
  cursor?: string,
  customRecordViews?: readonly ViewCustomRecordViewDefinition[],
  hydrateRecords?: ViewFeedConfig['hydrateRecords'],
): {
  readonly resolved: ResolvedViewFeedRequest
  readonly loadPage: ReturnType<typeof vi.fn<ViewFeedConfig['loadPage']>>
} => {
  const loadPage = vi.fn<ViewFeedConfig['loadPage']>(() =>
    Promise.resolve({
      rows: rows.map(toFeedEntry),
      ...(cursor === undefined ? {} : { cursor }),
    }),
  )
  const feed: ViewFeedConfig = {
    id: CERTIFIED_NETWORK_FEED_ID,
    description: 'Test feed',
    requiresViewer: true,
    paramsType: CERTIFIED_NETWORK_PARAMS_TYPE,
    acceptedParams: [],
    supportedKinds: [],
    defaultLimit: 20,
    maxLimit: 50,
    recordViews,
    ...(customRecordViews === undefined ? {} : { customRecordViews }),
    ...(hydrateRecords === undefined ? {} : { hydrateRecords }),
    parseParams: () => emptyParams,
    loadPage,
  }
  return {
    resolved: {
      feed,
      request: { viewerDid, params: emptyParams, limit: 20 },
    },
    loadPage,
  }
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

const followingActivityRecordViews: ViewRecordViewsConfig = {
  shared: ['recordViewBasic', 'updateRecordView'],
  custom: ['org.hypercerts.view.defs#engagementView'],
}

const itemRow = (
  uri: string,
  overrides: Partial<ViewFeedRow> = {},
): ViewFeedRow => ({
  uri,
  cid,
  actorDid,
  kind: 'cert',
  sortAt: sortValue,
  createdAt,
  ...overrides,
})

const parsedBlob = (value: unknown): unknown => {
  if (typeof value !== 'object' || value === null) return value
  return jsonToLex(value, { strict: true })
}

const hydratedCount = (value: unknown): number =>
  typeof value === 'object' &&
  value !== null &&
  'count' in value &&
  typeof value.count === 'number'
    ? value.count
    : 0

const expectValidFeedOutput = (output: unknown): void => {
  expect(() => feedOutput.schema.parse(output)).not.toThrow()
}

const imageUrls = DEFAULT_VIEW_IMAGE_URLS

describe('actor views', () => {
  it('falls back to a DID-only view with isOrganization false without a meaningful profile', () => {
    expect(buildActorViewBasic(actorDid, undefined, imageUrls)).toEqual({
      did: actorDid,
      isOrganization: false,
    })
    expect(
      buildActorViewBasic(
        actorDid,
        {
          did: actorDid,
          isOrganization: true,
          certifiedProfile: profile(),
        },
        imageUrls,
      ),
    ).toEqual({ did: actorDid, isOrganization: true })
    expect(
      buildActorViewBasic(
        actorDid,
        {
          did: actorDid,
          isOrganization: false,
          certifiedProfile: profile({
            $type: 'app.bsky.actor.profile',
            displayName: 'Wrong profile',
          }),
        },
        imageUrls,
      ),
    ).toEqual({ did: actorDid, isOrganization: false })
  })

  it('projects profile display name with URI and blob avatars', () => {
    expect(
      buildActorViewBasic(
        actorDid,
        {
          did: actorDid,
          isOrganization: true,
          certifiedProfile: profile({
            displayName: 'Certified Actor',
            avatar: uriImage('https://example.com/avatar.png'),
          }),
        },
        imageUrls,
      ),
    ).toEqual({
      did: actorDid,
      isOrganization: true,
      displayName: 'Certified Actor',
      avatar: {
        $type: 'org.hypercerts.defs#uri',
        uri: 'https://example.com/avatar.png',
      },
      avatarUrl: 'https://example.com/avatar.png',
    })

    expect(
      buildActorViewBasic(
        actorDid,
        {
          did: actorDid,
          isOrganization: false,
          certifiedProfile: profile({
            displayName: 'Blob Actor',
            avatar: smallImage(),
          }),
        },
        imageUrls,
      ),
    ).toEqual({
      did: actorDid,
      isOrganization: false,
      displayName: 'Blob Actor',
      avatar: {
        $type: 'org.hypercerts.defs#smallImage',
        image: parsedBlob(blobJson()),
      },
      avatarUrl: `https://cdn.bsky.app/img/avatar_thumbnail/plain/${actorDid}/${blobCid}@jpeg`,
    })
  })

  it('omits an oversized display name instead of truncating', () => {
    expect(
      buildActorViewBasic(
        actorDid,
        {
          did: actorDid,
          isOrganization: false,
          certifiedProfile: profile({
            displayName: 'a'.repeat(641),
            description: 'Meaningful fallback content',
          }),
        },
        imageUrls,
      ),
    ).toEqual({ did: actorDid, isOrganization: false })
  })
})

describe('Certified profile trust boundary', () => {
  const viewFor = (overrides: JsonObject) =>
    buildActorViewBasic(
      actorDid,
      {
        did: actorDid,
        isOrganization: false,
        certifiedProfile: {
          $type: 'app.certified.actor.profile',
          createdAt,
          displayName: 'Alice',
          ...overrides,
        },
      },
      imageUrls,
    )
  const avatar = (blob: JsonObject) => ({
    $type: 'org.hypercerts.defs#smallImage',
    image: blobJson(blob),
  })

  it.each([
    ['a missing createdAt', { createdAt: null }],
    [
      'an invalid avatar URI',
      { avatar: { $type: 'org.hypercerts.defs#uri', uri: 'not a URI' } },
    ],
    ['an invalid avatar CID', { avatar: avatar({ ref: { $link: 'no' } }) }],
    ['a negative avatar size', { avatar: avatar({ size: -1 }) }],
    ['a fractional avatar size', { avatar: avatar({ size: 1.5 }) }],
    ['an oversized avatar', { avatar: avatar({ size: 5_242_881 }) }],
    [
      'an oversized banner',
      {
        banner: {
          $type: 'org.hypercerts.defs#largeImage',
          image: blobJson({ size: 10_485_761 }),
        },
      },
    ],
  ] satisfies [string, JsonObject][])(
    'exposes no profile field from a profile with %s',
    (_label, overrides) => {
      expect(viewFor(overrides)).toEqual({
        did: actorDid,
        isOrganization: false,
      })
    },
  )

  it('keeps the name when the avatar is an unknown future variant', () => {
    expect(
      viewFor({ avatar: { $type: 'example.future#image', value: 'x' } }),
    ).toEqual({ did: actorDid, isOrganization: false, displayName: 'Alice' })
  })

  it('validates profiles before treating supported fields as meaningful', () => {
    expect(validateCertifiedProfile(null)).toBeUndefined()
    expect(
      validateCertifiedProfile({ createdAt, displayName: 'Alice' }),
    ).toBeUndefined()
    expect(
      validateCertifiedProfile(
        profile({ $type: 'app.bsky.actor.profile', displayName: 'Alice' }),
      ),
    ).toBeUndefined()
    expect(
      validateCertifiedProfile(
        profile({ avatar: smallImage({ mimeType: 'application/pdf' }) }),
      ),
    ).toBeUndefined()

    const empty = validateCertifiedProfile(profile())
    expect(empty).toBeDefined()
    expect(empty !== undefined && isMeaningfulCertifiedProfile(empty)).toBe(
      false,
    )
    for (const field of [
      { displayName: 'Alice' },
      { description: 'Certified bio' },
      { avatar: uriImage('https://example.com/avatar.png') },
      {
        banner: {
          $type: 'org.hypercerts.defs#uri',
          uri: 'https://example.com/banner.png',
        },
      },
      { pronouns: 'they/them' },
      { website: 'https://example.com' },
    ] satisfies JsonObject[]) {
      const validated = validateCertifiedProfile(profile(field))
      expect(validated).toBeDefined()
      expect(
        validated !== undefined && isMeaningfulCertifiedProfile(validated),
      ).toBe(true)
    }
  })
})

describe('PostgresViewActorReader', () => {
  const row = (
    requestedDid: string,
    overrides: Partial<ViewActorQueryRow> = {},
  ): ViewActorQueryRow => ({
    requested_did: requestedDid,
    certified_profile_json: null,
    is_organization: false,
    ...overrides,
  })

  it('skips PostgreSQL for an empty batch', async () => {
    const calls: (readonly unknown[])[] = []
    const database: ViewActorQueryExecutor = {
      query: (_text, values = []) => {
        calls.push(values)
        return Promise.resolve({ rows: [] })
      },
    }
    const reader = new PostgresViewActorReader(database)

    await expect(reader.getByDids([])).resolves.toEqual(new Map())
    expect(calls).toEqual([])
  })

  it('queries unique DIDs once and returns a context for every requested DID', async () => {
    const rawProfile = profile({ displayName: 'Alice' })
    const database: ViewActorQueryExecutor = {
      query: (text, values = []) => {
        expect(text).toContain('unnest($1::text[])')
        expect(values).toEqual([[actorDid, viewerDid]])
        return Promise.resolve({
          rows: [
            row(actorDid, {
              certified_profile_json: JSON.stringify(rawProfile),
              is_organization: true,
            }),
            row(viewerDid, { certified_profile_json: '{bad-json' }),
          ],
        })
      },
    }

    await expect(
      new PostgresViewActorReader(database).getByDids([
        actorDid,
        viewerDid,
        actorDid,
      ]),
    ).resolves.toEqual(
      new Map([
        [
          actorDid,
          { did: actorDid, certifiedProfile: rawProfile, isOrganization: true },
        ],
        [viewerDid, { did: viewerDid, isOrganization: false }],
      ]),
    )
  })

  it('rejects unrequested and duplicate result rows', async () => {
    const unrequested: ViewActorQueryExecutor = {
      query: () => Promise.resolve({ rows: [row(otherDid)] }),
    }
    await expect(
      new PostgresViewActorReader(unrequested).getByDids([actorDid]),
    ).rejects.toThrow('unrequested DID')

    const duplicate: ViewActorQueryExecutor = {
      query: () => Promise.resolve({ rows: [row(actorDid), row(actorDid)] }),
    }
    await expect(
      new PostgresViewActorReader(duplicate).getByDids([actorDid]),
    ).rejects.toThrow('duplicate rows')
  })
})

describe('PostgresViewRecordReader', () => {
  const row = (
    uri: string,
    overrides: Partial<ViewRecordQueryRow> = {},
  ): ViewRecordQueryRow => ({
    uri,
    cid,
    collection: 'org.hypercerts.claim.activity',
    record: JSON.stringify({
      $type: 'org.hypercerts.claim.activity',
      title: 'A',
    }),
    ...overrides,
  })

  it('skips PostgreSQL for an empty batch', async () => {
    let calls = 0
    const reader = new PostgresViewRecordReader({
      query: () => {
        calls += 1
        return Promise.resolve({ rows: [] })
      },
    })

    await expect(reader.getByUris([])).resolves.toEqual(new Map())
    expect(calls).toBe(0)
  })

  it('queries unique URIs once and skips malformed or non-object records', async () => {
    const database: ViewRecordQueryExecutor = {
      query: (text, values = []) => {
        expect(text).toMatch(
          /SELECT uri, cid, collection, record\s+FROM happyview_records\s+WHERE uri = ANY\(\$1::text\[\]\)/,
        )
        expect(values).toEqual([[targetUri, updateUri, collectionUri]])
        return Promise.resolve({
          rows: [
            row(targetUri),
            row(updateUri, { record: '{malformed' }),
            row(collectionUri, { record: '[]' }),
          ],
        })
      },
    }

    const contexts = await new PostgresViewRecordReader(database).getByUris([
      targetUri,
      updateUri,
      targetUri,
      collectionUri,
    ])

    expect([...contexts.keys()]).toEqual([targetUri])
    expect(contexts.get(targetUri)).toEqual({
      uri: targetUri,
      cid,
      collection: 'org.hypercerts.claim.activity',
      record: { $type: 'org.hypercerts.claim.activity', title: 'A' },
    })
  })

  it('rejects unrequested and duplicate result rows', async () => {
    await expect(
      new PostgresViewRecordReader({
        query: () => Promise.resolve({ rows: [row(targetUri)] }),
      }).getByUris([updateUri]),
    ).rejects.toThrow('unrequested URI')

    await expect(
      new PostgresViewRecordReader({
        query: () =>
          Promise.resolve({ rows: [row(targetUri), row(targetUri)] }),
      }).getByUris([targetUri]),
    ).rejects.toThrow('duplicate rows')
  })
})

describe('record views', () => {
  it('builds typed activity, collection, and update views from records', () => {
    const activityContext = recordContext(
      activityUri,
      'org.hypercerts.claim.activity',
      {
        $type: 'org.hypercerts.claim.activity',
        title: 'Restore the watershed',
        shortDescription: 'Native forest restoration',
        image: smallImage(),
        createdAt,
        startDate: '2026-07-01T00:00:00.000Z',
        endDate: '2026-07-31T00:00:00.000Z',
        locations: [
          { uri: targetUri, cid },
          { uri: targetUri, cid },
        ],
      },
    )
    const activityRecordView = buildRecordView(
      activityUri,
      activityContext,
      undefined,
      certifiedRecordViews,
      imageUrls,
    )
    expect(activityRecordView).toEqual({
      $type: 'org.hypercerts.view.defs#activityRecordView',
      uri: activityUri,
      cid,
      title: 'Restore the watershed',
      shortDescription: 'Native forest restoration',
      image: {
        $type: 'org.hypercerts.defs#smallImage',
        image: parsedBlob(blobJson()),
      },
      imageUrl: `https://cdn.bsky.app/img/feed_thumbnail/plain/${actorDid}/${blobCid}@jpeg`,
      createdAt,
      startDate: '2026-07-01T00:00:00.000Z',
      endDate: '2026-07-31T00:00:00.000Z',
      locationCount: 2,
    })

    const collectionRecordView = buildRecordView(
      collectionUri,
      recordContext(collectionUri, 'org.hypercerts.collection', {
        $type: 'org.hypercerts.collection',
        type: 'project',
        title: 'Watershed projects',
        shortDescription: 'Projects',
        avatar: uriImage('https://example.com/avatar.png'),
        createdAt,
        items: [
          { itemIdentifier: { uri: targetUri, cid } },
          { itemIdentifier: { uri: targetUri, cid } },
          { itemIdentifier: { uri: targetUri, cid } },
        ],
      }),
      undefined,
      certifiedRecordViews,
      imageUrls,
    )
    expect(collectionRecordView).toEqual({
      $type: 'org.hypercerts.view.defs#collectionRecordView',
      uri: collectionUri,
      cid,
      collectionType: 'project',
      title: 'Watershed projects',
      shortDescription: 'Projects',
      image: {
        $type: 'org.hypercerts.defs#uri',
        uri: 'https://example.com/avatar.png',
      },
      imageUrl: 'https://example.com/avatar.png',
      createdAt,
      itemCount: 3,
    })

    const updateRecordView = buildRecordView(
      updateUri,
      recordContext(updateUri, 'org.hypercerts.context.attachment', {
        $type: 'org.hypercerts.context.attachment',
        title: 'Field report',
        shortDescription: 'Update summary',
        content: [uriImage('https://example.com/report.png')],
        subjects: [{ uri: targetUri, cid }],
        createdAt,
      }),
      undefined,
      certifiedRecordViews,
      imageUrls,
    )
    expect(updateRecordView).toEqual({
      $type: 'org.hypercerts.view.defs#updateRecordView',
      uri: updateUri,
      cid,
      title: 'Field report',
      shortDescription: 'Update summary',
      image: {
        $type: 'org.hypercerts.defs#uri',
        uri: 'https://example.com/report.png',
      },
      imageUrl: 'https://example.com/report.png',
      createdAt,
      target: { uri: targetUri, cid },
    })
  })

  it('prefers a large banner for collection and smallBlob image for updates', () => {
    const collectionRecordView = buildRecordView(
      collectionUri,
      recordContext(collectionUri, 'org.hypercerts.collection', {
        $type: 'org.hypercerts.collection',
        title: 'Banner collection',
        banner: largeImage(),
      }),
      undefined,
      certifiedRecordViews,
      imageUrls,
    )
    expect(collectionRecordView).toMatchObject({
      $type: 'org.hypercerts.view.defs#collectionRecordView',
      image: {
        $type: 'org.hypercerts.defs#largeImage',
        image: parsedBlob(blobJson()),
      },
    })

    const updateRecordView = buildRecordView(
      updateUri,
      recordContext(updateUri, 'org.hypercerts.context.attachment', {
        $type: 'org.hypercerts.context.attachment',
        content: [smallBlob('application/pdf'), smallBlob('image/png')],
      }),
      undefined,
      certifiedRecordViews,
      imageUrls,
    )
    expect(updateRecordView).toMatchObject({
      $type: 'org.hypercerts.view.defs#updateRecordView',
      image: {
        $type: 'org.hypercerts.defs#smallBlob',
        blob: parsedBlob(blobJson()),
      },
    })
  })

  it('falls back to recordViewBasic when typed required fields or config are absent', () => {
    const missingTitle = buildRecordView(
      activityUri,
      recordContext(activityUri, 'org.hypercerts.claim.activity', {
        $type: 'org.hypercerts.claim.activity',
        shortDescription: 'No title',
      }),
      undefined,
      certifiedRecordViews,
      imageUrls,
    )
    expect(missingTitle).toEqual({
      $type: 'org.hypercerts.view.defs#recordViewBasic',
      uri: activityUri,
      cid,
      subtype: 'activity',
      shortDescription: 'No title',
    })

    const unsupportedByFeed = buildRecordView(
      activityUri,
      recordContext(activityUri, 'org.hypercerts.claim.activity', {
        $type: 'org.hypercerts.claim.activity',
        title: 'Restore the watershed',
      }),
      undefined,
      followingActivityRecordViews,
      imageUrls,
    )
    expect(unsupportedByFeed).toEqual({
      $type: 'org.hypercerts.view.defs#recordViewBasic',
      uri: activityUri,
      cid,
      subtype: 'activity',
      title: 'Restore the watershed',
    })
  })

  it('omits invalid optional typed fields and target instead of failing the view', () => {
    const view = buildRecordView(
      updateUri,
      recordContext(updateUri, 'org.hypercerts.context.attachment', {
        $type: 'org.hypercerts.context.attachment',
        title: 42,
        shortDescription: 'Kept',
        content: [
          smallImage({ mimeType: 'application/pdf' }),
          uriImage('not a uri'),
        ],
        subjects: [{ uri: targetUri, cid: 'not-a-cid' }],
        createdAt: 'not-a-date',
      }),
      undefined,
      certifiedRecordViews,
      imageUrls,
    )
    expect(view).toEqual({
      $type: 'org.hypercerts.view.defs#updateRecordView',
      uri: updateUri,
      cid,
      shortDescription: 'Kept',
    })

    const activity = buildRecordView(
      activityUri,
      recordContext(activityUri, 'org.hypercerts.claim.activity', {
        $type: 'org.hypercerts.claim.activity',
        title: 'Activity',
        image: smallImage({ size: 5_242_881 }),
        locations: 'not-an-array',
        createdAt: 'invalid',
      }),
      undefined,
      certifiedRecordViews,
      imageUrls,
    )
    expect(activity).toEqual({
      $type: 'org.hypercerts.view.defs#activityRecordView',
      uri: activityUri,
      cid,
      title: 'Activity',
    })
  })

  it('builds a validated custom record view before shared typed views', () => {
    const activityContext = recordContext(
      activityUri,
      'org.hypercerts.claim.activity',
      {
        $type: 'org.hypercerts.claim.activity',
        title: 'Restore the watershed',
      },
    )
    const build = vi.fn(() => ({
      $type: customViewType,
      uri: activityUri,
      count: 3,
    }))
    const view = buildRecordView(
      activityUri,
      activityContext,
      cid,
      certifiedRecordViews,
      imageUrls,
      [
        {
          $type: customViewType,
          build,
          validate: customRecordViewSchema,
        },
      ],
    )

    expect(view).toEqual({
      $type: customViewType,
      uri: activityUri,
      count: 3,
    })
    expect(build).toHaveBeenCalledWith({
      uri: activityUri,
      context: activityContext,
      fallbackCid: cid,
    })
  })

  it('falls back to shared typed views or recordViewBasic for missing or invalid custom views', () => {
    const activityContext = recordContext(
      activityUri,
      'org.hypercerts.claim.activity',
      {
        $type: 'org.hypercerts.claim.activity',
        title: 'Restore the watershed',
      },
    )
    const invalidBuilders = [
      () => undefined,
      () => ({ $type: customViewType, count: 2 }),
      () => ({ $type: customViewType, uri: collectionUri, count: 2 }),
      () => ({ $type: customViewType, uri: activityUri, count: 'two' }),
      () => ({ $type: 'org.hypercerts.view.test#otherView', uri: activityUri }),
      () => {
        throw new Error('builder failed')
      },
    ]
    for (const build of invalidBuilders) {
      const customRecordViews = [
        {
          $type: customViewType,
          build,
          validate: customRecordViewSchema,
        },
      ]
      expect(
        buildRecordView(
          activityUri,
          activityContext,
          undefined,
          certifiedRecordViews,
          imageUrls,
          customRecordViews,
        ),
      ).toMatchObject({
        $type: 'org.hypercerts.view.defs#activityRecordView',
        uri: activityUri,
        title: 'Restore the watershed',
      })
      expect(
        buildRecordView(
          targetUri,
          undefined,
          cid,
          { shared: ['recordViewBasic'], custom: [customViewType] },
          imageUrls,
          customRecordViews,
        ),
      ).toEqual({
        $type: 'org.hypercerts.view.defs#recordViewBasic',
        uri: targetUri,
        cid,
      })
    }
  })

  it('omits or keeps image refs and URLs according to source kind and scheme', () => {
    const httpAvatar = buildActorViewBasic(
      actorDid,
      {
        did: actorDid,
        isOrganization: false,
        certifiedProfile: profile({
          displayName: 'HTTP Actor',
          avatar: uriImage('http://example.com/avatar.png'),
        }),
      },
      imageUrls,
    )
    expect(httpAvatar).toEqual({
      did: actorDid,
      isOrganization: false,
      displayName: 'HTTP Actor',
      avatar: {
        $type: 'org.hypercerts.defs#uri',
        uri: 'http://example.com/avatar.png',
      },
    })
    for (const avatar of [
      smallImage({ mimeType: 'application/pdf' }),
      { $type: 'org.hypercerts.defs#smallImage', image: { broken: true } },
    ]) {
      expect(
        buildActorViewBasic(
          actorDid,
          {
            did: actorDid,
            isOrganization: false,
            certifiedProfile: profile({ displayName: 'Bad Avatar', avatar }),
          },
          imageUrls,
        ),
      ).toEqual({
        did: actorDid,
        isOrganization: false,
      })
    }

    const otherUri = `at://${otherDid}/org.hypercerts.claim.activity/3kpn`
    const recordUri = 'https://example.com/record.png'
    expect(
      buildRecordViewBasic(
        otherUri,
        recordContext(otherUri, 'org.hypercerts.claim.activity', {
          $type: 'org.hypercerts.claim.activity',
          title: 'Basic',
          image: smallImage(),
        }),
        undefined,
        imageUrls,
      ),
    ).toEqual({
      $type: 'org.hypercerts.view.defs#recordViewBasic',
      uri: otherUri,
      cid,
      subtype: 'activity',
      title: 'Basic',
      image: {
        $type: 'org.hypercerts.defs#smallImage',
        image: parsedBlob(blobJson()),
      },
      imageUrl: `https://cdn.bsky.app/img/feed_thumbnail/plain/${otherDid}/${blobCid}@jpeg`,
    })
    expect(
      buildRecordViewBasic(
        targetUri,
        recordContext(targetUri, 'org.hypercerts.claim.activity', {
          $type: 'org.hypercerts.claim.activity',
          title: 'HTTP Basic',
          image: uriImage('http://example.com/basic.png'),
        }),
        undefined,
        imageUrls,
      ),
    ).toEqual({
      $type: 'org.hypercerts.view.defs#recordViewBasic',
      uri: targetUri,
      cid,
      subtype: 'activity',
      title: 'HTTP Basic',
      image: {
        $type: 'org.hypercerts.defs#uri',
        uri: 'http://example.com/basic.png',
      },
    })
    expect(
      buildRecordView(
        activityUri,
        recordContext(activityUri, 'org.hypercerts.claim.activity', {
          $type: 'org.hypercerts.claim.activity',
          title: 'URI Image',
          image: uriImage(recordUri),
        }),
        undefined,
        certifiedRecordViews,
        imageUrls,
      ),
    ).toMatchObject({
      imageUrl: recordUri,
    })
  })

  it('builds basic views with field limits and fallback CIDs', () => {
    expect(buildRecordViewBasic(targetUri, undefined, cid, imageUrls)).toEqual({
      $type: 'org.hypercerts.view.defs#recordViewBasic',
      uri: targetUri,
      cid,
    })
    expect(
      buildRecordViewBasic(targetUri, undefined, 'not-a-cid', imageUrls),
    ).toEqual({
      $type: 'org.hypercerts.view.defs#recordViewBasic',
      uri: targetUri,
    })

    const oversized = buildRecordViewBasic(
      activityUri,
      recordContext(activityUri, 'org.hypercerts.claim.activity', {
        $type: 'org.hypercerts.claim.activity',
        title: 'a'.repeat(79),
        shortDescription: 'b'.repeat(501),
        image: uriImage('https://example.com/basic.png'),
      }),
      undefined,
      imageUrls,
    )
    expect(oversized).toEqual({
      $type: 'org.hypercerts.view.defs#recordViewBasic',
      uri: activityUri,
      cid,
      subtype: 'activity',
      title: 'a'.repeat(79),
      image: {
        $type: 'org.hypercerts.defs#uri',
        uri: 'https://example.com/basic.png',
      },
      imageUrl: 'https://example.com/basic.png',
    })
  })
})

describe('ViewHydratedFeedService', () => {
  it('selects once and hydrates actors and records in one batch each regardless of row count', async () => {
    const rows = Array.from({ length: 4 }, (_, index) =>
      itemRow(`${activityUri}-${String(index)}`, {
        subject: {
          $type: 'org.hypercerts.view.defs#recordRef',
          uri: targetUri,
          cid: otherCid,
        },
        context: {
          $type: 'org.hypercerts.view.defs#accountRef',
          did: viewerDid,
        },
      }),
    )
    const actors = new FakeActorReader(
      new Map([
        [
          actorDid,
          {
            did: actorDid,
            isOrganization: true,
            certifiedProfile: profile({ displayName: 'Actor' }),
          },
        ],
        [viewerDid, { did: viewerDid, isOrganization: false }],
      ]),
    )
    const records = new FakeRecordReader(
      new Map([
        [
          activityUri,
          recordContext(activityUri, 'org.hypercerts.claim.activity', {
            $type: 'org.hypercerts.claim.activity',
            title: 'Activity',
          }),
        ],
      ]),
    )
    const { resolved, loadPage } = resolvedFor(rows, certifiedRecordViews)
    const output = await new ViewHydratedFeedService(
      actors,
      records,
      imageUrls,
    ).getFeed(resolved)

    expect(loadPage).toHaveBeenCalledTimes(1)
    expect(actors.calls).toEqual([[actorDid, viewerDid]])
    expect(records.calls).toHaveLength(1)
    expect(records.calls[0]).toEqual([
      `${activityUri}-0`,
      targetUri,
      `${activityUri}-1`,
      `${activityUri}-2`,
      `${activityUri}-3`,
    ])
    expect(output.feed).toHaveLength(4)
    expect(output.actors).toHaveLength(2)
    expect(output.records).toHaveLength(5)
    expectValidFeedOutput(output)
  })

  it('deduplicates requested refs in first-appearance order and carries fallback CIDs', async () => {
    const rows: ViewFeedRow[] = [
      {
        uri: activityUri,
        actorDid,
        kind: 'cert',
        sortAt: sortValue,
        createdAt,
        subject: {
          $type: 'org.hypercerts.view.defs#recordRef',
          uri: targetUri,
          cid: otherCid,
        },
      },
      itemRow(activityUri, {
        cid: otherCid,
        subject: {
          $type: 'org.hypercerts.view.defs#recordRef',
          uri: targetUri,
          cid,
        },
      }),
    ]
    const actors = new FakeActorReader()
    const records = new FakeRecordReader()
    const { resolved } = resolvedFor(rows, certifiedRecordViews)
    const output = await new ViewHydratedFeedService(
      actors,
      records,
      imageUrls,
    ).getFeed(resolved)

    expect(actors.calls).toEqual([[actorDid]])
    expect(records.calls).toEqual([[activityUri, targetUri]])
    expect(output.records).toEqual([
      {
        $type: 'org.hypercerts.view.defs#recordViewBasic',
        uri: activityUri,
        cid: otherCid,
      },
      {
        $type: 'org.hypercerts.view.defs#recordViewBasic',
        uri: targetUri,
        cid: otherCid,
      },
    ])
    expectValidFeedOutput(output)
  })

  it('emits an empty page without calling hydration readers', async () => {
    const actors = new FakeActorReader()
    const records = new FakeRecordReader()
    const { resolved, loadPage } = resolvedFor(
      [],
      certifiedRecordViews,
      'next-cursor',
    )
    const output = await new ViewHydratedFeedService(
      actors,
      records,
      imageUrls,
    ).getFeed(resolved)

    expect(loadPage).toHaveBeenCalledTimes(1)
    expect(actors.calls).toEqual([])
    expect(records.calls).toEqual([])
    expect(output).toEqual({
      feed: [],
      actors: [],
      records: [],
      cursor: 'next-cursor',
    })
    expectValidFeedOutput(output)
  })

  it('emits configured custom record views and falls back per record without failing the page', async () => {
    const rows: ViewFeedRow[] = [itemRow(activityUri), itemRow(targetUri)]
    const records = new FakeRecordReader(
      new Map([
        [
          activityUri,
          recordContext(activityUri, 'org.hypercerts.claim.activity', {
            $type: 'org.hypercerts.claim.activity',
            title: 'Activity',
          }),
        ],
      ]),
    )
    const build = vi.fn(({ uri }: { readonly uri: string }) =>
      uri === activityUri
        ? { $type: customViewType, uri, count: 4 }
        : { $type: customViewType, uri, count: 'invalid' },
    )
    const { resolved } = resolvedFor(
      rows,
      { shared: ['recordViewBasic'], custom: [customViewType] },
      undefined,
      [
        {
          $type: customViewType,
          build,
          validate: customRecordViewSchema,
        },
      ],
    )
    const output = await new ViewHydratedFeedService(
      new FakeActorReader(),
      records,
      imageUrls,
    ).getFeed(resolved)

    expect(build).toHaveBeenCalledTimes(2)
    expect(output.records).toEqual([
      {
        $type: customViewType,
        uri: activityUri,
        count: 4,
      },
      {
        $type: 'org.hypercerts.view.defs#recordViewBasic',
        uri: targetUri,
        cid,
      },
    ])
    expectValidFeedOutput(output)
  })

  it('does not invoke custom builders for a feed that does not configure them', async () => {
    const rows = [itemRow(activityUri)]
    const records = new FakeRecordReader(
      new Map([
        [
          activityUri,
          recordContext(activityUri, 'org.hypercerts.claim.activity', {
            $type: 'org.hypercerts.claim.activity',
            title: 'Activity',
          }),
        ],
      ]),
    )
    const build = vi.fn(() => ({
      $type: customViewType,
      uri: activityUri,
      count: 1,
    }))
    const customFeed = resolvedFor(
      rows,
      { shared: ['recordViewBasic'], custom: [customViewType] },
      undefined,
      [{ $type: customViewType, build, validate: customRecordViewSchema }],
    )
    const service = new ViewHydratedFeedService(
      new FakeActorReader(),
      records,
      imageUrls,
    )
    await service.getFeed(customFeed.resolved)
    expect(build).toHaveBeenCalledTimes(1)

    build.mockClear()
    const plainFeed = resolvedFor(rows, {
      shared: ['recordViewBasic', 'activityRecordView'],
      custom: [],
    })
    const output = await service.getFeed(plainFeed.resolved)

    expect(build).not.toHaveBeenCalled()
    expect(output.records).toMatchObject([
      {
        $type: 'org.hypercerts.view.defs#activityRecordView',
        uri: activityUri,
        title: 'Activity',
      },
    ])
    expectValidFeedOutput(output)
  })

  it('emits typed views where configured and basic fallback for missing rows', async () => {
    const rows: ViewFeedRow[] = [
      itemRow(activityUri, { kind: 'cert' }),
      itemRow(updateUri, { kind: 'update' }),
      itemRow(targetUri, { kind: 'evaluation' }),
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
          updateUri,
          recordContext(updateUri, 'org.hypercerts.context.attachment', {
            $type: 'org.hypercerts.context.attachment',
            title: 'Update',
            secret: 'raw-record-value',
          }),
        ],
      ]),
    )
    const { resolved } = resolvedFor(rows, followingActivityRecordViews)
    const output = await new ViewHydratedFeedService(
      actors,
      records,
      imageUrls,
    ).getFeed(resolved)

    expect(output.records).toEqual([
      {
        $type: 'org.hypercerts.view.defs#recordViewBasic',
        uri: activityUri,
        cid,
        subtype: 'activity',
        title: 'Activity',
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
        cid,
      },
    ])
    expect(JSON.stringify(output)).not.toContain('raw-record-value')
    expectValidFeedOutput(output)
  })

  it('uses a feed-owned record hydrator for records and custom data in one batch', async () => {
    const rows = [itemRow(activityUri)]
    const activityContext = recordContext(
      activityUri,
      'org.hypercerts.claim.activity',
      {
        $type: 'org.hypercerts.claim.activity',
        title: 'Activity',
      },
    )
    const actors = new FakeActorReader(
      new Map([[actorDid, { did: actorDid, isOrganization: false }]]),
    )
    const records = new FakeRecordReader()
    const hydrateRecords = vi.fn((uris: readonly string[]) => {
      expect(uris).toEqual([activityUri])
      return Promise.resolve({
        records: new Map([[activityUri, activityContext]]),
        custom: new Map<string, unknown>([[activityUri, { count: 9 }]]),
      })
    })
    const build = vi.fn(
      ({
        uri,
        hydrated,
      }: {
        readonly uri: string
        readonly hydrated?: unknown
      }) => ({
        $type: customViewType,
        uri,
        count: hydratedCount(hydrated),
      }),
    )
    const { resolved } = resolvedFor(
      rows,
      { shared: ['recordViewBasic'], custom: [customViewType] },
      undefined,
      [{ $type: customViewType, build, validate: customRecordViewSchema }],
      hydrateRecords,
    )
    const service = new ViewHydratedFeedService(actors, records, imageUrls)
    const output = await service.getFeed(resolved)

    expect(actors.calls).toEqual([[actorDid]])
    expect(hydrateRecords).toHaveBeenCalledTimes(1)
    expect(records.calls).toEqual([])
    expect(actors.calls.length + hydrateRecords.mock.calls.length).toBe(2)
    expect(build).toHaveBeenCalledWith({
      uri: activityUri,
      context: activityContext,
      fallbackCid: cid,
      hydrated: { count: 9 },
    })
    expect(output.records).toEqual([
      { $type: customViewType, uri: activityUri, count: 9 },
    ])
    expectValidFeedOutput(output)

    const skeleton = await new ViewFeedSkeletonService().getFeedSkeleton(
      resolved,
    )
    expect(skeleton.feed).toHaveLength(1)
    expect(
      actors.calls.length +
        hydrateRecords.mock.calls.length +
        records.calls.length,
    ).toBe(2)
    expectValidFeedOutput({ ...output, feed: skeleton.feed })
  })

  it('falls back to generic record reading and logs when the feed hydrator rejects', async () => {
    const rows = [itemRow(activityUri)]
    const activityContext = recordContext(
      activityUri,
      'org.hypercerts.claim.activity',
      {
        $type: 'org.hypercerts.claim.activity',
        title: 'Activity',
      },
    )
    const actors = new FakeActorReader()
    const records = new FakeRecordReader(
      new Map([[activityUri, activityContext]]),
    )
    const hydrationError = new Error('custom hydration failed')
    const hydrateRecords = vi.fn(() => Promise.reject(hydrationError))
    const build = vi.fn(() => undefined)
    const logger = pino({ enabled: false })
    const warn = vi.spyOn(logger, 'warn')
    const { resolved } = resolvedFor(
      rows,
      {
        shared: ['recordViewBasic', 'activityRecordView'],
        custom: [customViewType],
      },
      undefined,
      [{ $type: customViewType, build, validate: customRecordViewSchema }],
      hydrateRecords,
    )
    const output = await new ViewHydratedFeedService(
      actors,
      records,
      imageUrls,
      logger,
    ).getFeed(resolved)

    expect(hydrateRecords).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(
      { err: hydrationError, feedId: CERTIFIED_NETWORK_FEED_ID },
      'view feed custom record hydration failed; falling back to generic record read',
    )
    expect(JSON.stringify(warn.mock.calls)).not.toContain(activityUri)
    expect(records.calls).toEqual([[activityUri]])
    expect(build).not.toHaveBeenCalled()
    expect(output.records).toEqual([
      {
        $type: 'org.hypercerts.view.defs#activityRecordView',
        uri: activityUri,
        cid,
        title: 'Activity',
      },
    ])
    expectValidFeedOutput(output)
  })

  it('falls back when a schema-valid custom view names another record URI', async () => {
    const rows = [itemRow(activityUri)]
    const activityContext = recordContext(
      activityUri,
      'org.hypercerts.claim.activity',
      {
        $type: 'org.hypercerts.claim.activity',
        title: 'Activity',
      },
    )
    const records = new FakeRecordReader(
      new Map([[activityUri, activityContext]]),
    )
    const build = vi.fn(() => ({
      $type: customViewType,
      uri: targetUri,
      count: 2,
    }))
    const { resolved } = resolvedFor(
      rows,
      {
        shared: ['recordViewBasic', 'activityRecordView'],
        custom: [customViewType],
      },
      undefined,
      [{ $type: customViewType, build, validate: customRecordViewSchema }],
    )
    const output = await new ViewHydratedFeedService(
      new FakeActorReader(),
      records,
      imageUrls,
    ).getFeed(resolved)

    expect(output.records).toEqual([
      {
        $type: 'org.hypercerts.view.defs#activityRecordView',
        uri: activityUri,
        cid,
        title: 'Activity',
      },
    ])
    expectValidFeedOutput(output)
  })
})

it('hydrates only refs emitted by a capped actor-anchored group', async () => {
  const grouping: ViewGroupingConfig = {
    window: 'hour',
    rules: [{ kind: 'endorsement', anchor: 'actor' }],
  }
  const subjectDids = Array.from(
    { length: 15 },
    (_, index) => `did:plc:subject${String(index + 1).padStart(2, '0')}`,
  )
  const rows: ViewFeedRow[] = subjectDids.map((did, index) => {
    const subject = accountRef(did)
    if (subject === undefined) throw new Error('Expected a valid subject DID')
    return {
      uri: `at://${actorDid}/app.certified.badge.award/${String(index)}`,
      cid,
      actorDid,
      kind: 'endorsement',
      sortAt: `2026-07-21T10:${String(59 - index).padStart(2, '0')}:00.000000Z`,
      subject,
    }
  })
  const grouped = groupViewFeedRows({
    rows,
    endOfStream: true,
    limit: 10,
    grouping,
  })
  const actors = new FakeActorReader()
  const records = new FakeRecordReader()
  const { resolved } = resolvedFor(grouped.entries, certifiedRecordViews)
  const output = await new ViewHydratedFeedService(
    actors,
    records,
    imageUrls,
  ).getFeed(resolved)

  expect(grouped.entries).toHaveLength(1)
  expect(actors.calls).toEqual([[actorDid, ...subjectDids.slice(0, 10)]])
  expect(records.calls).toEqual([])
  expect(output.feed).toMatchObject([
    {
      $type: 'org.hypercerts.view.defs#groupView',
      kind: 'endorsement',
      anchor: 'actor',
      count: 15,
    },
  ])
  const group = output.feed[0]
  if (group?.$type !== 'org.hypercerts.view.defs#groupView') {
    throw new Error('Expected a groupView')
  }
  expect(group.subjects).toHaveLength(10)
  expect(
    group.subjects?.map((member) =>
      'did' in member.ref
        ? member.ref.did
        : 'uri' in member.ref
          ? member.ref.uri
          : '',
    ),
  ).toEqual(subjectDids.slice(0, 10))
  expect(output.actors).toHaveLength(11)
  expect(output.actors.map((actor) => actor.did)).not.toContain(subjectDids[14])
  expect(output.records).toEqual([])
  expectValidFeedOutput(output)
})

it('hydrates a subject-anchored group shared record and only capped actor DIDs', async () => {
  const grouping: ViewGroupingConfig = {
    window: 'hour',
    rules: [{ kind: 'project-follow', anchor: 'subject' }],
  }
  const projectUri =
    'at://did:plc:project01/org.hypercerts.collection/project01'
  const actorDids = Array.from(
    { length: 15 },
    (_, index) => `did:plc:follower${String(index + 1).padStart(2, '0')}`,
  )
  const rows: ViewFeedRow[] = actorDids.map((did, index) => {
    const actor = accountRef(did)
    const subject = recordRef(projectUri)
    if (actor === undefined || subject === undefined) {
      throw new Error('Expected valid actor DID and project URI')
    }
    return {
      uri: `at://${did}/app.certified.graph.entityFollow/${String(index)}`,
      cid,
      actorDid: actor.did,
      kind: 'project-follow',
      sortAt: `2026-07-21T10:${String(59 - index).padStart(2, '0')}:00.000000Z`,
      subject,
    }
  })
  const grouped = groupViewFeedRows({
    rows,
    endOfStream: true,
    limit: 10,
    grouping,
  })
  const actors = new FakeActorReader()
  const records = new FakeRecordReader()
  const { resolved } = resolvedFor(
    grouped.entries,
    followingActivityRecordViews,
  )
  const output = await new ViewHydratedFeedService(
    actors,
    records,
    imageUrls,
  ).getFeed(resolved)

  expect(actors.calls).toEqual([actorDids.slice(0, 10)])
  expect(records.calls).toEqual([[projectUri]])
  expect(output.records).toEqual([
    { $type: 'org.hypercerts.view.defs#recordViewBasic', uri: projectUri },
  ])
  expect(output.feed).toMatchObject([
    {
      $type: 'org.hypercerts.view.defs#groupView',
      kind: 'project-follow',
      anchor: 'subject',
      count: 15,
      actors: actorDids.slice(0, 10).map((did) => ({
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
    },
  ])
  expect(output.actors).toHaveLength(10)
  expectValidFeedOutput(output)
})
describe('defineSqlViewFeed', () => {
  it('preserves a feed-owned record hydrator on the built feed config', () => {
    type Row = QueryResultRow & { readonly uri: string }
    const hydrateRecords = vi.fn(() =>
      Promise.resolve({ records: new Map(), custom: new Map() }),
    )
    const feed = defineSqlViewFeed<Row>(
      { database: { query: () => Promise.resolve({ rows: [] }) } },
      {
        id: 'test-feed',
        description: 'Test feed',
        requiresViewer: false,
        paramsType: 'org.hypercerts.view.test#params',
        acceptedParams: [],
        supportedKinds: [],
        defaultLimit: 20,
        maxLimit: 50,
        recordViews: { shared: ['recordViewBasic'], custom: [] },
        hydrateRecords,
        parseParams: () => emptyParams,
        sql: 'SELECT 1',
        bind: () => [],
        mapRow: (row) => ({
          uri: row.uri,
          actorDid,
          kind: 'cert',
          sortAt: sortValue,
        }),
      },
    )

    expect(feed.hydrateRecords).toBe(hydrateRecords)
  })
})
