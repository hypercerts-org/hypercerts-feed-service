import { existsSync, readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { engagementView } from '../src/lexicons/org/hypercerts/view/defs.js'
import {
  networkParams,
  organizationQualityPolicy,
} from '../src/lexicons/org/hypercerts/view/certifiedNetwork.js'
import { followingParams } from '../src/lexicons/org/hypercerts/view/followingActivity.js'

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

const sharedDefsLexicon = readLexicon('lexicons/org/hypercerts/view/defs.json')
const certifiedLexicon = readLexicon('views/certified-network/lexicon.json')
const followingLexicon = readLexicon('views/following-activity/lexicon.json')
const sharedDefs = objectAt(sharedDefsLexicon, 'defs')
const certifiedDefs = objectAt(certifiedLexicon, 'defs')
const followingDefs = objectAt(followingLexicon, 'defs')
const networkParamsDef = objectAt(certifiedDefs, 'networkParams')
const qualityPolicyDef = objectAt(certifiedDefs, 'organizationQualityPolicy')
const followingParamsDef = objectAt(followingDefs, 'followingParams')
const engagementViewDef = objectAt(sharedDefs, 'engagementView')

const did = 'did:plc:ewvi7nxzyoun6zhxrhs64oiz'
const uri = `at://${did}/org.hypercerts.context.attachment/3kpn`
const cid = 'bafyreia3tbsfxe3cc75xrxyyn6qc42oupi73fxiox76prlyi5bpx7hr72u'

describe('per-feed Lexicon layout', () => {
  it('ships config, query, and lexicon in every required feed folder', () => {
    for (const folder of ['certified-network', 'following-activity']) {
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

    expect(sharedDefs).not.toHaveProperty('feedParams')
    expect(sharedDefs).toHaveProperty('engagementView')
  })
})

describe('certified-network feed Lexicon', () => {
  it('defines only networkParams and its quality policy without viewerDid', () => {
    expect(certifiedLexicon.lexicon).toBe(1)
    expect(certifiedLexicon.id).toBe('org.hypercerts.view.certifiedNetwork')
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
        $type: 'org.hypercerts.view.certifiedNetwork#networkParams',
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

describe('following-activity feed Lexicon', () => {
  it('defines only followingParams and leaves engagementView in shared defs', () => {
    expect(followingLexicon.lexicon).toBe(1)
    expect(followingLexicon.id).toBe('org.hypercerts.view.followingActivity')
    expect(Object.keys(followingDefs).sort()).toEqual(['followingParams'])
    expect(followingDefs).not.toHaveProperty('engagementView')
    expect(sharedDefs).toHaveProperty('engagementView')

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
  })

  it('generated parsers accept following params and engagement views and reject invalid shapes', () => {
    expect(() =>
      followingParams.schema.$parse({
        $type: 'org.hypercerts.view.followingActivity#followingParams',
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
        $type: 'org.hypercerts.view.defs#engagementView',
        uri,
        cid,
        likeCount: 0,
        repostCount: 3,
        replyCount: 1,
      }),
    ).not.toThrow()
    expect(() =>
      engagementView.schema.$parse({
        $type: 'org.hypercerts.view.defs#engagementView',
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
