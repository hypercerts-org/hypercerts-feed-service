import { DEFAULT_VIEW_IMAGE_URLS } from '../src/views/image-urls.js'
import type { QueryResultRow } from 'pg'
import { LexServerAuthError } from '@atproto/lex-server'
import { createServer } from '@atproto/lex-server/nodejs'
import pino from 'pino'
import { describe, expect, it, vi } from 'vitest'

import { createApp, type AppViewServices } from '../src/app.js'
import type {
  OptionalServiceAuth,
  ServiceAuthCredentials,
} from '../src/auth/service-auth.js'
import type { DatabaseCompatibilityChecker } from '../src/database.js'
import { FeedError, FeedErrorCode } from '../src/feed/errors.js'
import { $output as skeletonOutput } from '../src/lexicons/org/hypercerts/view/getFeedSkeleton.js'
import { $output as feedOutput } from '../src/lexicons/org/hypercerts/view/getFeed.js'
import { Metrics } from '../src/metrics.js'
import { engagementView } from '../src/lexicons/org/hypercerts/view/defs.js'
import type { ViewActorReader } from '../src/views/actor-reader.js'
import type { ViewRecordReader } from '../src/views/record-reader.js'
import { ViewFeedRegistry } from '../src/views/registry.js'
import {
  createRegisteredViewRegistry,
  type ViewFeedDatabase,
} from '../src/views/registered.js'
import {
  ViewFeedSkeletonService,
  ViewHydratedFeedService,
} from '../src/views/service.js'
import type { ViewFeedConfig } from '../src/views/types.js'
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

const viewerDid = 'did:plc:ar7c4by46qjdydhdevvrndac'
const actorDid = 'did:plc:ewvi7nxzyoun6zhxrhs64oiz'
const uri = `at://${actorDid}/org.hypercerts.claim.activity/3kpn`
const cid = 'bafyreia3tbsfxe3cc75xrxyyn6qc42oupi73fxiox76prlyi5bpx7hr72u'
const sortValue = '2026-07-21T10:00:00.000000Z'
const createdAt = '2026-07-21T10:00:00.000Z'
const logger = pino({ enabled: false })
const skeletonPath = 'http://localhost/xrpc/org.hypercerts.view.getFeedSkeleton'
const hydratedPath = 'http://localhost/xrpc/org.hypercerts.view.getFeed'
const describePath = 'http://localhost/xrpc/org.hypercerts.view.describeViews'

type JsonObject = Record<string, unknown>

const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const compatibleDatabase: DatabaseCompatibilityChecker = {
  checkCompatibility: vi.fn(() => Promise.resolve({ compatible: true })),
}

class FakeViewQueryExecutor<Row extends QueryResultRow> {
  readonly calls: {
    readonly text: string
    readonly values: readonly unknown[]
  }[] = []

