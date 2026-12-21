import { existsSync, readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import {
  networkParams,
  organizationQualityPolicy,
} from '../src/lexicons/org/hypercerts/view/certified.js'
import {
  engagementView,
  followingParams,
} from '../src/lexicons/org/hypercerts/view/maearth.js'

type JsonObject = Record<string, unknown>

const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const asJsonObject = (value: unknown): JsonObject => {
  if (!isJsonObject(value)) throw new Error('Expected a JSON object')
  return value
}

const valueAt = (root: JsonObject, ...path: string[]): unknown => {
  let value: unknown = root
  for (const key of path) value = asJsonObject(value)[key]
  return value
}

const objectAt = (root: JsonObject, ...path: string[]): JsonObject =>
  asJsonObject(valueAt(root, ...path))

const readLexicon = (relativePath: string): JsonObject => {
  const source = readFileSync(
    new URL(`../${relativePath}`, import.meta.url),
    'utf8',
  )
  const value: unknown = JSON.parse(source)
  if (!isJsonObject(value)) throw new Error('Expected a Lexicon document')
  return value
}

const propertyNames = (root: JsonObject, ...path: string[]): string[] =>
  Object.keys(objectAt(root, ...path)).sort()

const sorted = (values: readonly string[]): string[] => [...values].sort()

const certifiedLexicon = readLexicon('views/certified-network/lexicon.json')
const maearthLexicon = readLexicon('views/maearth-following/lexicon.json')
const certifiedDefs = objectAt(certifiedLexicon, 'defs')
const maearthDefs = objectAt(maearthLexicon, 'defs')
const networkParamsDef = objectAt(certifiedDefs, 'networkParams')
const qualityPolicyDef = objectAt(certifiedDefs, 'organizationQualityPolicy')
const followingParamsDef = objectAt(maearthDefs, 'followingParams')
const engagementViewDef = objectAt(maearthDefs, 'engagementView')

const did = 'did:plc:ewvi7nxzyoun6zhxrhs64oiz'
const uri = `at://${did}/org.hypercerts.context.attachment/3kpn`
const cid = 'bafyreia3tbsfxe3cc75xrxyyn6qc42oupi73fxiox76prlyi5bpx7hr72u'

describe('per-feed Lexicon layout', () => {
  it('ships config, query, and lexicon in every required feed folder', () => {
    for (const folder of ['certified-network', 'maearth-following']) {
      for (const file of ['config.ts', 'query.sql', 'lexicon.json']) {
        expect(
          existsSync(new URL(`../views/${folder}/${file}`, import.meta.url)),
        ).toBe(true)
      }
    }
  })

  it('removes old view paths and keeps shared view Lexicons free of feedParams', () => {
    expect(
      existsSync(new URL('../lexicons/app/maearth', import.meta.url)),
    ).toBe(false)
    expect(existsSync(new URL('../src/view', import.meta.url))).toBe(false)
    expect(
      existsSync(
        new URL(
          '../lexicons/org/hypercerts/view/certified.json',
          import.meta.url,
        ),
      ),
    ).toBe(false)
    expect(
      existsSync(
        new URL(
          '../lexicons/org/hypercerts/view/maearth.json',
          import.meta.url,
        ),
      ),
    ).toBe(false)

    const sharedDefs = readLexicon('lexicons/org/hypercerts/view/defs.json')
    expect(objectAt(sharedDefs, 'defs')).not.toHaveProperty('feedParams')
  })
})

describe('certified.network feed Lexicon', () => {
  it('defines only networkParams and its quality policy without viewerDid', () => {
    expect(certifiedLexicon.lexicon).toBe(1)
    expect(certifiedLexicon.id).toBe('org.hypercerts.view.certified')
    expect(Object.keys(certifiedDefs).sort()).toEqual(
      sorted(['networkParams', 'organizationQualityPolicy']),
    )

    expect(propertyNames(networkParamsDef, 'properties')).toEqual(
      sorted(['kinds', 'trustedEvaluators', 'organizationQuality']),
    )
    expect(networkParamsDef.required ?? []).not.toContain('viewerDid')
    expect(objectAt(networkParamsDef, 'properties')).not.toHaveProperty(
      'viewerDid',
    )
    expect(objectAt(networkParamsDef, 'properties')).not.toHaveProperty('$type')

    const kinds = objectAt(networkParamsDef, 'properties', 'kinds')
    expect(kinds).not.toHaveProperty('maxLength')
    expect(kinds.items).not.toHaveProperty('maxLength')
    expect(valueAt(kinds, 'items')).toMatchObject({
      type: 'string',
      knownValues: [
        'cert',
        'collection',
        'project-with-cert',
        'evaluation',
        'measurement',
        'endorsement',
        'update',
      ],
    })

    const evaluators = objectAt(
      networkParamsDef,
      'properties',
      'trustedEvaluators',
    )
    expect(evaluators).not.toHaveProperty('maxLength')
    expect(evaluators.items).not.toHaveProperty('maxLength')
    expect(valueAt(evaluators, 'items')).toMatchObject({
      type: 'string',
      format: 'did',
    })

    expect(
      valueAt(networkParamsDef, 'properties', 'organizationQuality'),
    ).toMatchObject({
      type: 'ref',
      ref: '#organizationQualityPolicy',
    })
    expect(qualityPolicyDef.required).toEqual(['allowed', 'includeUnrated'])
    expect(propertyNames(qualityPolicyDef, 'properties')).toEqual(
      sorted(['allowed', 'includeUnrated']),
    )
    expect(objectAt(qualityPolicyDef, 'properties')).not.toHaveProperty('$type')
    const allowed = objectAt(qualityPolicyDef, 'properties', 'allowed')
    expect(allowed).not.toHaveProperty('maxLength')
    expect(allowed.items).not.toHaveProperty('maxLength')
    expect(valueAt(allowed, 'items')).toMatchObject({
      type: 'string',
      knownValues: ['high-quality', 'standard', 'draft', 'likely-test'],
    })
    expect(
      valueAt(qualityPolicyDef, 'properties', 'includeUnrated'),
    ).toMatchObject({ type: 'boolean' })
  })

  it('generated parsers accept valid network params and reject structural errors', () => {
    expect(() =>
      networkParams.schema.$parse({
        $type: 'org.hypercerts.view.certified#networkParams',
        kinds: ['cert', 'endorsement'],
        trustedEvaluators: [did],
        organizationQuality: {
          allowed: ['high-quality', 'draft'],
          includeUnrated: true,
        },
      }),
    ).not.toThrow()
    expect(() => networkParams.schema.$parse({})).not.toThrow()
    expect(() =>
      organizationQualityPolicy.schema.$parse({
        allowed: ['standard'],
        includeUnrated: false,
      }),
    ).not.toThrow()

    expect(() =>
      networkParams.schema.$parse({
        kinds: 'cert',
      }),
    ).toThrow()
    expect(() =>
      networkParams.schema.$parse({
        trustedEvaluators: ['not-a-did'],
      }),
    ).toThrow()
    expect(() =>
      networkParams.schema.$parse({
        organizationQuality: { allowed: ['high-quality'] },
      }),
    ).toThrow()
    expect(() =>
      networkParams.schema.$parse({
        organizationQuality: { allowed: 'high-quality', includeUnrated: true },
      }),
    ).toThrow()
  })
})

describe('maearth.following feed Lexicon', () => {
  it('defines followingParams and engagementView with exact semantics', () => {
    expect(maearthLexicon.lexicon).toBe(1)
    expect(maearthLexicon.id).toBe('org.hypercerts.view.maearth')
    expect(Object.keys(maearthDefs).sort()).toEqual(
      sorted(['followingParams', 'engagementView']),
    )

    expect(propertyNames(followingParamsDef, 'properties')).toEqual(
      sorted(['kinds', 'actorDid']),
    )
    expect(followingParamsDef.required ?? []).not.toContain('viewerDid')
    expect(objectAt(followingParamsDef, 'properties')).not.toHaveProperty(
      'viewerDid',
    )
    expect(objectAt(followingParamsDef, 'properties')).not.toHaveProperty(
      '$type',
    )
    const kinds = objectAt(followingParamsDef, 'properties', 'kinds')
    expect(kinds).not.toHaveProperty('maxLength')
    expect(kinds.items).not.toHaveProperty('maxLength')
    expect(valueAt(kinds, 'items')).toMatchObject({
      type: 'string',
      knownValues: ['update', 'repost', 'project-follow', 'account-follow'],
    })
    expect(valueAt(followingParamsDef, 'properties', 'actorDid')).toMatchObject(
      {
        type: 'string',
        format: 'did',
      },
    )

    expect(engagementViewDef.required).toEqual(['uri'])
    expect(propertyNames(engagementViewDef, 'properties')).toEqual(
      sorted(['uri', 'cid', 'likeCount', 'repostCount', 'replyCount']),
    )
    expect(objectAt(engagementViewDef, 'properties')).not.toHaveProperty(
      '$type',
    )
    expect(valueAt(engagementViewDef, 'properties', 'uri')).toMatchObject({
      type: 'string',
      format: 'at-uri',
    })
    expect(valueAt(engagementViewDef, 'properties', 'cid')).toMatchObject({
      type: 'string',
      format: 'cid',
    })
    for (const countField of [
      'likeCount',
      'repostCount',
      'replyCount',
    ] as const) {
      expect(
        valueAt(engagementViewDef, 'properties', countField),
      ).toMatchObject({
        type: 'integer',
        minimum: 0,
      })
    }
    const likeDescription = String(
      valueAt(engagementViewDef, 'properties', 'likeCount', 'description'),
    )
    expect(likeDescription).toMatch(/distinct accounts/)
    expect(likeDescription).toMatch(/current like/)
    expect(likeDescription).toMatch(/this URI/)
    const repostDescription = String(
      valueAt(engagementViewDef, 'properties', 'repostCount', 'description'),
    )
    expect(repostDescription).toMatch(/distinct accounts/)
    expect(repostDescription).toMatch(/current repost/)
    expect(repostDescription).toMatch(/this URI/)
    const replyDescription = String(
      valueAt(engagementViewDef, 'properties', 'replyCount', 'description'),
    )
    expect(replyDescription).toMatch(/current direct replies/)
    expect(replyDescription).toMatch(/comment attachments/)
    expect(replyDescription).toMatch(/subjects/)
    expect(replyDescription).toMatch(/not distinct authors/)
    expect(replyDescription).toMatch(/replies to replies are excluded/)
    for (const description of [
      likeDescription,
      repostDescription,
      replyDescription,
    ]) {
      expect(description).toMatch(/current at response time/)
      expect(description).toMatch(/omitted when unavailable/)
      expect(description).toMatch(/never fails the page/)
    }
  })

  it('generated parsers accept following params and engagement views and reject invalid shapes', () => {
    expect(() =>
      followingParams.schema.$parse({
        $type: 'org.hypercerts.view.maearth#followingParams',
        kinds: ['update', 'repost'],
        actorDid: did,
      }),
    ).not.toThrow()
    expect(() => followingParams.schema.$parse({})).not.toThrow()
    expect(() =>
      followingParams.schema.$parse({ actorDid: 'not-a-did' }),
    ).toThrow()
    expect(() => followingParams.schema.$parse({ kinds: 'update' })).toThrow()

    expect(() =>
      engagementView.schema.$parse({
        $type: 'org.hypercerts.view.maearth#engagementView',
        uri,
        cid,
        likeCount: 0,
        repostCount: 3,
        replyCount: 1,
      }),
    ).not.toThrow()
    expect(() =>
      engagementView.schema.$parse({
        $type: 'org.hypercerts.view.maearth#engagementView',
        uri,
      }),
    ).not.toThrow()
    expect(() => engagementView.schema.$parse({})).toThrow()
    expect(() => engagementView.schema.$parse({ uri, likeCount: -1 })).toThrow()
    expect(() =>
      engagementView.schema.$parse({ uri, repostCount: 1.5 }),
    ).toThrow()
    expect(() =>
      engagementView.schema.$parse({ uri, replyCount: 'one' }),
    ).toThrow()
    expect(() =>
      engagementView.schema.$parse({ uri: 'not-an-at-uri' }),
    ).toThrow()
    expect(() =>
      engagementView.schema.$parse({ uri, cid: 'not-a-cid' }),
    ).toThrow()
  })
})
