import { describe, expect, it } from 'vitest'

import type { ServiceAuthCredentials } from '../src/auth/service-auth.js'
import { encodeCursor, timestampUriCursor } from '../src/feed/cursor.js'
import { FeedError, FeedErrorCode } from '../src/feed/errors.js'
import { resolveViewFeedRequest } from '../src/views/request.js'
import { ViewFeedRegistry } from '../src/views/registry.js'
import {
  createRegisteredViewRegistry,
  type ViewFeedDatabase,
} from '../src/views/registered.js'
import type {
  NormalizedViewParams,
  ViewFeedConfig,
} from '../src/views/types.js'
import {
  CERTIFIED_NETWORK_FEED_ID,
  CERTIFIED_NETWORK_PARAMS_TYPE,
  createCertifiedNetworkFeed,
  type CertifiedNetworkViewParams,
} from '../views/certified-network/config.js'
import {
  FOLLOWING_ACTIVITY_FEED_ID,
  FOLLOWING_ACTIVITY_PARAMS_TYPE,
  createFollowingActivityFeed,
  type FollowingActivityViewParams,
} from '../views/following-activity/config.js'

const viewerDid = 'did:plc:ar7c4by46qjdydhdevvrndac'
const otherDid = 'did:plc:ewvi7nxzyoun6zhxrhs64oiz'
const evaluatorDid = 'did:plc:ragtjsm2j2vknwkz3zp4oxrd'
const targetUri = `at://${otherDid}/org.hypercerts.claim.activity/target`
const sortValue = '2026-07-21T10:00:00.000000Z'
const noQueryDatabase: ViewFeedDatabase = {
  query: () =>
    Promise.reject(
      new Error('view request resolution must not query the database'),
    ),
}

const baseRegistry = (): ViewFeedRegistry =>
  createRegisteredViewRegistry(noQueryDatabase, {
    trustedQualityLabelerDids: [],
  })

const publicRegistry = (): ViewFeedRegistry => {
  const certified = baseRegistry().get(CERTIFIED_NETWORK_FEED_ID)
  const publicFeed: ViewFeedConfig = {
    ...certified,
    id: 'certified.public',
    requiresViewer: false,
  }
  return new ViewFeedRegistry([publicFeed])
}