  constructor(private readonly responses: readonly (readonly Row[])[]) {}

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
  uri,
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

const fakeActors = (): ViewActorReader & {
  readonly calls: (readonly string[])[]
} => {
  const calls: (readonly string[])[] = []
  return {
    calls,
    getByDids: (dids) => {
      calls.push(dids)
      return Promise.resolve(
        new Map(
          dids.map((did) => [did, { did, isOrganization: did === actorDid }]),
        ),
      )
    },
  }
}

const fakeRecords = (): ViewRecordReader & {
  readonly calls: (readonly string[])[]
} => {
  const calls: (readonly string[])[] = []
  return {
    calls,
    getByUris: (uris) => {
      calls.push(uris)
      return Promise.resolve(
        new Map(
          uris.map((recordUri) => [
            recordUri,
            {
              uri: recordUri,
              cid,
              collection: 'org.hypercerts.claim.activity',
              record: {
                $type: 'org.hypercerts.claim.activity',
                title: 'Restore the watershed',
              },
            },
          ]),
        ),
      )
    },
  }
}

const buildViewApp = (
  options: {
    readonly responses?: readonly (readonly CertifiedNetworkViewQueryRow[])[]
    readonly auth?: OptionalServiceAuth
    readonly feed?: ViewFeedConfig
    readonly actors?: ViewActorReader
    readonly records?: ViewRecordReader
    readonly metrics?: Metrics
  } = {},
) => {
  const database = new FakeViewQueryExecutor<CertifiedNetworkViewQueryRow>(
    options.responses ?? [[]],
  )
  const feed = options.feed ?? createCertifiedNetworkFeed({ database }, [])
  const registry = new ViewFeedRegistry([feed])
  const actors = options.actors ?? fakeActors()
  const records = options.records ?? fakeRecords()
  const metrics = options.metrics ?? new Metrics()
  const views: AppViewServices = {
    registry,
    skeleton: new ViewFeedSkeletonService(),
    hydrated: new ViewHydratedFeedService(actors, records, imageUrls),
  }
  const app = createApp(
    compatibleDatabase,
    {
      views,
    },
    metrics,
    logger,
    options.auth,
  )
  return { app, database, actors, records, metrics, registry }
}

const post = (
  url: string,
  body: string,
  extraHeaders: HeadersInit = {},
): Request => {
  const headers = new Headers({ 'content-type': 'application/json' })
  new Headers(extraHeaders).forEach((value, key) => {
    headers.set(key, value)
  })
  return new Request(url, { method: 'POST', headers, body })
}

const viewRequest = (overrides: JsonObject = {}): Record<string, unknown> => ({
  feedId: CERTIFIED_NETWORK_FEED_ID,
  viewerDid,
  params: { $type: CERTIFIED_NETWORK_PARAMS_TYPE },
  ...overrides,
})

const expectErrorResponse = async (
  response: Response,
  expectedError: string,
  messageIncludes?: string,
): Promise<void> => {
  const value: unknown = await response.json()
  if (!isJsonObject(value)) throw new Error('Expected a JSON error object')
  expect(value.error).toBe(expectedError)
  if (messageIncludes === undefined) return
  if (typeof value.message !== 'string') {
    throw new Error('Expected the error response to include a message')
  }
  expect(value.message).toContain(messageIncludes)
}

const authRejectingBearer =
  (): OptionalServiceAuth =>
  ({ request }) => {
    if (!request.headers.has('authorization')) return Promise.resolve(undefined)
    return Promise.reject(
      new LexServerAuthError('AuthenticationRequired', 'Invalid bearer token', {
        Bearer: { error: 'InvalidToken' },
      }),
    )
  }

const credentialsFor = (
  did: ServiceAuthCredentials['did'],
): ServiceAuthCredentials => ({
  did,
  didDocument: { id: did },
  jwt: {
    header: { alg: 'ES256' },
    payload: {
      iss: did,
      aud: 'did:web:feed.example',
      exp: 1,
      lxm: 'org.hypercerts.view.getFeed',
    },
    message: new Uint8Array(),
    signature: new Uint8Array(),
  },
})

const imageUrls = DEFAULT_VIEW_IMAGE_URLS

describe('view HTTP routes', () => {
  it('serves public describeViews without authentication or feed queries', async () => {
    let queryCalls = 0
    const database: ViewFeedDatabase = {
      query: () => {
        queryCalls += 1
        return Promise.reject(
          new Error('describeViews must not query feed data'),
        )
      },
    }
    const registry = createRegisteredViewRegistry(database, {
      trustedQualityLabelerDids: [],
    })
    const app = createApp(
      compatibleDatabase,
      {
        views: {
          registry,
          skeleton: new ViewFeedSkeletonService(),
          hydrated: new ViewHydratedFeedService(
            fakeActors(),
            fakeRecords(),
            imageUrls,
          ),
        },
      },
      new Metrics(),
      logger,
      authRejectingBearer(),
    )

    const response = await app.fetch(
      new Request(describePath, {
        headers: { authorization: 'Bearer ignored-for-public-query' },
      }),
    )
    const body: unknown = await response.json()

    expect(response.status).toBe(200)
    expect(response.headers.get('access-control-allow-origin')).toBe('*')
    expect(body).toEqual(registry.describeViews())
    expect(isJsonObject(body) ? body.views : undefined).toHaveLength(2)
    expect(queryCalls).toBe(0)
  })

  it('rejects non-GET methods on describeViews without querying', async () => {
    const { app, database } = buildViewApp()

    const response = await app.fetch(
      post(describePath, JSON.stringify({ feedId: 'ignored' })),
    )

    expect(response.status).toBe(405)
    expect(response.headers.get('allow')).toBe('GET')
    await expect(response.json()).resolves.toEqual({
      error: 'InvalidRequest',
      message: 'This endpoint requires GET; change the HTTP method and retry.',
    })
    expect(database.calls).toEqual([])
  })

  it('serves getFeedSkeleton with selection only and a feed cursor', async () => {
    const actors = fakeActors()
    const records = fakeRecords()
    const { app, database } = buildViewApp({
      responses: [[certifiedRow(), certifiedRow({ uri: `${uri}-2` })]],
      actors,
      records,
    })

    const response = await app.fetch(
      post(skeletonPath, JSON.stringify(viewRequest({ limit: 1 })), {
        origin: 'https://certified.app',
      }),
    )
    const rawBody: unknown = await response.json()

    expect(response.status).toBe(200)
    expect(response.headers.get('access-control-allow-origin')).toBe('*')
    expect(response.headers.has('vary')).toBe(false)
    expect(database.calls).toHaveLength(1)
    expect(actors.calls).toEqual([])
    expect(records.calls).toEqual([])
    if (!isJsonObject(rawBody)) throw new Error('Expected JSON object')
    expect(Object.keys(rawBody).sort()).toEqual(['cursor', 'feed'])
    const feed = rawBody.feed
    expect(Array.isArray(feed)).toBe(true)
    if (!Array.isArray(feed)) throw new Error('Expected feed array')
    expect(feed).toHaveLength(1)
    expect(feed[0]).toMatchObject({
      $type: 'org.hypercerts.view.defs#itemView',
      uri,
      kind: 'cert',
      actor: {
        $type: 'org.hypercerts.view.defs#accountRef',
        did: actorDid,
      },
    })
    expect(typeof rawBody.cursor).toBe('string')
    expect(() => skeletonOutput.schema.parse(rawBody)).not.toThrow()
  })

  it('serves hydrated getFeed with actors and records in bounded batches', async () => {
    const actors = fakeActors()
    const records = fakeRecords()
    const { app, database } = buildViewApp({
      responses: [[certifiedRow()]],
      actors,
      records,
    })

    const response = await app.fetch(
      post(hydratedPath, JSON.stringify(viewRequest())),
    )
    const rawBody: unknown = await response.json()

    expect(response.status).toBe(200)
    expect(database.calls).toHaveLength(1)
    expect(actors.calls).toEqual([[actorDid]])
    expect(records.calls).toEqual([[uri]])
    expect(() => feedOutput.schema.parse(rawBody)).not.toThrow()
    if (!isJsonObject(rawBody)) throw new Error('Expected JSON object')
    expect(rawBody).toMatchObject({
      feed: [
        {
          $type: 'org.hypercerts.view.defs#itemView',
          uri,
        },
      ],
      actors: [
        {
          did: actorDid,
          isOrganization: true,
        },
      ],
      records: [
        {
          $type: 'org.hypercerts.view.defs#activityRecordView',
          uri,
          cid,
          title: 'Restore the watershed',
        },
      ],
    })
    expect('cursor' in rawBody).toBe(false)
  })

  it('serves following-activity engagementView records over HTTP with one combined hydration batch', async () => {
    const selectionCalls: (readonly unknown[])[] = []
    const baseFeed = createFollowingActivityFeed({
      database: {
        query: (_text: string, values: readonly unknown[] = []) => {
          selectionCalls.push(values)
          return Promise.resolve({
            rows: [
              {
                uri,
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
              } satisfies FollowingActivityViewQueryRow,
            ],
          })
        },
      },
    })
    const actors = fakeActors()
    const records = fakeRecords()
    const hydrationCalls: (readonly string[])[] = []
    const feed: ViewFeedConfig = {
      ...baseFeed,
      hydrateRecords: (uris) => {
        hydrationCalls.push(uris)
        return Promise.resolve({
          records: new Map(),
          custom: new Map(
            uris.map((recordUri) => [
              recordUri,
              { likeCount: 2, repostCount: 0, replyCount: 1 },
            ]),
          ),
        })
      },
    }
    const { app } = buildViewApp({
      feed,
      actors,
      records,
    })

    const response = await app.fetch(
      post(
        hydratedPath,
        JSON.stringify({
          feedId: FOLLOWING_ACTIVITY_FEED_ID,
          viewerDid,
          params: {
            $type: FOLLOWING_ACTIVITY_PARAMS_TYPE,
            kinds: ['update'],
          },
        }),
      ),
    )
    const rawBody: unknown = await response.json()

    expect(response.status).toBe(200)
    expect(selectionCalls).toHaveLength(1)
    expect(actors.calls).toEqual([[actorDid]])
    expect(hydrationCalls).toEqual([[uri]])
    expect(records.calls).toEqual([])
    expect(() => feedOutput.schema.parse(rawBody)).not.toThrow()
    expect(rawBody).toMatchObject({
      feed: [
        {
          $type: 'org.hypercerts.view.defs#itemView',
          uri,
          kind: 'update',
        },
      ],
      records: [
        {
          $type: engagementView.$type,
          uri,
          cid,
          likeCount: 2,
          repostCount: 0,
          replyCount: 1,
        },
      ],
    })
  })

  it('serves identical grouped rows over HTTP and hydrates only capped group refs', async () => {
    const subjectDids = Array.from(
      { length: 12 },
      (_, index) => `did:plc:subject${String(index + 1).padStart(2, '0')}`,
    )
    const rows = subjectDids.map((subjectDid, index) =>
      certifiedRow({
        uri: `at://${actorDid}/app.certified.badge.award/${String(index)}`,
        kind: 'endorsement',
        subject_did: subjectDid,
        sort_value: `2026-07-21T10:${String(59 - index).padStart(2, '0')}:00.000000Z`,
      }),
    )
    const actors = fakeActors()
    const records = fakeRecords()
    const { app, database } = buildViewApp({
      responses: [rows, rows],
      actors,
      records,
    })

    const skeletonResponse = await app.fetch(
      post(skeletonPath, JSON.stringify(viewRequest({ limit: 5 }))),
    )
    const skeletonBody: unknown = await skeletonResponse.json()
    const hydratedResponse = await app.fetch(
      post(hydratedPath, JSON.stringify(viewRequest({ limit: 5 }))),
    )
    const hydratedBody: unknown = await hydratedResponse.json()

    expect(skeletonResponse.status).toBe(200)
    expect(hydratedResponse.status).toBe(200)
    expect(database.calls).toHaveLength(2)
    expect(() => skeletonOutput.schema.parse(skeletonBody)).not.toThrow()
    expect(() => feedOutput.schema.parse(hydratedBody)).not.toThrow()
    if (!isJsonObject(skeletonBody) || !isJsonObject(hydratedBody)) {
      throw new Error('Expected JSON objects')
    }
    expect(hydratedBody.feed).toEqual(skeletonBody.feed)
    expect(skeletonBody.feed).toHaveLength(1)
    expect(hydratedBody.feed).toMatchObject([
      {
        $type: 'org.hypercerts.view.defs#groupView',
        kind: 'endorsement',
        anchor: 'actor',
        count: 12,
        actors: [
          {
            ref: {
              $type: 'org.hypercerts.view.defs#accountRef',
              did: actorDid,
            },
          },
        ],
        subjects: subjectDids.slice(0, 10).map((did) => ({
          ref: {
            $type: 'org.hypercerts.view.defs#accountRef',
            did,
          },
        })),
        from: '2026-07-21T10:48:00.000000Z',
        sortAt: '2026-07-21T10:59:00.000000Z',
      },
    ])
    expect(actors.calls).toEqual([[actorDid, ...subjectDids.slice(0, 10)]])
    expect(records.calls).toEqual([])
    if (!isJsonObject(hydratedBody) || !Array.isArray(hydratedBody.actors)) {
      throw new Error('Expected hydrated actors array')
    }
    expect(hydratedBody.actors).toHaveLength(11)
  })

  it.each(['hypercerts', 'maearth', 'certified.network', 'maearth.following'])(
    'rejects retired feedId %s on both POST procedures with UnsupportedFeed',
    async (feedId) => {
      for (const url of [skeletonPath, hydratedPath]) {
        const { app, database } = buildViewApp()

        const response = await app.fetch(
          post(url, JSON.stringify(viewRequest({ feedId }))),
        )

        expect(response.status).toBe(400)
        await expectErrorResponse(response, 'UnsupportedFeed', feedId)
        expect(database.calls).toEqual([])
      }
    },
  )

  it.each([
    ['skeleton', skeletonPath],
    ['hydrated', hydratedPath],
  ] as const)(
    'rejects missing viewerDid on anonymous %s with InvalidRequest',
    async (_label, url) => {
      const { app, database } = buildViewApp()
      const request = viewRequest()
      delete request.viewerDid

      const response = await app.fetch(post(url, JSON.stringify(request)))

      expect(response.status).toBe(400)
      await expectErrorResponse(
        response,
        'InvalidRequest',
        'required for anonymous requests',
      )
      expect(database.calls).toEqual([])
    },
  )

  it.each([
    ['skeleton', skeletonPath],
    ['hydrated', hydratedPath],
  ] as const)(
    'rejects wrong params $type on %s with InvalidRequest',
    async (_label, url) => {
      const { app, database } = buildViewApp()

      const response = await app.fetch(
        post(
          url,
          JSON.stringify(
            viewRequest({
              params: { $type: FOLLOWING_ACTIVITY_PARAMS_TYPE },
            }),
          ),
        ),
      )

      expect(response.status).toBe(400)
      await expectErrorResponse(response, 'InvalidRequest', '$type')
      expect(database.calls).toEqual([])
    },
  )

  it.each([
    [
      CERTIFIED_NETWORK_FEED_ID,
      CERTIFIED_NETWORK_PARAMS_TYPE,
      ['kinds', 'trustedEvaluators', 'organizationQuality'],
    ],
    [
      FOLLOWING_ACTIVITY_FEED_ID,
      FOLLOWING_ACTIVITY_PARAMS_TYPE,
      ['kinds', 'actorDid'],
    ],
  ] as const)(
    'names feed, expected $type, and accepted fields for %s params missing $type on both POST procedures',
    async (feedId, expectedParamsType, acceptedFields) => {
      for (const url of [skeletonPath, hydratedPath]) {
        let queryCalls = 0
        const database: ViewFeedDatabase = {
          query: () => {
            queryCalls += 1
            return Promise.reject(
              new Error('missing params $type must not query feed data'),
            )
          },
        }
        const registry = createRegisteredViewRegistry(database, {
          trustedQualityLabelerDids: [],
        })
        const app = createApp(
          compatibleDatabase,
          {
            views: {
              registry,
              skeleton: new ViewFeedSkeletonService(),
              hydrated: new ViewHydratedFeedService(
                fakeActors(),
                fakeRecords(),
                imageUrls,
              ),
            },
          },
          new Metrics(),
          logger,
        )

        const response = await app.fetch(
          post(
            url,
            JSON.stringify({
              feedId,
              viewerDid,
              params: {},
            }),
          ),
        )
        const body: unknown = await response.json()

        expect(response.status).toBe(400)
        if (!isJsonObject(body)) throw new Error('Expected an error object')
        expect(body.error).toBe('InvalidRequest')
        if (typeof body.message !== 'string') {
          throw new Error('Expected the error response to include a message')
        }
        expect(body.message).toContain(feedId)
        expect(body.message).toContain('params.$type')
        expect(body.message).toContain(expectedParamsType)
        for (const field of acceptedFields) {
          expect(body.message).toContain(field)
        }
        expect(queryCalls).toBe(0)
      }
    },
  )

  it.each([
    ['skeleton', skeletonPath],
    ['hydrated', hydratedPath],
  ] as const)(
    'rejects malformed bearer tokens on %s with AuthenticationRequired',
    async (_label, url) => {
      const { app, database } = buildViewApp({
        auth: authRejectingBearer(),
      })
      const token = 'Bearer malformed-token'

      const response = await app.fetch(
        post(url, JSON.stringify(viewRequest()), { authorization: token }),
      )
      const body = await response.text()

      expect(response.status).toBe(401)
      expect(body).not.toContain(token)
      expect(database.calls).toEqual([])
    },
  )

  it.each([
    ['malformed cursor', 'not base64url!'],
    [
      'other-feed cursor',
      Buffer.from(
        JSON.stringify({
          version: 1,
          feedId: 'following-activity',
          value: { value: sortValue, uri },
        }),
      ).toString('base64url'),
    ],
  ] as const)(
    'rejects a %s with InvalidCursor 400 before querying',
    async (_label, cursor) => {
      const { app, database } = buildViewApp()

      const response = await app.fetch(
        post(hydratedPath, JSON.stringify(viewRequest({ cursor }))),
      )

      expect(response.status).toBe(400)
      await expectErrorResponse(response, 'InvalidCursor')
      expect(database.calls).toEqual([])
    },
  )

  it.each([
    ['getFeedSkeleton', skeletonPath, 'org.hypercerts.view.getFeedSkeleton'],
    ['getFeed', hydratedPath, 'org.hypercerts.view.getFeed'],
  ] as const)(
    'normalizes Lexicon validation failures for %s',
    async (_label, url, nsid) => {
      const { app, database } = buildViewApp()

      const response = await app.fetch(post(url, '{}'))

      expect(response.status).toBe(400)
      await expectErrorResponse(response, 'InvalidRequest', nsid)
      expect(database.calls).toEqual([])
    },
  )

  it.each([
    ['skeleton', skeletonPath],
    ['hydrated', hydratedPath],
  ] as const)(
    'rejects malformed JSON and oversized bodies on %s without querying',
    async (_label, url) => {
      const { app, database } = buildViewApp()

      const malformed = await app.fetch(post(url, '{'))
      expect(malformed.status).toBe(400)
      expect(malformed.headers.get('access-control-allow-origin')).toBe('*')
      await expectErrorResponse(malformed, 'InvalidRequest', 'not valid JSON')

      const oversized = await app.fetch(
        new Request(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'content-length': String(64 * 1024 + 1),
          },
          body: '{}',
        }),
      )
      expect(oversized.status).toBe(413)
      expect(oversized.headers.get('access-control-allow-origin')).toBe('*')
      await expect(oversized.json()).resolves.toEqual({
        error: 'InvalidRequest',
        message:
          'Request body exceeds the 65536-byte limit; remove unnecessary feed parameters or other fields before retrying.',
      })
      expect(database.calls).toEqual([])
    },
  )

