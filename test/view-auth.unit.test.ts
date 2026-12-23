import { P256Keypair, bytesToMultibase } from '@atproto/crypto'
import {
  buildDidWebDocumentUrl,
  DidResolverCommon,
  isAtprotoDidWeb,
  type AtprotoIdentityDidMethods,
  type Did,
  type DidDocument,
  type DidResolver,
} from '@atproto-labs/did-resolver'
import { LexRouter } from '@atproto/lex-server'
import pino from 'pino'
import { describe, expect, it } from 'vitest'

import { registerViewProcedure } from '../src/api/view-procedure.js'
import {
  createOptionalServiceAuth,
  type OptionalServiceAuth,
} from '../src/auth/service-auth.js'
import getFeedMethod, {
  $output as getFeedOutput,
} from '../src/lexicons/org/hypercerts/view/getFeed.js'
import getFeedSkeletonMethod, {
  $output as skeletonOutput,
} from '../src/lexicons/org/hypercerts/view/getFeedSkeleton.js'
import type { ResolvedViewFeedRequest } from '../src/views/types.js'
import { ViewFeedRegistry } from '../src/views/registry.js'
import {
  createRegisteredViewRegistry,
  type ViewFeedDatabase,
} from '../src/views/registered.js'
import {
  CERTIFIED_NETWORK_FEED_ID,
  CERTIFIED_NETWORK_PARAMS_TYPE,
} from '../views/certified-network/config.js'
import {
  FOLLOWING_ACTIVITY_FEED_ID,
  FOLLOWING_ACTIVITY_PARAMS_TYPE,
} from '../views/following-activity/config.js'

const issuerDid = 'did:plc:ar7c4by46qjdydhdevvrndac'
const otherDid = 'did:plc:ewvi7nxzyoun6zhxrhs64oiz'
const serviceDid = 'did:web:feed.example'
const skeletonNsid = 'org.hypercerts.view.getFeedSkeleton'
const feedNsid = 'org.hypercerts.view.getFeed'
const legacySkeletonNsid = 'org.hypercerts.feed.getFeedSkeleton'
const publicFeedId = 'certified.public'
const logger = pino({ enabled: false })

let nextJti = 0

const now = (): number => Math.floor(Date.now() / 1_000)

const freshJti = (): string => `view-auth-jti-${String(++nextJti)}`

const encode = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString('base64url')

const signedJwt = async (
  keypair: P256Keypair,
  overrides: Record<string, unknown> = {},
): Promise<string> => {
  const payload = {
    iss: issuerDid,
    aud: serviceDid,
    iat: now(),
    exp: now() + 60,
    lxm: skeletonNsid,
    jti: freshJti(),
    ...overrides,
  }
  const message = `${encode({ alg: keypair.jwtAlg, typ: 'JWT' })}.${encode(payload)}`
  const signature = await keypair.sign(new TextEncoder().encode(message))
  return `${message}.${Buffer.from(signature).toString('base64url')}`
}

const fixtureDocumentUrl = (did: Did<AtprotoIdentityDidMethods>): string =>
  isAtprotoDidWeb(did)
    ? buildDidWebDocumentUrl(did).href
    : new URL(`/${encodeURIComponent(did)}`, 'https://plc.directory/').href

const resolverFor = (
  keypair: P256Keypair,
  did: Did<AtprotoIdentityDidMethods> = issuerDid,
): DidResolver<AtprotoIdentityDidMethods> => {
  const documentsByUrl = new Map<
    string,
    DidDocument<AtprotoIdentityDidMethods>
  >()
  documentsByUrl.set(fixtureDocumentUrl(did), {
    id: did,
    verificationMethod: [
      {
        id: `${did}#atproto`,
        type: 'EcdsaSecp256r1VerificationKey2019',
        controller: did,
        publicKeyMultibase: bytesToMultibase(
          keypair.publicKeyBytes(),
          'base58btc',
        ),
      },
    ],
  })

  return new DidResolverCommon({
    fetch: (input) => {
      const url = new URL(input instanceof Request ? input.url : input)
      const document = documentsByUrl.get(url.href)
      return Promise.resolve(
        document === undefined
          ? new Response(null, { status: 404 })
          : Response.json(document),
      )
    },
  })
}

const noQueryDatabase: ViewFeedDatabase = {
  query: () =>
    Promise.reject(
      new Error('view procedure wrapper tests must not query the database'),
    ),
}