const credentialsFor = (did: typeof viewerDid): ServiceAuthCredentials => ({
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

const resolve = (
  input: unknown,
  registry: ViewFeedRegistry = baseRegistry(),
  credentials?: ServiceAuthCredentials,
) =>
  resolveViewFeedRequest(input, {
    registry,
    ...(credentials === undefined ? {} : { credentials }),
  })

const caughtError = (action: () => unknown): unknown => {
  try {
    action()
  } catch (error) {
    return error
  }
  return undefined
}

const expectFeedError = (
  action: () => unknown,
  expected: { readonly code: FeedErrorCode; readonly status: number },
): FeedError => {
  const error = caughtError(action)
  expect(error).toBeInstanceOf(FeedError)
  if (!(error instanceof FeedError)) throw new Error('Expected FeedError')
  expect(error).toMatchObject(expected)
  expect(error.message).not.toBe('')
  return error
}

const certifiedRequest = (
  overrides: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> => ({
  feedId: CERTIFIED_NETWORK_FEED_ID,
  viewerDid,
  params: { $type: CERTIFIED_NETWORK_PARAMS_TYPE },
  ...overrides,
})

const certifiedParams = (
  fields: Readonly<Record<string, unknown>>,
): Record<string, unknown> => ({
  $type: CERTIFIED_NETWORK_PARAMS_TYPE,
  ...fields,
})

const followingRequest = (
  overrides: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> => ({
  feedId: FOLLOWING_ACTIVITY_FEED_ID,
  viewerDid,
  params: { $type: FOLLOWING_ACTIVITY_PARAMS_TYPE },
  ...overrides,
})

const followingActivityParams = (
  fields: Readonly<Record<string, unknown>>,
): Record<string, unknown> => ({
  $type: FOLLOWING_ACTIVITY_PARAMS_TYPE,
  ...fields,
})

const uniqueEvaluatorDids = (count: number): string[] =>
  Array.from(
    { length: count },
    (_, index) => `did:plc:evaluator${String(index).padStart(3, '0')}`,
  )

type SharedParamsFeedFields = Exclude<keyof NormalizedViewParams, 'kinds'>
const sharedParamsHaveNoFeedSpecificFields: SharedParamsFeedFields extends never
  ? true
  : never = true

const noQueryViewDatabase = {
  query: () =>
    Promise.reject(
      new Error('params normalization must not query the database'),
    ),
}

describe('view params ownership', () => {
  it('keeps feed-specific fields off the shared normalized params type', () => {
    expect(sharedParamsHaveNoFeedSpecificFields).toBe(true)
  })

  it('lets each feed config own its normalized params type and parser', () => {
    const certifiedFeed = createCertifiedNetworkFeed(
      { database: noQueryViewDatabase },
      [],
    )
    const certifiedParams: CertifiedNetworkViewParams =
      certifiedFeed.parseParams({
        $type: CERTIFIED_NETWORK_PARAMS_TYPE,
        kinds: ['cert'],
        trustedEvaluators: [evaluatorDid],
      })
    expect(certifiedParams).toEqual({
      kinds: ['cert'],
      trustedEvaluators: [evaluatorDid],
    })

    const followingFeed = createFollowingActivityFeed({
      database: noQueryViewDatabase,
    })
    const followingParams: FollowingActivityViewParams =
      followingFeed.parseParams({
        $type: FOLLOWING_ACTIVITY_PARAMS_TYPE,
        actorDid: otherDid,
      })
    expect(followingParams).toEqual({
      kinds: [],
      actorDid: otherDid,
    })
  })
})

describe('view request feed dispatch and wrapper shape', () => {
  it.each([
    'hypercerts',
    'maearth',
    'certified.network',
    'maearth.following',
    'future.unknown',
  ])('rejects retired or unknown feedId %s with UnsupportedFeed', (feedId) => {
    const error = expectFeedError(
      () =>
        resolve(
          certifiedRequest({
            feedId,
          }),
        ),
      { code: FeedErrorCode.UnsupportedFeed, status: 400 },
    )

    expect(error.message).toContain(JSON.stringify(feedId))
    expect(error.message).toContain(CERTIFIED_NETWORK_FEED_ID)
    expect(error.message).toContain(FOLLOWING_ACTIVITY_FEED_ID)
  })

  it.each([null, [], 'request', 42])(
    'rejects a non-object request body %j',
    (body) => {
      const error = expectFeedError(() => resolve(body), {
        code: FeedErrorCode.InvalidRequest,
        status: 400,
      })
      expect(error.message).toContain('feedId')
    },
  )

  it.each([undefined, 42, {}, null])(
    'rejects a missing or non-string feedId %j',
    (feedId) => {
      const error = expectFeedError(() => resolve({ feedId, viewerDid }), {
        code: FeedErrorCode.InvalidRequest,
        status: 400,
      })
      expect(error.message).toContain('feedId')
    },
  )

  it('resolves a feed-owned custom params parser and preserves custom fields', () => {
    interface CustomViewParams extends NormalizedViewParams {
      readonly customFilter: string
    }
    const customFeed: ViewFeedConfig<CustomViewParams> = {
      id: 'custom.feed',
      description: 'Custom feed with feed-owned params parser',
      requiresViewer: false,
      paramsType: 'org.hypercerts.view.custom#customParams',
      acceptedParams: [
        { name: 'customFilter', description: 'Custom feed filter.' },
      ],
      supportedKinds: [],
      defaultLimit: 3,
      maxLimit: 10,
      recordViews: { shared: [], custom: [] },
      parseParams: (rawParams) => ({
        kinds: [],
        customFilter:
          typeof rawParams.customFilter === 'string'
            ? rawParams.customFilter.trim()
            : '',
      }),
      loadPage: () => Promise.resolve({ rows: [] }),
    }
    const registry = new ViewFeedRegistry([customFeed])

    const resolved = resolve(
      {
        feedId: 'custom.feed',
        params: {
          $type: 'org.hypercerts.view.custom#customParams',
          customFilter: '  recent  ',
        },
      },
      registry,
    )

    expect(resolved.feed.id).toBe('custom.feed')
    expect(resolved.request.params).toEqual({
      kinds: [],
      customFilter: 'recent',
    })
    expect(resolved.request.limit).toBe(3)
  })

  it('rejects unknown top-level request fields with accepted field names', () => {
    const error = expectFeedError(
      () => resolve(certifiedRequest({ unexpected: true })),
      { code: FeedErrorCode.InvalidRequest, status: 400 },
    )

    expect(error.message).toContain('"unexpected"')
    expect(error.message).toContain(CERTIFIED_NETWORK_FEED_ID)
    for (const field of ['feedId', 'viewerDid', 'params', 'limit', 'cursor']) {
      expect(error.message).toContain(field)
    }
  })
})

describe('view request viewer resolution', () => {
  it('resolves a valid anonymous viewerDid and defaults limit and params', () => {
    const resolved = resolve(certifiedRequest())

    expect(resolved.feed.id).toBe(CERTIFIED_NETWORK_FEED_ID)
    expect(resolved.request).toEqual({
      viewerDid,
      params: { kinds: [], trustedEvaluators: [] },
      limit: 20,
    })
    expect('cursor' in resolved.request).toBe(false)
  })

  it('resolves both registered feeds with their feed-specific params', () => {
    const following = resolve(
      followingRequest({
        params: followingActivityParams({ actorDid: otherDid }),
      }),
    )

    expect(following.feed.id).toBe(FOLLOWING_ACTIVITY_FEED_ID)
    expect(following.request).toEqual({
      viewerDid,
      params: {
        kinds: [],
        actorDid: otherDid,
      },
      limit: 20,
    })
  })

  it.each(['not-a-did', '', 123, null])(
    'rejects malformed anonymous viewerDid %j with InvalidRequest',
    (badViewerDid) => {
      const error = expectFeedError(
        () => resolve(certifiedRequest({ viewerDid: badViewerDid })),
        { code: FeedErrorCode.InvalidRequest, status: 400 },
      )

      expect(error.message).toContain('viewerDid')
      expect(error.message).toContain('valid DID')
      expect(error.message).toContain(CERTIFIED_NETWORK_FEED_ID)
    },
  )

  it('rejects missing viewerDid for anonymous viewer-scoped requests', () => {
    const error = expectFeedError(
      () =>
        resolve({
          feedId: CERTIFIED_NETWORK_FEED_ID,
          params: { $type: CERTIFIED_NETWORK_PARAMS_TYPE },
        }),
      { code: FeedErrorCode.InvalidRequest, status: 400 },
    )

    expect(error.message).toContain('viewerDid')
    expect(error.message).toContain('service-auth')
    expect(error.message).toContain(CERTIFIED_NETWORK_FEED_ID)
  })

  it('uses the verified service-auth issuer when viewerDid is omitted', () => {
    const resolved = resolve(
      {
        feedId: CERTIFIED_NETWORK_FEED_ID,
        params: { $type: CERTIFIED_NETWORK_PARAMS_TYPE },
      },
      baseRegistry(),
      credentialsFor(viewerDid),
    )

    expect(resolved.request.viewerDid).toBe(viewerDid)
  })

  it('accepts a matching viewerDid with verified service-auth credentials', () => {
    const resolved = resolve(
      certifiedRequest({ viewerDid }),
      baseRegistry(),
      credentialsFor(viewerDid),
    )

    expect(resolved.request.viewerDid).toBe(viewerDid)
  })

  it('rejects a viewerDid that mismatches the verified service-auth issuer', () => {
    const error = expectFeedError(
      () =>
        resolve(
          certifiedRequest({ viewerDid: otherDid }),
          baseRegistry(),
          credentialsFor(viewerDid),
        ),
      { code: FeedErrorCode.InvalidRequest, status: 400 },
    )

    expect(error.message).toContain('viewerDid')
    expect(error.message).toContain('does not match')
    expect(error.message).toContain(CERTIFIED_NETWORK_FEED_ID)
  })

  it('rejects malformed viewerDid even when credentials are present', () => {
    const error = expectFeedError(
      () =>
        resolve(
          certifiedRequest({ viewerDid: 'not-a-did' }),
          baseRegistry(),
          credentialsFor(viewerDid),
        ),
      { code: FeedErrorCode.InvalidRequest, status: 400 },
    )
    expect(error.message).toContain('viewerDid')
    expect(error.message).toContain('valid DID')
  })

  it('rejects a viewerDid mismatch even when the feed does not require a viewer', () => {
    const error = expectFeedError(
      () =>
        resolve(
          {
            feedId: 'certified.public',
            viewerDid: otherDid,
            params: { $type: CERTIFIED_NETWORK_PARAMS_TYPE },
          },
          publicRegistry(),
          credentialsFor(viewerDid),
        ),
      { code: FeedErrorCode.InvalidRequest, status: 400 },
    )

    expect(error.message).toContain('viewerDid')
    expect(error.message).toContain('does not match')
    expect(error.message).toContain('certified.public')
  })

  it('allows requiresViewer false requests without viewer identity', () => {
    const resolved = resolve(
      {
        feedId: 'certified.public',
        params: { $type: CERTIFIED_NETWORK_PARAMS_TYPE },
      },
      publicRegistry(),
    )

    expect(resolved.request.params).toEqual({
      kinds: [],
      trustedEvaluators: [],
    })
    expect(resolved.request.viewerDid).toBeUndefined()
    expect('viewerDid' in resolved.request).toBe(false)
  })

  it('still resolves a supplied anonymous viewerDid for requiresViewer false feeds', () => {
    const resolved = resolve(
      {
        feedId: 'certified.public',
        viewerDid,
        params: { $type: CERTIFIED_NETWORK_PARAMS_TYPE },
      },
      publicRegistry(),
    )
    expect(resolved.request.viewerDid).toBe(viewerDid)
  })

  it('resolves credentials for requiresViewer false feeds', () => {
    const resolved = resolve(
      {
        feedId: 'certified.public',
        params: { $type: CERTIFIED_NETWORK_PARAMS_TYPE },
      },
      publicRegistry(),
      credentialsFor(viewerDid),
    )
    expect(resolved.request.viewerDid).toBe(viewerDid)
  })
})

describe('view request params validation', () => {
  it('requires params for feeds that declare paramsType', () => {
    const error = expectFeedError(
      () =>
        resolve({
          feedId: CERTIFIED_NETWORK_FEED_ID,
          viewerDid,
        }),
      { code: FeedErrorCode.InvalidRequest, status: 400 },
    )

    expect(error.message).toContain(CERTIFIED_NETWORK_FEED_ID)
    expect(error.message).toContain(CERTIFIED_NETWORK_PARAMS_TYPE)
    for (const field of ['kinds', 'trustedEvaluators', 'organizationQuality']) {
      expect(error.message).toContain(field)
    }
  })

  it.each([[], 'params', null, 42])(
    'rejects non-object params %j',
    (params) => {
      const error = expectFeedError(
        () => resolve(certifiedRequest({ params })),
        { code: FeedErrorCode.InvalidRequest, status: 400 },
      )
      expect(error.message).toContain('params')
      expect(error.message).toContain(CERTIFIED_NETWORK_FEED_ID)
    },
  )

  it('rejects missing and non-string params.$type', () => {
    for (const params of [{ kinds: [] }, { $type: 42 }]) {
      const error = expectFeedError(
        () => resolve(certifiedRequest({ params })),
        { code: FeedErrorCode.InvalidRequest, status: 400 },
      )
      expect(error.message).toContain('$type')
      expect(error.message).toContain(CERTIFIED_NETWORK_FEED_ID)
      expect(error.message).toContain(CERTIFIED_NETWORK_PARAMS_TYPE)
      expect(error.message).toContain(
        'accepted fields (kinds, trustedEvaluators, organizationQuality)',
      )
    }
  })

  it('rejects a mismatched params.$type naming the expected feed type', () => {
    const error = expectFeedError(
      () =>
        resolve(
          certifiedRequest({
            params: { $type: FOLLOWING_ACTIVITY_PARAMS_TYPE },
          }),
        ),
      { code: FeedErrorCode.InvalidRequest, status: 400 },
    )

    expect(error.message).toContain(FOLLOWING_ACTIVITY_PARAMS_TYPE)
    expect(error.message).toContain(CERTIFIED_NETWORK_FEED_ID)
    expect(error.message).toContain(CERTIFIED_NETWORK_PARAMS_TYPE)
    expect(error.message).toContain(
      'accepted fields (kinds, trustedEvaluators, organizationQuality)',
    )
  })

  it('rejects unknown params fields with accepted field names', () => {
    const certified = expectFeedError(
      () =>
        resolve(
          certifiedRequest({
            params: certifiedParams({ actorDid: viewerDid }),
          }),
        ),
      { code: FeedErrorCode.InvalidRequest, status: 400 },
    )
    expect(certified.message).toContain('"actorDid"')
    expect(certified.message).toContain(CERTIFIED_NETWORK_FEED_ID)
    for (const field of ['kinds', 'trustedEvaluators', 'organizationQuality']) {
      expect(certified.message).toContain(field)
    }

    const following = expectFeedError(
      () =>
        resolve(
          followingRequest({
            params: followingActivityParams({
              trustedEvaluators: [evaluatorDid],
            }),
          }),
        ),
      { code: FeedErrorCode.InvalidRequest, status: 400 },
    )
    expect(following.message).toContain('"trustedEvaluators"')
    expect(following.message).toContain(FOLLOWING_ACTIVITY_FEED_ID)
    expect(following.message).toContain('kinds')
    expect(following.message).toContain('actorDid')
  })

  it('normalizes omitted kinds to empty and preserves deduped order', () => {
    const empty = resolve(certifiedRequest())
    expect(empty.request.params.kinds).toEqual([])

    const deduped = resolve(
      certifiedRequest({
        params: certifiedParams({
          kinds: ['endorsement', 'cert', 'endorsement', 'collection'],
        }),
      }),
    )
    expect(deduped.request.params.kinds).toEqual([
      'endorsement',
      'cert',
      'collection',
    ])
  })

  it('deduplicates repeated kinds before enforcing the 16-kind cap', () => {
    const repeated = Array.from(
      { length: 17 },
      (_, index) => ['cert', 'collection', 'endorsement'][index % 3],
    )
    const resolved = resolve(
      certifiedRequest({
        params: certifiedParams({ kinds: repeated }),
      }),
    )
    expect(resolved.request.params.kinds).toEqual([
      'cert',
      'collection',
      'endorsement',
    ])

    const uniqueUnsupported = Array.from(
      { length: 17 },
      (_, index) => `unknown-${String(index)}`,
    )
    const error = expectFeedError(
      () =>
        resolve(
          certifiedRequest({
            params: certifiedParams({ kinds: uniqueUnsupported }),
          }),
        ),
      { code: FeedErrorCode.InvalidRequest, status: 422 },
    )
    expect(error.message).toContain('17 unique values')
    expect(error.message).toContain('maximum of 16')
  })

  it('rejects unsupported kinds and lists supported kinds for the feed', () => {
    const certified = expectFeedError(
      () =>
        resolve(
          certifiedRequest({
            params: certifiedParams({ kinds: ['post'] }),
          }),
        ),
      { code: FeedErrorCode.InvalidRequest, status: 422 },
    )
    expect(certified.message).toContain('"post"')
    expect(certified.message).toContain(CERTIFIED_NETWORK_FEED_ID)
    expect(certified.message).toContain(
      'cert, collection, project-with-cert, evaluation, measurement, endorsement, update',
    )

    const following = expectFeedError(
      () =>
        resolve(
          followingRequest({
            params: followingActivityParams({ kinds: ['cert'] }),
          }),
        ),
      { code: FeedErrorCode.InvalidRequest, status: 422 },
    )
    expect(following.message).toContain('"cert"')
    expect(following.message).toContain(FOLLOWING_ACTIVITY_FEED_ID)
    expect(following.message).toContain(
      'update, repost, project-follow, account-follow',
    )
  })

  it('rejects malformed kinds field types', () => {
    for (const kinds of ['cert', ['cert', 1]]) {
      const error = expectFeedError(
        () =>
          resolve(
            certifiedRequest({
              params: certifiedParams({ kinds }),
            }),
          ),
        { code: FeedErrorCode.InvalidRequest, status: 422 },
      )
      expect(error.message).toContain('params.kinds')
      expect(error.message).toContain(CERTIFIED_NETWORK_FEED_ID)
    }
  })

  it('deduplicates trusted evaluators and caps at 64 unique DIDs', () => {
    const deduped = resolve(
      certifiedRequest({
        params: certifiedParams({
          trustedEvaluators: [evaluatorDid, otherDid, evaluatorDid],
        }),
      }),
    )
    expect(deduped.request.params).toMatchObject({
      trustedEvaluators: [evaluatorDid, otherDid],
    })

    const sixtyFour = uniqueEvaluatorDids(64)
    const accepted = resolve(
      certifiedRequest({
        params: certifiedParams({ trustedEvaluators: sixtyFour }),
      }),
    )
    expect(accepted.request.params).toMatchObject({
      trustedEvaluators: sixtyFour,
    })

    const repeated = [...sixtyFour, ...sixtyFour.slice(0, 33)]
    const acceptedWithDuplicates = resolve(
      certifiedRequest({
        params: certifiedParams({ trustedEvaluators: repeated }),
      }),
    )
    expect(acceptedWithDuplicates.request.params).toMatchObject({
      trustedEvaluators: uniqueEvaluatorDids(64),
    })

    const sixtyFive = uniqueEvaluatorDids(65)
    const error = expectFeedError(
      () =>
        resolve(
          certifiedRequest({
            params: certifiedParams({ trustedEvaluators: sixtyFive }),
          }),
        ),
      { code: FeedErrorCode.InvalidRequest, status: 422 },
    )
    expect(error.message).toContain('65 unique DIDs')
    expect(error.message).toContain('maximum of 64')
  })

  it('rejects malformed trustedEvaluators entries and field types', () => {
    const invalidDid = expectFeedError(
      () =>
        resolve(
          certifiedRequest({
            params: certifiedParams({ trustedEvaluators: ['not-a-did'] }),
          }),
        ),
      { code: FeedErrorCode.InvalidRequest, status: 422 },
    )
    expect(invalidDid.message).toContain('params.trustedEvaluators[0]')
    expect(invalidDid.message).toContain(CERTIFIED_NETWORK_FEED_ID)
    expect(invalidDid.message).toContain('valid DID')

    for (const trustedEvaluators of [evaluatorDid, [evaluatorDid, 7]]) {
      const error = expectFeedError(
        () =>
          resolve(
            certifiedRequest({
              params: certifiedParams({ trustedEvaluators }),
            }),
          ),
        { code: FeedErrorCode.InvalidRequest, status: 422 },
      )
      expect(error.message).toContain('params.trustedEvaluators')
    }
  })

  it('normalizes organizationQuality with deduped values and keeps empty allowed', () => {
    const normalized = resolve(
      certifiedRequest({
        params: certifiedParams({
          organizationQuality: {
            allowed: ['high-quality', 'standard', 'high-quality'],
            includeUnrated: true,
          },
        }),
      }),
    )
    expect(normalized.request.params).toMatchObject({
      organizationQuality: {
        allowed: ['high-quality', 'standard'],
        includeUnrated: true,
      },
    })

    const empty = resolve(
      certifiedRequest({
        params: certifiedParams({
          organizationQuality: { allowed: [], includeUnrated: false },
        }),
      }),
    )
    expect(empty.request.params).toMatchObject({
      organizationQuality: { allowed: [], includeUnrated: false },
    })

    const omitted = resolve(certifiedRequest())
    expect(omitted.request.params).toEqual({
      kinds: [],
      trustedEvaluators: [],
    })
    expect('organizationQuality' in omitted.request.params).toBe(false)
  })

  it('rejects invalid organizationQuality values and nested shapes', () => {
    const invalidValue = expectFeedError(
      () =>
        resolve(
          certifiedRequest({
            params: certifiedParams({
              organizationQuality: {
                allowed: ['bogus'],
                includeUnrated: true,
              },
            }),
          }),
        ),
      { code: FeedErrorCode.InvalidRequest, status: 422 },
    )
    expect(invalidValue.message).toContain('"bogus"')
    expect(invalidValue.message).toContain(CERTIFIED_NETWORK_FEED_ID)
    expect(invalidValue.message).toContain(
      'high-quality, standard, draft, likely-test',
    )

    const invalidAllowedType = expectFeedError(
      () =>
        resolve(
          certifiedRequest({
            params: certifiedParams({
              organizationQuality: {
                allowed: 'standard',
                includeUnrated: true,
              },
            }),
          }),
        ),
      { code: FeedErrorCode.InvalidRequest, status: 422 },
    )
    expect(invalidAllowedType.message).toContain(
      'params.organizationQuality.allowed',
    )

    const invalidBoolean = expectFeedError(
      () =>
        resolve(
          certifiedRequest({
            params: certifiedParams({
              organizationQuality: { allowed: [], includeUnrated: 'yes' },
            }),
          }),
        ),
      { code: FeedErrorCode.InvalidRequest, status: 422 },
    )
    expect(invalidBoolean.message).toContain(
      'params.organizationQuality.includeUnrated',
    )
    expect(invalidBoolean.message).toContain('boolean')

    const missingAllowed = expectFeedError(
      () =>
        resolve(
          certifiedRequest({
            params: certifiedParams({
              organizationQuality: { includeUnrated: true },
            }),
          }),
        ),
      { code: FeedErrorCode.InvalidRequest, status: 400 },
    )
    expect(missingAllowed.message).toContain('missing required allowed')
    expect(missingAllowed.message).toContain(CERTIFIED_NETWORK_FEED_ID)

    const missingBoolean = expectFeedError(
      () =>
        resolve(
          certifiedRequest({
            params: certifiedParams({
              organizationQuality: { allowed: [] },
            }),
          }),
        ),
      { code: FeedErrorCode.InvalidRequest, status: 400 },
    )
    expect(missingBoolean.message).toContain('missing required includeUnrated')

    const unknownNested = expectFeedError(
      () =>
        resolve(
          certifiedRequest({
            params: certifiedParams({
              organizationQuality: {
                allowed: [],
                includeUnrated: true,
                extra: true,
              },
            }),
          }),
        ),
      { code: FeedErrorCode.InvalidRequest, status: 400 },
    )
    expect(unknownNested.message).toContain('"extra"')
    expect(unknownNested.message).toContain('allowed')
    expect(unknownNested.message).toContain('includeUnrated')

    const nonObject = expectFeedError(
      () =>
        resolve(
          certifiedRequest({
            params: certifiedParams({ organizationQuality: [] }),
          }),
        ),
      { code: FeedErrorCode.InvalidRequest, status: 400 },
    )
    expect(nonObject.message).toContain('params.organizationQuality')
    expect(nonObject.message).toContain('allowed')
    expect(nonObject.message).toContain('includeUnrated')
  })

  it('validates and normalizes optional actorDid for following-activity', () => {
    const accepted = resolve(
      followingRequest({
        params: followingActivityParams({ actorDid: otherDid }),
      }),
    )
    expect(accepted.request.params).toMatchObject({ actorDid: otherDid })

    const omitted = resolve(followingRequest())
    expect(omitted.request.params).toEqual({ kinds: [] })
    expect('actorDid' in omitted.request.params).toBe(false)

    for (const actorDid of ['not-a-did', 42, null]) {
      const error = expectFeedError(
        () =>
          resolve(
            followingRequest({ params: followingActivityParams({ actorDid }) }),
          ),
        { code: FeedErrorCode.InvalidRequest, status: 422 },
      )
      expect(error.message).toContain('params.actorDid')
      expect(error.message).toContain(FOLLOWING_ACTIVITY_FEED_ID)
      expect(error.message).toContain('valid DID')
    }
  })
})

describe('view request limit and cursor', () => {
  it('uses the feed default limit and accepts the configured bounds', () => {
    expect(resolve(certifiedRequest()).request.limit).toBe(20)
    expect(resolve(certifiedRequest({ limit: 1 })).request.limit).toBe(1)
    expect(resolve(certifiedRequest({ limit: 50 })).request.limit).toBe(50)
  })

  it.each([0, 51, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '10', null])(
    'rejects invalid limit %j with the allowed range',
    (limit) => {
      const error = expectFeedError(
        () => resolve(certifiedRequest({ limit })),
        { code: FeedErrorCode.InvalidRequest, status: 422 },
      )
      expect(error.message).toContain('limit')
      expect(error.message).toContain(CERTIFIED_NETWORK_FEED_ID)
      expect(error.message).toContain('from 1 through 50')
    },
  )

  it('uses feed-configured default and maximum limits', () => {
    const certified = baseRegistry().get(CERTIFIED_NETWORK_FEED_ID)
    const customFeed: ViewFeedConfig = {
      ...certified,
      id: 'certified.custom-limit',
      defaultLimit: 7,
      maxLimit: 10,
    }
    const registry = new ViewFeedRegistry([customFeed])

    expect(
      resolve(
        {
          feedId: customFeed.id,
          viewerDid,
          params: { $type: CERTIFIED_NETWORK_PARAMS_TYPE },
        },
        registry,
      ).request.limit,
    ).toBe(7)

    const error = expectFeedError(
      () =>
        resolve(
          {
            feedId: customFeed.id,
            viewerDid,
            params: { $type: CERTIFIED_NETWORK_PARAMS_TYPE },
            limit: 11,
          },
          registry,
        ),
      { code: FeedErrorCode.InvalidRequest, status: 422 },
    )
    expect(error.message).toContain('from 1 through 10')
  })

  it('passes cursor strings through and rejects non-string cursors', () => {
    const resolved = resolve(certifiedRequest({ cursor: 'opaque-cursor' }))
    expect(resolved.request.cursor).toBe('opaque-cursor')

    const omitted = resolve(certifiedRequest())
    expect('cursor' in omitted.request).toBe(false)

    for (const cursor of [123, null, {}]) {
      const error = expectFeedError(
        () => resolve(certifiedRequest({ cursor })),
        { code: FeedErrorCode.InvalidRequest, status: 400 },
      )
      expect(error.message).toContain('cursor')
      expect(error.message).toContain(CERTIFIED_NETWORK_FEED_ID)
      expect(error.message).toContain('string')
    }
  })

  it('leaves malformed and other-feed cursors to the feed cursor codec', async () => {
    const malformed = resolve(certifiedRequest({ cursor: 'not-valid-base64!' }))
    await expect(
      malformed.feed.loadPage(malformed.request),
    ).rejects.toMatchObject({
      code: FeedErrorCode.InvalidCursor,
      status: 400,
    })

    const wrongFeedCursor = encodeCursor(
      FOLLOWING_ACTIVITY_FEED_ID,
      { uri: targetUri, sortValue },
      timestampUriCursor,
    )
    const otherFeed = resolve(certifiedRequest({ cursor: wrongFeedCursor }))
    await expect(
      otherFeed.feed.loadPage(otherFeed.request),
    ).rejects.toMatchObject({
      code: FeedErrorCode.InvalidCursor,
      status: 400,
    })
  })
})