  it.each([
    ['skeleton', skeletonPath],
    ['hydrated', hydratedPath],
  ] as const)(
    'rejects non-POST methods on %s and allows CORS preflight',
    async (_label, url) => {
      const { app, database } = buildViewApp()

      const wrongMethod = await app.fetch(new Request(url))
      expect(wrongMethod.status).toBe(405)
      expect(wrongMethod.headers.get('allow')).toBe('POST')

      const preflight = await app.fetch(
        new Request(url, {
          method: 'OPTIONS',
          headers: {
            origin: 'https://certified.app',
            'access-control-request-method': 'POST',
            'access-control-request-headers': 'content-type, authorization',
          },
        }),
      )
      expect(preflight.status).toBe(204)
      expect(preflight.headers.get('access-control-allow-origin')).toBe('*')
      expect(preflight.headers.get('access-control-allow-methods')).toBe('POST')
      expect(preflight.headers.get('access-control-allow-headers')).toBe(
        'content-type, authorization',
      )
      expect(database.calls).toEqual([])
    },
  )

  it('serves CORS preflight for describeViews GET requests', async () => {
    const { app, database } = buildViewApp()

    const preflight = await app.fetch(
      new Request(describePath, {
        method: 'OPTIONS',
        headers: {
          origin: 'https://certified.app',
          'access-control-request-method': 'GET',
        },
      }),
    )
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-methods')).toBe('GET')

    const wrongPreflight = await app.fetch(
      new Request(describePath, {
        method: 'OPTIONS',
        headers: {
          origin: 'https://certified.app',
          'access-control-request-method': 'POST',
        },
      }),
    )
    expect(wrongPreflight.status).toBe(400)
    await expectErrorResponse(
      wrongPreflight,
      'InvalidRequest',
      'must request GET',
    )
    expect(database.calls).toEqual([])
  })