const testRegistry = (): ViewFeedRegistry => {
  const base = createRegisteredViewRegistry(noQueryDatabase, {
    trustedQualityLabelerDids: [],
  })
  const certified = base.get(CERTIFIED_NETWORK_FEED_ID)
  const publicFeed = {
    ...certified,
    id: publicFeedId,
    requiresViewer: false,
  }
  return new ViewFeedRegistry([...base.feeds, publicFeed])
}

interface Execution {
  readonly method: string
  readonly resolved: ResolvedViewFeedRequest
}

const createHarness = (
  auth: OptionalServiceAuth | undefined,
  registry: ViewFeedRegistry = testRegistry(),
) => {
  const executions: Execution[] = []
  const router = new LexRouter()
  registerViewProcedure({
    router,
    method: getFeedSkeletonMethod,
    logger,
    auth,
    registry,
    execute: (resolved) => {
      executions.push({ method: skeletonNsid, resolved })
      return Promise.resolve({ feed: [] })
    },
    parseOutput: (output) => skeletonOutput.schema.$parse(output),
    errorLog: 'view skeleton generation failed',
  })
  registerViewProcedure({
    router,
    method: getFeedMethod,
    logger,
    auth,
    registry,
    execute: (resolved) => {
      executions.push({ method: feedNsid, resolved })
      return Promise.resolve({ feed: [], actors: [], records: [] })
    },
    parseOutput: (output) => getFeedOutput.schema.$parse(output),
    errorLog: 'view feed generation failed',
  })
  return { router, executions }
}