  it('binds authenticated omitted viewerDid to the verified issuer', async () => {
    let receivedViewer: string | undefined
    const baseFeed = createCertifiedNetworkFeed(
      { database: new FakeViewQueryExecutor<CertifiedNetworkViewQueryRow>([]) },
      [],
    )
    const feed: ViewFeedConfig = {
      ...baseFeed,
      loadPage: (request) => {
        receivedViewer = request.viewerDid
        return Promise.resolve({ rows: [] })
      },
    }
    const { app } = buildViewApp({
      feed,
      auth: () => Promise.resolve(credentialsFor(viewerDid)),
      responses: [],
    })
    const request = viewRequest()
    delete request.viewerDid

    const response = await app.fetch(
      post(hydratedPath, JSON.stringify(request), {
        authorization: 'Bearer trusted-token',
      }),
    )

    expect(response.status).toBe(200)
    expect(receivedViewer).toBe(viewerDid)
  })

  it('records bounded route labels and error metrics for view routes', async () => {
    const metrics = new Metrics()
    const { app } = buildViewApp({ metrics })

    await app.fetch(
      post(
        skeletonPath,
        JSON.stringify(viewRequest({ feedId: 'not-registered' })),
      ),
    )
    const metricText = await metrics.registry.metrics()

    expect(metricText).toContain('route="view_feed_skeleton"')
    expect(metricText).toContain('error="UnsupportedFeed"')
    expect(metricText).not.toContain(viewerDid)
  })

  it('rejects invalid service output with a stable InternalError', async () => {
    const baseFeed = createCertifiedNetworkFeed(
      { database: new FakeViewQueryExecutor<CertifiedNetworkViewQueryRow>([]) },
      [],
    )
    const feed: ViewFeedConfig = {
      ...baseFeed,
      loadPage: () =>
        Promise.resolve({
          rows: [
            {
              type: 'item',
              row: {
                uri: 'not-an-at-uri',
                actorDid,
                kind: 'cert',
                sortAt: sortValue,
              },
            },
          ],
        }),
    }
    const { app, metrics } = buildViewApp({ feed })

    const response = await app.fetch(
      post(hydratedPath, JSON.stringify(viewRequest())),
    )
    const body = await response.text()

    expect(response.status).toBe(500)
    expect(body).not.toContain('not-an-at-uri')
    expect(JSON.parse(body)).toMatchObject({ error: 'InternalError' })
    const metricText = await metrics.registry.metrics()
    expect(metricText).toContain('route="view_feed_hydrated"')
    expect(metricText).toContain('error="InternalError"')
  })

  it('maps service FeedErrors with their status, counted once and without the cause', async () => {
    const baseFeed = createCertifiedNetworkFeed(
      { database: new FakeViewQueryExecutor<CertifiedNetworkViewQueryRow>([]) },
      [],
    )
    const feed: ViewFeedConfig = {
      ...baseFeed,
      loadPage: () =>
        Promise.reject(
          new FeedError(
            FeedErrorCode.InvalidRequest,
            'Bad view request.',
            422,
            { cause: new Error('secret database detail') },
          ),
        ),
    }
    const { app, metrics } = buildViewApp({ feed })

    const response = await app.fetch(
      post(skeletonPath, JSON.stringify(viewRequest())),
    )

    expect(response.status).toBe(422)
    await expect(response.json()).resolves.toEqual({
      error: 'InvalidRequest',
      message: 'Bad view request.',
    })
    expect(await metrics.registry.metrics()).toContain(
      'hypercerts_feed_errors_total{error="InvalidRequest"} 1',
    )
  })