const rpc = (
  router: LexRouter,
  nsid: string,
  body: unknown,
  authorization?: string,
): Promise<Response> => {
  const headers = new Headers({ 'content-type': 'application/json' })
  if (authorization !== undefined) {
    headers.set('authorization', authorization)
  }
  return router.fetch(
    new Request(`http://localhost/xrpc/${nsid}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    }),
  )
}

const expectErrorBody = async (
  response: Response,
  expectedError: string,
): Promise<{ readonly status: number; readonly message: string }> => {
  const value: unknown = await response.json()
  if (
    typeof value !== 'object' ||
    value === null ||
    !('error' in value) ||
    !('message' in value) ||
    typeof value.message !== 'string'
  ) {
    throw new Error('Expected a JSON error object with error and message')
  }
  expect(value.error).toBe(expectedError)
  return { status: response.status, message: value.message }
}

const certifiedBody = (
  overrides: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> => ({
  feedId: CERTIFIED_NETWORK_FEED_ID,
  params: { $type: CERTIFIED_NETWORK_PARAMS_TYPE },
  ...overrides,
})

const skeletonPost = (
  router: LexRouter,
  body: unknown,
  authorization?: string,
): Promise<Response> => rpc(router, skeletonNsid, body, authorization)

describe('view procedure wrapper service auth', () => {
  it('rejects unknown and retired feed ids with UnsupportedFeed', async () => {
    const { router, executions } = createHarness(undefined)
    const response = await skeletonPost(
      router,
      certifiedBody({ feedId: 'hypercerts', viewerDid: issuerDid }),
    )
    const body = await expectErrorBody(response, 'UnsupportedFeed')

    expect(body.status).toBe(400)
    expect(body.message).toContain('"hypercerts"')
    expect(body.message).toContain(CERTIFIED_NETWORK_FEED_ID)
    expect(executions).toHaveLength(0)
  })

  it('resolves the verified issuer when viewerDid is omitted or matches and rejects mismatches', async () => {
    const keypair = await P256Keypair.create()
    const auth = createOptionalServiceAuth({
      audience: serviceDid,
      didResolver: resolverFor(keypair),
    })
    const { router, executions } = createHarness(auth)

    const omittedToken = await signedJwt(keypair)
    const omittedResponse = await skeletonPost(
      router,
      certifiedBody(),
      `Bearer ${omittedToken}`,
    )
    expect(omittedResponse.status).toBe(200)
    expect(executions[0]?.resolved.request.viewerDid).toBe(issuerDid)

    const matchingToken = await signedJwt(keypair)
    const matchingResponse = await skeletonPost(
      router,
      certifiedBody({ viewerDid: issuerDid }),
      `Bearer ${matchingToken}`,
    )
    expect(matchingResponse.status).toBe(200)
    expect(executions[1]?.resolved.request.viewerDid).toBe(issuerDid)

    const mismatchToken = await signedJwt(keypair)
    const mismatchResponse = await skeletonPost(
      router,
      certifiedBody({ viewerDid: otherDid }),
      `Bearer ${mismatchToken}`,
    )
    const mismatchBody = await expectErrorBody(
      mismatchResponse,
      'InvalidRequest',
    )
    expect(mismatchBody.status).toBe(400)
    expect(mismatchBody.message).toContain('viewerDid')
    expect(mismatchBody.message).toContain('does not match')
    expect(mismatchBody.message).toContain(CERTIFIED_NETWORK_FEED_ID)
    expect(executions).toHaveLength(2)

    const publicMismatchToken = await signedJwt(keypair)
    const publicMismatchResponse = await skeletonPost(
      router,
      certifiedBody({
        feedId: publicFeedId,
        viewerDid: otherDid,
      }),
      `Bearer ${publicMismatchToken}`,
    )
    const publicMismatchBody = await expectErrorBody(
      publicMismatchResponse,
      'InvalidRequest',
    )
    expect(publicMismatchBody.status).toBe(400)
    expect(publicMismatchBody.message).toContain('does not match')
    expect(executions).toHaveLength(2)
  })

  it('rejects missing and malformed viewerDid and accepts a valid anonymous viewerDid', async () => {
    const { router, executions } = createHarness(undefined)

    const missing = await skeletonPost(router, certifiedBody())
    const missingBody = await expectErrorBody(missing, 'InvalidRequest')
    expect(missingBody.status).toBe(400)
    expect(missingBody.message).toContain('viewerDid')
    expect(missingBody.message).toContain('service-auth')
    expect(missingBody.message).toContain(CERTIFIED_NETWORK_FEED_ID)

    const malformed = await skeletonPost(
      router,
      certifiedBody({ viewerDid: 'not-a-did' }),
    )
    const malformedBody = await expectErrorBody(malformed, 'InvalidRequest')
    expect(malformedBody.status).toBe(400)
    expect(malformedBody.message).toContain('viewerDid')

    const valid = await skeletonPost(
      router,
      certifiedBody({ viewerDid: issuerDid }),
    )
    expect(valid.status).toBe(200)
    expect(executions).toHaveLength(1)
    expect(executions[0]?.resolved.request.viewerDid).toBe(issuerDid)
  })

  it('allows requiresViewer false requests anonymously and still rejects invalid bearer tokens', async () => {
    const keypair = await P256Keypair.create()
    const auth = createOptionalServiceAuth({
      audience: serviceDid,
      didResolver: resolverFor(keypair),
    })
    const { router, executions } = createHarness(auth)

    const anonymous = await skeletonPost(
      router,
      certifiedBody({ feedId: publicFeedId }),
    )
    expect(anonymous.status).toBe(200)
    expect(executions).toHaveLength(1)
    expect(executions[0]?.resolved.request.viewerDid).toBeUndefined()
    expect('viewerDid' in (executions[0]?.resolved.request ?? {})).toBe(false)

    const invalidBearer = await skeletonPost(
      router,
      certifiedBody({ feedId: publicFeedId }),
      'Bearer not-a-token',
    )
    const invalidBody = await expectErrorBody(
      invalidBearer,
      'AuthenticationRequired',
    )
    expect(invalidBody.status).toBe(401)
    expect(executions).toHaveLength(1)
  })

  it.each([
    ['malformed bearer', (_keypair: P256Keypair) => 'Bearer not-a-token'],
    [
      'expired token',
      async (keypair: P256Keypair) =>
        `Bearer ${await signedJwt(keypair, { exp: now() - 1 })}`,
    ],
    [
      'wrong audience',
      async (keypair: P256Keypair) =>
        `Bearer ${await signedJwt(keypair, { aud: 'did:web:other.example' })}`,
    ],
    [
      'wrong endpoint',
      async (keypair: P256Keypair) =>
        `Bearer ${await signedJwt(keypair, { lxm: feedNsid })}`,
    ],
    [
      'legacy endpoint',
      async (keypair: P256Keypair) =>
        `Bearer ${await signedJwt(keypair, { lxm: legacySkeletonNsid })}`,
    ],
  ])(
    'rejects a %s with 401 AuthenticationRequired without anonymous fallback',
    async (_label, authorizationFor) => {
      const keypair = await P256Keypair.create()
      const auth = createOptionalServiceAuth({
        audience: serviceDid,
        didResolver: resolverFor(keypair),
      })
      const { router, executions } = createHarness(auth)
      const authorization = await authorizationFor(keypair)

      const response = await skeletonPost(
        router,
        certifiedBody({ viewerDid: issuerDid }),
        authorization,
      )
      const body = await expectErrorBody(response, 'AuthenticationRequired')

      expect(body.status).toBe(401)
      expect(executions).toHaveLength(0)
    },
  )

  it('rejects replayed tokens and shares replay protection across view methods', async () => {
    const keypair = await P256Keypair.create()
    const auth = createOptionalServiceAuth({
      audience: serviceDid,
      didResolver: resolverFor(keypair),
    })
    const { router, executions } = createHarness(auth)

    const token = await signedJwt(keypair, { jti: 'replayed-view-jti' })
    const first = await skeletonPost(router, certifiedBody(), `Bearer ${token}`)
    expect(first.status).toBe(200)

    const replay = await skeletonPost(
      router,
      certifiedBody(),
      `Bearer ${token}`,
    )
    const replayBody = await expectErrorBody(replay, 'AuthenticationRequired')
    expect(replayBody.status).toBe(401)
    expect(executions).toHaveLength(1)

    const feedToken = await signedJwt(keypair, {
      jti: 'shared-view-method-jti',
      lxm: feedNsid,
    })
    const feedResponse = await rpc(
      router,
      feedNsid,
      certifiedBody(),
      `Bearer ${feedToken}`,
    )
    expect(feedResponse.status).toBe(200)

    const skeletonToken = await signedJwt(keypair, {
      jti: 'shared-view-method-jti',
      lxm: skeletonNsid,
    })
    const sharedReplay = await skeletonPost(
      router,
      certifiedBody(),
      `Bearer ${skeletonToken}`,
    )
    const sharedReplayBody = await expectErrorBody(
      sharedReplay,
      'AuthenticationRequired',
    )
    expect(sharedReplayBody.status).toBe(401)
    expect(executions).toHaveLength(2)
  })

  it('rejects an Authorization header when no verifier is configured', async () => {
    const router = new LexRouter()
    let executed = false
    registerViewProcedure({
      router,
      method: getFeedSkeletonMethod,
      logger,
      auth: undefined,
      registry: testRegistry(),
      execute: () => {
        executed = true
        return Promise.resolve({ feed: [] })
      },
      errorLog: 'view skeleton generation failed',
    })

    const response = await skeletonPost(
      router,
      certifiedBody({ viewerDid: issuerDid }),
      'Bearer ignored-without-verifier',
    )
    const body = await expectErrorBody(response, 'AuthenticationRequired')
    expect(body.status).toBe(401)
    expect(executed).toBe(false)
  })
})

describe('view procedure wrapper params, limits, cursors, and output', () => {
  it('translates params validation and limit errors into actionable responses', async () => {
    const { router, executions } = createHarness(undefined)

    const wrongType = await skeletonPost(
      router,
      certifiedBody({
        viewerDid: issuerDid,
        params: { $type: FOLLOWING_ACTIVITY_PARAMS_TYPE },
      }),
    )
    const wrongTypeBody = await expectErrorBody(wrongType, 'InvalidRequest')
    expect(wrongTypeBody.status).toBe(400)
    expect(wrongTypeBody.message).toContain(CERTIFIED_NETWORK_FEED_ID)
    expect(wrongTypeBody.message).toContain(CERTIFIED_NETWORK_PARAMS_TYPE)

    const unknownField = await skeletonPost(
      router,
      certifiedBody({
        viewerDid: issuerDid,
        params: {
          $type: CERTIFIED_NETWORK_PARAMS_TYPE,
          actorDid: issuerDid,
        },
      }),
    )
    const unknownFieldBody = await expectErrorBody(
      unknownField,
      'InvalidRequest',
    )
    expect(unknownFieldBody.status).toBe(400)
    expect(unknownFieldBody.message).toContain('"actorDid"')
    for (const field of ['kinds', 'trustedEvaluators', 'organizationQuality']) {
      expect(unknownFieldBody.message).toContain(field)
    }

    const unsupportedKind = await skeletonPost(
      router,
      certifiedBody({
        viewerDid: issuerDid,
        params: {
          $type: CERTIFIED_NETWORK_PARAMS_TYPE,
          kinds: ['post'],
        },
      }),
    )
    const unsupportedKindBody = await expectErrorBody(
      unsupportedKind,
      'InvalidRequest',
    )
    expect(unsupportedKindBody.status).toBe(422)
    expect(unsupportedKindBody.message).toContain('"post"')
    expect(unsupportedKindBody.message).toContain(
      'cert, collection, project-with-cert, evaluation, measurement, endorsement, update',
    )

    const tooManyKinds = await skeletonPost(
      router,
      certifiedBody({
        viewerDid: issuerDid,
        params: {
          $type: CERTIFIED_NETWORK_PARAMS_TYPE,
          kinds: Array.from(
            { length: 17 },
            (_, index) => `unknown-${String(index)}`,
          ),
        },
      }),
    )
    const tooManyKindsBody = await expectErrorBody(
      tooManyKinds,
      'InvalidRequest',
    )
    expect(tooManyKindsBody.status).toBe(422)
    expect(tooManyKindsBody.message).toContain('17 unique values')
    expect(tooManyKindsBody.message).toContain('maximum of 16')

    const duplicateKinds = await skeletonPost(
      router,
      certifiedBody({
        viewerDid: issuerDid,
        params: {
          $type: CERTIFIED_NETWORK_PARAMS_TYPE,
          kinds: Array.from(
            { length: 17 },
            (_, index) => ['cert', 'collection', 'endorsement'][index % 3],
          ),
        },
      }),
    )
    expect(duplicateKinds.status).toBe(200)
    expect(executions.at(-1)?.resolved.request.params.kinds).toEqual([
      'cert',
      'collection',
      'endorsement',
    ])

    const sixtyFourEvaluators = Array.from(
      { length: 64 },
      (_, index) => `did:plc:evaluator${String(index).padStart(3, '0')}`,
    )
    const evaluatorsPass = await skeletonPost(
      router,
      certifiedBody({
        viewerDid: issuerDid,
        params: {
          $type: CERTIFIED_NETWORK_PARAMS_TYPE,
          trustedEvaluators: sixtyFourEvaluators,
        },
      }),
    )
    expect(evaluatorsPass.status).toBe(200)
    expect(executions.at(-1)?.resolved.request.params).toMatchObject({
      trustedEvaluators: sixtyFourEvaluators,
    })

    const evaluatorsFail = await skeletonPost(
      router,
      certifiedBody({
        viewerDid: issuerDid,
        params: {
          $type: CERTIFIED_NETWORK_PARAMS_TYPE,
          trustedEvaluators: [...sixtyFourEvaluators, 'did:plc:evaluator064'],
        },
      }),
    )
    const evaluatorsFailBody = await expectErrorBody(
      evaluatorsFail,
      'InvalidRequest',
    )
    expect(evaluatorsFailBody.status).toBe(422)
    expect(evaluatorsFailBody.message).toContain('65 unique DIDs')
    expect(evaluatorsFailBody.message).toContain('maximum of 64')

    const badActorDid = await skeletonPost(router, {
      feedId: FOLLOWING_ACTIVITY_FEED_ID,
      viewerDid: issuerDid,
      params: {
        $type: FOLLOWING_ACTIVITY_PARAMS_TYPE,
        actorDid: 'not-a-did',
      },
    })
    const badActorDidBody = await expectErrorBody(badActorDid, 'InvalidRequest')
    expect(badActorDidBody.status).toBe(422)
    expect(badActorDidBody.message).toContain('params.actorDid')
    expect(badActorDidBody.message).toContain('valid DID')

    const badQuality = await skeletonPost(
      router,
      certifiedBody({
        viewerDid: issuerDid,
        params: {
          $type: CERTIFIED_NETWORK_PARAMS_TYPE,
          organizationQuality: {
            allowed: ['bogus'],
            includeUnrated: true,
          },
        },
      }),
    )
    const badQualityBody = await expectErrorBody(badQuality, 'InvalidRequest')
    expect(badQualityBody.status).toBe(422)
    expect(badQualityBody.message).toContain(
      'high-quality, standard, draft, likely-test',
    )

    const missingIncludeUnrated = await skeletonPost(
      router,
      certifiedBody({
        viewerDid: issuerDid,
        params: {
          $type: CERTIFIED_NETWORK_PARAMS_TYPE,
          organizationQuality: { allowed: [] },
        },
      }),
    )
    const missingIncludeBody = await expectErrorBody(
      missingIncludeUnrated,
      'InvalidRequest',
    )
    expect(missingIncludeBody.status).toBe(400)
    expect(missingIncludeBody.message).toContain('includeUnrated')

    const extraNested = await skeletonPost(
      router,
      certifiedBody({
        viewerDid: issuerDid,
        params: {
          $type: CERTIFIED_NETWORK_PARAMS_TYPE,
          organizationQuality: {
            allowed: [],
            includeUnrated: true,
            extra: true,
          },
        },
      }),
    )
    const extraNestedBody = await expectErrorBody(extraNested, 'InvalidRequest')
    expect(extraNestedBody.status).toBe(400)
    expect(extraNestedBody.message).toContain('"extra"')

    const limitTooHigh = await skeletonPost(
      router,
      certifiedBody({ viewerDid: issuerDid, limit: 51 }),
    )
    const limitTooHighBody = await expectErrorBody(
      limitTooHigh,
      'InvalidRequest',
    )
    expect(limitTooHighBody.status).toBe(422)
    expect(limitTooHighBody.message).toContain('limit')
    expect(limitTooHighBody.message).toContain('from 1 through 50')
  })

  it('rejects limit 0 and non-integer limits at the generated input boundary', async () => {
    const { router, executions } = createHarness(undefined)

    for (const limit of [0, 1.5]) {
      const response = await skeletonPost(
        router,
        certifiedBody({ viewerDid: issuerDid, limit }),
      )
      const body = await expectErrorBody(response, 'InvalidRequest')
      expect(body.status).toBe(400)
    }
    expect(executions).toHaveLength(0)
  })

  it('passes cursor strings through and translates InvalidCursor from the feed loader', async () => {
    const { router, executions } = createHarness(undefined)
    const response = await skeletonPost(
      router,
      certifiedBody({ viewerDid: issuerDid, cursor: 'opaque-cursor' }),
    )
    expect(response.status).toBe(200)
    expect(executions[0]?.resolved.request.cursor).toBe('opaque-cursor')

    const cursorRouter = new LexRouter()
    registerViewProcedure({
      router: cursorRouter,
      method: getFeedSkeletonMethod,
      logger,
      auth: undefined,
      registry: testRegistry(),
      execute: async (resolved) => {
        await resolved.feed.loadPage(resolved.request)
        return { feed: [] }
      },
      parseOutput: (output) => skeletonOutput.schema.$parse(output),
      errorLog: 'view skeleton generation failed',
    })
    const invalidCursor = await skeletonPost(
      cursorRouter,
      certifiedBody({ viewerDid: issuerDid, cursor: 'not-valid-base64!' }),
    )
    const invalidCursorBody = await expectErrorBody(
      invalidCursor,
      'InvalidCursor',
    )
    expect(invalidCursorBody.status).toBe(400)
    expect(invalidCursorBody.message).toContain('cursor')
  })

  it('falls back to the method output schema when no custom output parser is supplied', async () => {
    const rawRouter = new LexRouter()
    registerViewProcedure({
      router: rawRouter,
      method: getFeedSkeletonMethod,
      logger,
      auth: undefined,
      registry: testRegistry(),
      execute: () => Promise.resolve({ feed: [] }),
      errorLog: 'view skeleton generation failed',
    })
    const rawResponse = await skeletonPost(
      rawRouter,
      certifiedBody({ viewerDid: issuerDid }),
    )
    expect(rawResponse.status).toBe(200)
    await expect(rawResponse.json()).resolves.toEqual({ feed: [] })

    const invalidOutputRouter = new LexRouter()
    registerViewProcedure({
      router: invalidOutputRouter,
      method: getFeedSkeletonMethod,
      logger,
      auth: undefined,
      registry: testRegistry(),
      execute: () => Promise.resolve({ feed: 'invalid-output' }),
      parseOutput: (output) => skeletonOutput.schema.$parse(output),
      errorLog: 'view skeleton generation failed',
    })
    const invalidOutputResponse = await skeletonPost(
      invalidOutputRouter,
      certifiedBody({ viewerDid: issuerDid }),
    )
    const invalidOutputBody = await expectErrorBody(
      invalidOutputResponse,
      'InternalError',
    )
    expect(invalidOutputBody.status).toBe(500)
    expect(invalidOutputBody.message).toContain('internal service error')
  })
})