  it('redacts unknown failures', async () => {
    const baseFeed = createCertifiedNetworkFeed(
      { database: new FakeViewQueryExecutor<CertifiedNetworkViewQueryRow>([]) },
      [],
    )
    const feed: ViewFeedConfig = {
      ...baseFeed,
      loadPage: () => Promise.reject(new Error('secret query failure')),
    }
    const { app } = buildViewApp({ feed })

    const response = await app.fetch(
      post(hydratedPath, JSON.stringify(viewRequest())),
    )
    const body = await response.text()

    expect(response.status).toBe(500)
    expect(body).not.toContain('secret query failure')
    expect(JSON.parse(body)).toMatchObject({ error: 'InternalError' })
  })

  it('keeps authentication usable after a real HTTP POST body has been read', async () => {
    const { app } = buildViewApp({
      auth: ({ request }) => {
        request.signal.throwIfAborted()
        expect(request.headers.get('authorization')).toBe('Bearer test-token')
        return Promise.resolve(credentialsFor(viewerDid))
      },
    })
    const server = createServer(app)
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })

    try {
      const address = server.address()
      if (address === null || typeof address === 'string') {
        throw new Error('Expected a TCP test server address')
      }
      const response = await fetch(
        `http://127.0.0.1:${String(address.port)}/xrpc/org.hypercerts.view.getFeedSkeleton`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: 'Bearer test-token',
          },
          body: JSON.stringify(viewRequest()),
        },
      )
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toEqual({ feed: [] })
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error !== undefined) reject(error)
          else resolve()
        })
      })
    }
  })

  it('cancels and rejects an oversized streamed body', async () => {
    const { app, database } = buildViewApp()
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(64 * 1024 + 1))
      },
      cancel,
    })

    const response = await app.fetch(
      new Request(hydratedPath, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        duplex: 'half',
      } as RequestInit & { duplex: 'half' }),
    )

    expect(response.status).toBe(413)
    expect(cancel).toHaveBeenCalledWith('request body limit exceeded')
    expect(database.calls).toEqual([])
  })

  it.each([
    ['missing requested method', {}, 'must request POST'],
    [
      'unsupported requested method',
      { 'access-control-request-method': 'GET' },
      'must request POST',
    ],
    [
      'unsupported requested header',
      {
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type, x-request-id',
      },
      'unsupported header',
    ],
  ] as const)(
    'rejects a preflight with %s',
    async (_label, headers, message) => {
      const { app, metrics } = buildViewApp()

      const response = await app.fetch(
        new Request(hydratedPath, { method: 'OPTIONS', headers }),
      )

      expect(response.status).toBe(400)
      expect(response.headers.get('access-control-allow-origin')).toBe('*')
      await expectErrorResponse(response, 'InvalidRequest', message)
      expect(await metrics.registry.metrics()).toContain(
        'hypercerts_feed_errors_total{error="InvalidRequest"} 1',
      )
    },
  )
})

describe('operational HTTP routes', () => {
  const serviceDid = 'did:web:dev.feed.hypercerts.dev'
  const operationalApp = (
    did?: string,
    database: DatabaseCompatibilityChecker = compatibleDatabase,
  ) => {
    const metrics = new Metrics()
    return {
      metrics,
      app: createApp(database, {}, metrics, logger, undefined, did),
    }
  }

  it('describes the service at the GET-only root route', async () => {
    const { app, metrics } = operationalApp()

    const response = await app.fetch(new Request('http://localhost/'))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    await expect(response.json()).resolves.toEqual({
      name: 'Hypercerts Views Service',
      description: 'Read-only Hypercerts views over XRPC.',
      endpoints: [
        '/xrpc/org.hypercerts.view.getFeedSkeleton',
        '/xrpc/org.hypercerts.view.getFeed',
        '/xrpc/org.hypercerts.view.describeViews',
      ],
    })
    expect(await metrics.registry.metrics()).toContain('route="root"')

    const wrongMethod = await app.fetch(post('http://localhost/', '{}'))
    expect(wrongMethod.status).toBe(405)
    expect(wrongMethod.headers.get('allow')).toBe('GET')
  })

  it('publishes the configured did:web rather than the request hostname', async () => {
    const { app } = operationalApp(serviceDid)

    const response = await app.fetch(
      new Request('https://other.example/.well-known/did.json'),
    )
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      id: serviceDid,
      service: [
        {
          id: '#hypercerts_views',
          type: 'HypercertsViewsService',
          serviceEndpoint: 'https://dev.feed.hypercerts.dev',
        },
      ],
    })

    const wrongMethod = await app.fetch(
      post('https://other.example/.well-known/did.json', '{}'),
    )
    expect(wrongMethod.status).toBe(405)
    expect(wrongMethod.headers.get('allow')).toBe('GET')
  })

  it('does not publish a did:web document for a non-web DID', async () => {
    const { app } = operationalApp(viewerDid)

    const response = await app.fetch(
      new Request('http://localhost/.well-known/did.json'),
    )

    expect(response.status).toBe(404)
  })

  it('serves health and readiness status for a compatible database', async () => {
    const { app } = operationalApp()

    const health = await app.fetch(new Request('http://localhost/health'))
    const ready = await app.fetch(new Request('http://localhost/ready'))

    expect(health.status).toBe(200)
    await expect(health.json()).resolves.toEqual({ status: 'ok' })
    expect(ready.status).toBe(200)
    await expect(ready.json()).resolves.toEqual({ status: 'ready' })
  })

  it('reports readiness failures without marking the process unhealthy', async () => {
    const { app } = operationalApp(undefined, {
      checkCompatibility: () =>
        Promise.resolve({ compatible: false, reason: 'not compatible' }),
    })

    const health = await app.fetch(new Request('http://localhost/health'))
    const ready = await app.fetch(new Request('http://localhost/ready'))

    expect(health.status).toBe(200)
    await expect(health.json()).resolves.toEqual({ status: 'ok' })
    expect(ready.status).toBe(503)
    await expect(ready.json()).resolves.toMatchObject({
      status: 'not_ready',
      reason: 'not compatible',
    })
  })

  it('keeps operational routes out of CORS and feed error metrics', async () => {
    const { app, metrics } = operationalApp()

    for (const path of ['/health', '/ready']) {
      const response = await app.fetch(
        post(`http://localhost${path}`, '{}', {
          origin: 'https://certified.app',
        }),
      )
      expect(response.status).toBe(405)
      expect(response.headers.has('access-control-allow-origin')).toBe(false)
    }

    expect(await metrics.registry.metrics()).not.toContain(
      'hypercerts_feed_errors_total{error="InvalidRequest"}',
    )
  })

  it('does not expose metrics and bounds the method label', async () => {
    const { app, metrics } = operationalApp()

    const response = await app.fetch(new Request('http://localhost/metrics'))
    await app.fetch(new Request('http://localhost/x', { method: 'BREW' }))
    const metricText = await metrics.registry.metrics()

    expect(response.status).toBe(404)
    expect(metricText).toContain('method="OTHER"')
    expect(metricText).not.toContain('method="BREW"')
  })
})
