import { readFileSync } from 'node:fs'

import { jsonToLex } from '@atproto/lex'
import { describe, expect, it } from 'vitest'

import {
  accountRef,
  activityRecordView,
  actorViewBasic,
  collectionRecordView,
  engagementView,
  groupMember,
  groupView,
  itemView,
  recordRef,
  recordViewBasic,
  updateRecordView,
} from '../src/lexicons/org/hypercerts/view/defs.js'
import { $output as describeOutput } from '../src/lexicons/org/hypercerts/view/describeViews.js'
import {
  $input as feedInput,
  $output as feedOutput,
} from '../src/lexicons/org/hypercerts/view/getFeed.js'
import {
  $input as skeletonInput,
  $output as skeletonOutput,
} from '../src/lexicons/org/hypercerts/view/getFeedSkeleton.js'

type JsonObject = Record<string, unknown>

const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isJsonArray = (value: unknown): value is readonly unknown[] =>
  Array.isArray(value)

const asJsonObject = (value: unknown): JsonObject => {
  if (!isJsonObject(value)) throw new Error('Expected a Lexicon JSON object')
  return value
}

const valueAt = (root: JsonObject, ...path: string[]): unknown => {
  let value: unknown = root
  for (const key of path) {
    value = asJsonObject(value)[key]
  }
  return value
}

const objectAt = (root: JsonObject, ...path: string[]): JsonObject =>
  asJsonObject(valueAt(root, ...path))

const arrayAt = (root: JsonObject, ...path: string[]): readonly unknown[] => {
  const value = valueAt(root, ...path)
  if (!isJsonArray(value)) throw new Error('Expected a Lexicon JSON array')
  return value
}

const readLexicon = (relativePath: string): JsonObject => {
  const source = readFileSync(
    new URL(`../lexicons/${relativePath}`, import.meta.url),
    'utf8',
  )
  const value: unknown = JSON.parse(source)
  if (!isJsonObject(value)) throw new Error('Expected a Lexicon document')
  return value
}

const readGenerated = (relativePath: string): string =>
  readFileSync(
    new URL(`../src/lexicons/${relativePath}`, import.meta.url),
    'utf8',
  )

const errorNames = (main: JsonObject): readonly unknown[] =>
  arrayAt(main, 'errors').map((error) => valueAt(asJsonObject(error), 'name'))

const propertyNames = (root: JsonObject, ...path: string[]): string[] =>
  Object.keys(objectAt(root, ...path)).sort()

const sorted = (values: readonly string[]): string[] => [...values].sort()

const defsLexicon = readLexicon('org/hypercerts/view/defs.json')
const feedLexicon = readLexicon('org/hypercerts/view/getFeed.json')
const skeletonLexicon = readLexicon('org/hypercerts/view/getFeedSkeleton.json')
const describeLexicon = readLexicon('org/hypercerts/view/describeViews.json')

const defs = objectAt(defsLexicon, 'defs')
const feedMain = objectAt(feedLexicon, 'defs', 'main')
const skeletonMain = objectAt(skeletonLexicon, 'defs', 'main')
const describeMain = objectAt(describeLexicon, 'defs', 'main')

const viewerDid = 'did:plc:ar7c4by46qjdydhdevvrndac'
const actorDid = 'did:plc:ewvi7nxzyoun6zhxrhs64oiz'
const activityUri = `at://${actorDid}/org.hypercerts.claim.activity/3kpn`
const collectionUri = `at://${actorDid}/org.hypercerts.collection/3kpn`
const updateUri = `at://${actorDid}/org.hypercerts.claim.activity/update`
const engagementUri = `at://${actorDid}/org.hypercerts.context.attachment/engagement`
const targetUri = `at://${actorDid}/org.hypercerts.claim.activity/target`
const cid = 'bafyreia3tbsfxe3cc75xrxyyn6qc42oupi73fxiox76prlyi5bpx7hr72u'
const blobCid = 'bafkreiehxpuhtr5f6v4eu4byjo2j7kkrhjvd7psmfu4imnpdzb3bdqb7vy'
const createdAt = '2026-07-21T10:00:00.000Z'
const feedItemType = 'org.hypercerts.view.defs#itemView'
const groupViewType = 'org.hypercerts.view.defs#groupView'
const groupMemberType = 'org.hypercerts.view.defs#groupMember'
const accountRefType = 'org.hypercerts.view.defs#accountRef'
const recordRefType = 'org.hypercerts.view.defs#recordRef'
const recordViewBasicType = 'org.hypercerts.view.defs#recordViewBasic'
const activityRecordViewType = 'org.hypercerts.view.defs#activityRecordView'
const collectionRecordViewType = 'org.hypercerts.view.defs#collectionRecordView'
const updateRecordViewType = 'org.hypercerts.view.defs#updateRecordView'
const engagementViewType = 'org.hypercerts.view.defs#engagementView'

const uriImage = {
  $type: 'org.hypercerts.defs#uri',
  uri: 'https://example.com/image.png',
}
const blobJson = {
  $type: 'blob',
  ref: { $link: blobCid },
  mimeType: 'image/png',
  size: 128,
}
const blob = jsonToLex(blobJson, { strict: true })
const smallImage = {
  $type: 'org.hypercerts.defs#smallImage',
  image: blob,
}
const largeImage = {
  $type: 'org.hypercerts.defs#largeImage',
  image: blob,
}
const smallBlob = {
  $type: 'org.hypercerts.defs#smallBlob',
  blob,
}
const target = { uri: targetUri, cid }

const accountReference = { $type: accountRefType, did: actorDid }
const recordReference = { $type: recordRefType, uri: targetUri, cid }

const itemViewFixture: JsonObject = {
  $type: feedItemType,
  uri: activityUri,
  cid,
  kind: 'cert',
  actor: accountReference,
  subject: recordReference,
  context: accountReference,
  sortAt: createdAt,
  createdAt,
}

const accountMember = {
  $type: groupMemberType,
  ref: accountReference,
}
const recordMember = {
  $type: groupMemberType,
  ref: recordReference,
}

const groupViewFixture: JsonObject = {
  $type: groupViewType,
  kind: 'project-follow',
  count: 12,
  anchor: 'subject',
  actors: [accountMember],
  subjects: [recordMember],
  from: '2026-07-21T09:00:00.000Z',
  sortAt: createdAt,
}

const actorViewFixture = {
  did: actorDid,
  handle: 'actor.example',
  displayName: 'Actor',
  avatar: uriImage,
  avatarUrl: 'https://example.com/avatar.png',
  isOrganization: false,
}

const recordViews = [
  {
    $type: recordViewBasicType,
    uri: targetUri,
    cid,
    subtype: 'activity',
    title: 'Watershed activity',
    shortDescription: 'A short summary.',
    image: uriImage,
    imageUrl: 'https://example.com/record.png',
  },
  {
    $type: activityRecordViewType,
    uri: activityUri,
    cid,
    title: 'Restore the watershed',
    shortDescription: 'A short summary.',
    image: uriImage,
    createdAt,
    startDate: createdAt,
    endDate: createdAt,
    locationCount: 2,
  },
  {
    $type: collectionRecordViewType,
    uri: collectionUri,
    cid,
    collectionType: 'project',
    title: 'Watershed projects',
    shortDescription: 'A short summary.',
    image: largeImage,
    createdAt,
    itemCount: 3,
  },
  {
    $type: updateRecordViewType,
    uri: updateUri,
    cid,
    title: 'Field report',
    shortDescription: 'A short summary.',
    image: smallBlob,
    createdAt,
    target,
  },
  {
    $type: engagementViewType,
    uri: engagementUri,
    cid,
    likeCount: 5,
    repostCount: 2,
    replyCount: 1,
  },
]

const viewInfoFixture = {
  id: 'certified-network',
  description: 'Certified network activity.',
  requiresViewer: true,
  kinds: ['cert', 'collection'],
  params: [
    { name: 'kinds', description: 'Kinds to return.' },
    {
      name: 'trustedEvaluators',
      description: 'Evaluators whose endorsements extend the scope.',
    },
  ],
  paramsType: 'org.hypercerts.view.certifiedNetwork#networkParams',
  recordTypes: [
    recordViewBasicType,
    activityRecordViewType,
    collectionRecordViewType,
    updateRecordViewType,
    engagementViewType,
  ],
}

describe('shared view Lexicon contract', () => {
  it('defines exactly the shared view definitions and field sets', () => {
    const expectedShapes = {
      accountRef: { required: ['did'], optional: [] },
      recordRef: { required: ['uri'], optional: ['cid'] },
      actorViewBasic: {
        required: ['did'],
        optional: [
          'handle',
          'displayName',
          'avatar',
          'avatarUrl',
          'isOrganization',
        ],
      },
      recordViewBasic: {
        required: ['uri'],
        optional: [
          'cid',
          'subtype',
          'title',
          'shortDescription',
          'image',
          'imageUrl',
        ],
      },
      activityRecordView: {
        required: ['uri', 'title'],
        optional: [
          'cid',
          'shortDescription',
          'image',
          'imageUrl',
          'createdAt',
          'startDate',
          'endDate',
          'locationCount',
        ],
      },
      collectionRecordView: {
        required: ['uri', 'title'],
        optional: [
          'cid',
          'collectionType',
          'shortDescription',
          'image',
          'imageUrl',
          'createdAt',
          'itemCount',
        ],
      },
      updateRecordView: {
        required: ['uri'],
        optional: [
          'cid',
          'title',
          'shortDescription',
          'image',
          'imageUrl',
          'createdAt',
          'target',
        ],
      },
      engagementView: {
        required: ['uri'],
        optional: ['cid', 'likeCount', 'repostCount', 'replyCount'],
      },
      itemView: {
        required: ['uri', 'kind', 'actor', 'sortAt'],
        optional: ['cid', 'subject', 'context', 'createdAt'],
      },
      groupMember: {
        required: ['ref'],
        optional: [],
      },
      groupView: {
        required: ['kind', 'count', 'actors', 'sortAt'],
        optional: ['anchor', 'subjects', 'from'],
      },
    } as const

    expect(Object.keys(defs).sort()).toEqual(
      sorted(Object.keys(expectedShapes)),
    )

    for (const [name, shape] of Object.entries(expectedShapes)) {
      expect(propertyNames(defs, name, 'properties')).toEqual(
        sorted([...shape.required, ...shape.optional]),
      )
      expect(valueAt(defs, name, 'required')).toEqual(shape.required)
    }

    expect(propertyNames(defs, 'accountRef', 'properties')).toEqual(['did'])
    expect(valueAt(defs, 'accountRef', 'properties', 'did')).toMatchObject({
      type: 'string',
      format: 'did',
      maxLength: 256,
    })
    expect(valueAt(defs, 'recordRef', 'properties')).toMatchObject({
      uri: { type: 'string', format: 'at-uri' },
      cid: { type: 'string', format: 'cid' },
    })

    expect(valueAt(defs, 'actorViewBasic', 'properties')).toMatchObject({
      did: { type: 'string', format: 'did' },
      handle: { type: 'string', format: 'handle' },
      displayName: {
        type: 'string',
        maxLength: 640,
        maxGraphemes: 64,
      },
      avatar: {
        type: 'union',
        closed: false,
        refs: ['org.hypercerts.defs#uri', 'org.hypercerts.defs#smallImage'],
      },
      avatarUrl: { type: 'string', format: 'uri' },
      isOrganization: { type: 'boolean' },
    })
    expect(valueAt(defs, 'recordViewBasic', 'properties')).toMatchObject({
      uri: { type: 'string', format: 'at-uri' },
      cid: { type: 'string', format: 'cid' },
      subtype: { type: 'string', maxLength: 64 },
      title: { type: 'string', maxLength: 800, maxGraphemes: 80 },
      shortDescription: {
        type: 'string',
        maxLength: 5000,
        maxGraphemes: 500,
      },
      image: {
        type: 'union',
        closed: false,
        refs: [
          'org.hypercerts.defs#uri',
          'org.hypercerts.defs#smallImage',
          'org.hypercerts.defs#largeImage',
          'org.hypercerts.defs#smallBlob',
        ],
      },
      imageUrl: { type: 'string', format: 'uri' },
    })

    for (const name of [
      'activityRecordView',
      'collectionRecordView',
      'updateRecordView',
      'engagementView',
    ] as const) {
      expect(valueAt(defs, name, 'properties', 'uri')).toMatchObject({
        type: 'string',
        format: 'at-uri',
      })
      expect(valueAt(defs, name, 'properties', 'cid')).toMatchObject({
        type: 'string',
        format: 'cid',
      })
    }
    expect(valueAt(defs, 'activityRecordView', 'properties')).toMatchObject({
      title: { type: 'string' },
      image: {
        type: 'union',
        closed: false,
        refs: ['org.hypercerts.defs#uri', 'org.hypercerts.defs#smallImage'],
      },
      locationCount: { type: 'integer', minimum: 0 },
    })
    expect(valueAt(defs, 'collectionRecordView', 'properties')).toMatchObject({
      title: { type: 'string' },
      image: {
        type: 'union',
        closed: false,
        refs: [
          'org.hypercerts.defs#uri',
          'org.hypercerts.defs#smallImage',
          'org.hypercerts.defs#largeImage',
        ],
      },
      itemCount: { type: 'integer', minimum: 0 },
    })
    expect(valueAt(defs, 'updateRecordView', 'properties')).toMatchObject({
      image: {
        type: 'union',
        closed: false,
        refs: ['org.hypercerts.defs#uri', 'org.hypercerts.defs#smallBlob'],
      },
      target: {
        type: 'ref',
        ref: 'com.atproto.repo.strongRef',
      },
    })

    expect(valueAt(defs, 'engagementView', 'properties')).toMatchObject({
      likeCount: { type: 'integer', minimum: 0 },
      repostCount: { type: 'integer', minimum: 0 },
      replyCount: { type: 'integer', minimum: 0 },
    })

    expect(valueAt(defs, 'itemView', 'properties', 'kind')).toMatchObject({
      type: 'string',
      maxLength: 64,
    })
    for (const field of ['actor', 'subject', 'context'] as const) {
      expect(valueAt(defs, 'itemView', 'properties', field)).toMatchObject({
        type: 'union',
        closed: false,
        refs: ['#accountRef', '#recordRef'],
      })
    }

    expect(valueAt(defs, 'groupMember', 'properties')).toMatchObject({
      ref: {
        type: 'union',
        closed: false,
        refs: ['#accountRef', '#recordRef'],
      },
    })
    expect(valueAt(defs, 'groupMember', 'properties', 'ref', 'refs')).toEqual([
      '#accountRef',
      '#recordRef',
    ])

    expect(valueAt(defs, 'groupView', 'properties', 'kind')).toMatchObject({
      type: 'string',
      maxLength: 64,
    })
    expect(
      valueAt(defs, 'groupView', 'properties', 'kind', 'knownValues'),
    ).toEqual(valueAt(defs, 'itemView', 'properties', 'kind', 'knownValues'))
    expect(valueAt(defs, 'groupView', 'properties', 'count')).toMatchObject({
      type: 'integer',
      minimum: 1,
    })
    expect(valueAt(defs, 'groupView', 'properties', 'anchor')).toMatchObject({
      type: 'string',
      maxLength: 16,
      knownValues: ['actor', 'subject'],
    })
    for (const field of ['actors', 'subjects'] as const) {
      expect(valueAt(defs, 'groupView', 'properties', field)).toMatchObject({
        type: 'array',
        items: { type: 'ref', ref: '#groupMember' },
      })
      expect(
        valueAt(defs, 'groupView', 'properties', field),
      ).not.toHaveProperty('maxLength')
    }
    expect(valueAt(defs, 'groupView', 'properties', 'from')).toMatchObject({
      type: 'string',
      format: 'datetime',
    })
    expect(valueAt(defs, 'groupView', 'properties', 'sortAt')).toMatchObject({
      type: 'string',
      format: 'datetime',
    })
    for (const field of ['actors', 'subjects'] as const) {
      const description = valueAt(
        defs,
        'groupView',
        'properties',
        field,
        'description',
      )
      expect(description).toContain('10')
      expect(description).toContain('newest first')
    }
  })

  it('keeps itemView unions limited to accountRef and recordRef', () => {
    for (const field of ['actor', 'subject', 'context'] as const) {
      expect(valueAt(defs, 'itemView', 'properties', field, 'refs')).toEqual([
        '#accountRef',
        '#recordRef',
      ])
    }
    expect(valueAt(defs, 'itemView', 'properties', 'sortAt')).toMatchObject({
      type: 'string',
      format: 'datetime',
    })
    expect(valueAt(defs, 'itemView', 'properties', 'createdAt')).toMatchObject({
      type: 'string',
      format: 'datetime',
    })
    expect(propertyNames(defs, 'itemView', 'properties')).not.toContain(
      'content',
    )
  })

  it('removes old shared definitions and fields from committed and generated Lexicons', () => {
    const forbiddenNames = [
      'feedParams',
      'externalParty',
      'evaluationView',
      'measurementView',
      'aggregate',
      'aggregates',
      'distinctCount',
      'sampleOf',
      'sample',
      'include',
    ] as const

    const sources = [
      JSON.stringify(defsLexicon),
      JSON.stringify(feedLexicon),
      JSON.stringify(skeletonLexicon),
      JSON.stringify(describeLexicon),
      readGenerated('org/hypercerts/view/defs.defs.ts'),
      readGenerated('org/hypercerts/view/getFeed.defs.ts'),
      readGenerated('org/hypercerts/view/getFeedSkeleton.defs.ts'),
      readGenerated('org/hypercerts/view/describeViews.defs.ts'),
    ]

    for (const name of forbiddenNames) {
      const pattern = new RegExp(`\\b${name}\\b`)
      for (const source of sources) {
        expect(source).not.toMatch(pattern)
      }
    }

    expect(defs).not.toHaveProperty('feedParams')
    expect(defs).not.toHaveProperty('externalParty')
    expect(defs).not.toHaveProperty('evaluationView')
    expect(defs).not.toHaveProperty('measurementView')
    expect(defs).not.toHaveProperty('aggregate')
    expect(defs).toHaveProperty('groupView')
    expect(defs).not.toHaveProperty('organizationQualityPolicy')
    for (const countField of ['likeCount', 'repostCount', 'replyCount']) {
      expect(propertyNames(defs, 'itemView', 'properties')).not.toContain(
        countField,
      )
      expect(propertyNames(defs, 'recordRef', 'properties')).not.toContain(
        countField,
      )
    }

    const groupViewProperties = propertyNames(defs, 'groupView', 'properties')
    for (const oldField of [
      'sampleOf',
      'sample',
      'to',
      'distinctCount',
      'aggregates',
      'subject',
    ]) {
      expect(groupViewProperties).not.toContain(oldField)
    }

    const generatedDefs = readGenerated('org/hypercerts/view/defs.defs.ts')
    const generatedGroupViewSchema = generatedDefs.slice(
      generatedDefs.indexOf('const groupView ='),
      generatedDefs.indexOf('export { groupView }'),
    )
    expect(generatedGroupViewSchema).not.toMatch(
      /^\s+(?:sampleOf|sample|to|distinctCount|aggregates|aggregate|subject):/m,
    )
    expect(
      propertyNames(
        feedLexicon,
        'defs',
        'main',
        'input',
        'schema',
        'properties',
      ),
    ).toEqual(sorted(['feedId', 'viewerDid', 'params', 'limit', 'cursor']))
    expect(
      propertyNames(
        skeletonLexicon,
        'defs',
        'main',
        'input',
        'schema',
        'properties',
      ),
    ).toEqual(sorted(['feedId', 'viewerDid', 'params', 'limit', 'cursor']))
  })

  it('defines identical getFeed and getFeedSkeleton request wrappers', () => {
    const feedInputSchema = valueAt(feedLexicon, 'defs', 'main', 'input')
    const skeletonInputSchema = valueAt(
      skeletonLexicon,
      'defs',
      'main',
      'input',
    )
    expect(feedInputSchema).toEqual(skeletonInputSchema)
    expect(feedInputSchema).toMatchObject({
      encoding: 'application/json',
      schema: {
        type: 'object',
        required: ['feedId'],
      },
    })

    const properties = objectAt(
      feedLexicon,
      'defs',
      'main',
      'input',
      'schema',
      'properties',
    )
    expect(Object.keys(properties).sort()).toEqual(
      sorted(['feedId', 'viewerDid', 'params', 'limit', 'cursor']),
    )
    expect(properties).not.toHaveProperty('include')

    expect(valueAt(properties, 'feedId')).toMatchObject({
      type: 'string',
      maxLength: 512,
    })
    expect(valueAt(properties, 'feedId')).not.toHaveProperty('knownValues')
    expect(valueAt(properties, 'viewerDid')).toMatchObject({
      type: 'string',
      format: 'did',
      maxLength: 256,
    })
    expect(valueAt(properties, 'params')).toMatchObject({
      type: 'union',
      closed: false,
      refs: [],
    })
    expect(valueAt(properties, 'params', 'refs')).toEqual([])
    expect(valueAt(properties, 'params')).not.toHaveProperty('properties')
    expect(JSON.stringify(valueAt(properties, 'params'))).not.toContain(
      'viewerDid',
    )
    expect(valueAt(properties, 'limit')).toMatchObject({
      type: 'integer',
      minimum: 1,
      maximum: 100,
    })
    expect(valueAt(properties, 'cursor')).toMatchObject({
      type: 'string',
      maxLength: 4096,
    })

    expect(errorNames(feedMain)).toEqual([
      'InvalidRequest',
      'AuthenticationRequired',
      'UnsupportedFeed',
      'InvalidCursor',
      'InternalError',
    ])
    expect(errorNames(skeletonMain)).toEqual(errorNames(feedMain))
  })

  it('defines getFeed and getFeedSkeleton output unions without legacy record views', () => {
    expect(valueAt(feedMain, 'output', 'schema', 'required')).toEqual([
      'feed',
      'actors',
      'records',
    ])
    expect(
      propertyNames(
        feedLexicon,
        'defs',
        'main',
        'output',
        'schema',
        'properties',
      ),
    ).toEqual(sorted(['feed', 'actors', 'records', 'cursor']))
    expect(
      valueAt(feedMain, 'output', 'schema', 'properties', 'feed', 'items'),
    ).toMatchObject({
      type: 'union',
      closed: false,
      refs: [
        'org.hypercerts.view.defs#itemView',
        'org.hypercerts.view.defs#groupView',
      ],
    })
    expect(
      valueAt(
        feedMain,
        'output',
        'schema',
        'properties',
        'feed',
        'items',
        'refs',
      ),
    ).toEqual([
      'org.hypercerts.view.defs#itemView',
      'org.hypercerts.view.defs#groupView',
    ])
    expect(
      valueAt(feedMain, 'output', 'schema', 'properties', 'actors', 'items'),
    ).toEqual({
      type: 'ref',
      ref: 'org.hypercerts.view.defs#actorViewBasic',
    })
    expect(
      valueAt(feedMain, 'output', 'schema', 'properties', 'records', 'items'),
    ).toMatchObject({
      type: 'union',
      closed: false,
      refs: [
        'org.hypercerts.view.defs#recordViewBasic',
        'org.hypercerts.view.defs#activityRecordView',
        'org.hypercerts.view.defs#collectionRecordView',
        'org.hypercerts.view.defs#updateRecordView',
        'org.hypercerts.view.defs#engagementView',
      ],
    })
    expect(
      valueAt(feedMain, 'output', 'schema', 'properties', 'cursor'),
    ).toMatchObject({
      type: 'string',
      maxLength: 4096,
    })
    expect(
      valueAt(
        feedMain,
        'output',
        'schema',
        'properties',
        'records',
        'description',
      ),
    ).toContain('at most one record view per URI')

    expect(valueAt(skeletonMain, 'output', 'schema', 'required')).toEqual([
      'feed',
    ])
    expect(
      propertyNames(
        skeletonLexicon,
        'defs',
        'main',
        'output',
        'schema',
        'properties',
      ),
    ).toEqual(sorted(['feed', 'cursor']))
    expect(
      valueAt(skeletonMain, 'output', 'schema', 'properties', 'feed', 'items'),
    ).toMatchObject({
      type: 'union',
      closed: false,
      refs: [
        'org.hypercerts.view.defs#itemView',
        'org.hypercerts.view.defs#groupView',
      ],
    })
    expect(
      valueAt(
        skeletonMain,
        'output',
        'schema',
        'properties',
        'feed',
        'items',
        'refs',
      ),
    ).toEqual([
      'org.hypercerts.view.defs#itemView',
      'org.hypercerts.view.defs#groupView',
    ])
    expect(
      objectAt(
        skeletonLexicon,
        'defs',
        'main',
        'output',
        'schema',
        'properties',
      ),
    ).not.toHaveProperty('actors')
    expect(
      objectAt(
        skeletonLexicon,
        'defs',
        'main',
        'output',
        'schema',
        'properties',
      ),
    ).not.toHaveProperty('records')
  })

  it('defines the public describeViews query and exact viewInfo shape', () => {
    expect(valueAt(describeLexicon, 'id')).toBe(
      'org.hypercerts.view.describeViews',
    )
    expect(valueAt(describeMain, 'type')).toBe('query')
    expect(describeMain).not.toHaveProperty('input')
    expect(errorNames(describeMain)).toEqual(['InternalError'])

    expect(valueAt(describeMain, 'output', 'schema', 'required')).toEqual([
      'views',
    ])
    expect(
      valueAt(describeMain, 'output', 'schema', 'properties', 'views', 'items'),
    ).toEqual({
      type: 'ref',
      ref: '#viewInfo',
    })
    expect(Object.keys(objectAt(describeLexicon, 'defs')).sort()).toEqual(
      sorted(['main', 'viewInfo', 'viewParam']),
    )

    expect(valueAt(describeLexicon, 'defs', 'viewInfo', 'required')).toEqual([
      'id',
      'requiresViewer',
      'kinds',
      'params',
      'recordTypes',
    ])
    expect(
      propertyNames(describeLexicon, 'defs', 'viewInfo', 'properties'),
    ).toEqual(
      sorted([
        'id',
        'description',
        'requiresViewer',
        'kinds',
        'params',
        'paramsType',
        'recordTypes',
      ]),
    )
    expect(
      valueAt(describeLexicon, 'defs', 'viewInfo', 'properties', 'id'),
    ).toMatchObject({
      type: 'string',
      maxLength: 512,
    })
    expect(
      valueAt(
        describeLexicon,
        'defs',
        'viewInfo',
        'properties',
        'requiresViewer',
      ),
    ).toMatchObject({ type: 'boolean' })
    expect(
      valueAt(describeLexicon, 'defs', 'viewInfo', 'properties', 'kinds'),
    ).toMatchObject({
      type: 'array',
      items: { type: 'string', maxLength: 64 },
    })
    expect(
      valueAt(describeLexicon, 'defs', 'viewInfo', 'properties', 'params'),
    ).toMatchObject({
      type: 'array',
      items: { type: 'ref', ref: '#viewParam' },
    })
    expect(
      valueAt(describeLexicon, 'defs', 'viewInfo', 'properties', 'paramsType'),
    ).toMatchObject({
      type: 'string',
      maxLength: 512,
    })
    expect(
      valueAt(describeLexicon, 'defs', 'viewInfo', 'properties', 'paramsType'),
    ).not.toHaveProperty('format')
    expect(
      valueAt(describeLexicon, 'defs', 'viewInfo', 'properties', 'recordTypes'),
    ).toMatchObject({
      type: 'array',
      items: { type: 'string', maxLength: 512 },
    })

    expect(valueAt(describeLexicon, 'defs', 'viewParam', 'required')).toEqual([
      'name',
      'description',
    ])
    expect(
      propertyNames(describeLexicon, 'defs', 'viewParam', 'properties'),
    ).toEqual(sorted(['name', 'description']))
    expect(
      valueAt(describeLexicon, 'defs', 'viewParam', 'properties'),
    ).toMatchObject({
      name: { type: 'string' },
      description: { type: 'string' },
    })
  })

  it('keeps every union in the shared view Lexicons open', () => {
    for (const lexicon of [
      defsLexicon,
      feedLexicon,
      skeletonLexicon,
      describeLexicon,
    ]) {
      expect(JSON.stringify(lexicon)).not.toContain('"closed":true')
    }
  })

  it('parses representative valid requests and rejects invalid shared fields', () => {
    const feedRequest = {
      feedId: 'certified-network',
      viewerDid,
      params: {
        $type: 'org.hypercerts.view.certifiedNetwork#networkParams',
        kinds: ['cert'],
      },
      limit: 20,
      cursor: 'next-page',
    }

    for (const parser of [feedInput, skeletonInput]) {
      expect(() => parser.schema.$parse(feedRequest)).not.toThrow()
      expect(() =>
        parser.schema.$parse({
          feedId: 'future.feed',
          params: {
            $type: 'org.hypercerts.view.future#params',
            future: true,
          },
        }),
      ).not.toThrow()
      expect(() =>
        parser.schema.$parse({
          feedId: 'future.feed',
        }),
      ).not.toThrow()

      expect(() =>
        parser.schema.$parse({
          viewerDid,
        }),
      ).toThrow()
      expect(() =>
        parser.schema.$parse({
          feedId: 'future.feed',
          viewerDid: 'not-a-did',
        }),
      ).toThrow()
      expect(() =>
        parser.schema.$parse({
          feedId: 'future.feed',
          params: { kinds: ['cert'] },
        }),
      ).toThrow()
      expect(() =>
        parser.schema.$parse({
          feedId: 'future.feed',
          params: { $type: 42 },
        }),
      ).toThrow()
    }
  })

  it('parses representative valid getFeed and getFeedSkeleton responses', () => {
    const response = {
      feed: [
        itemViewFixture,
        {
          $type: feedItemType,
          uri: updateUri,
          kind: 'endorsement',
          actor: recordReference,
          sortAt: createdAt,
        },
      ],
      actors: [actorViewFixture],
      records: recordViews,
      cursor: 'next-page',
    }
    expect(() => feedOutput.schema.$parse(response)).not.toThrow()
    expect(() =>
      feedOutput.schema.$parse({
        feed: [],
        actors: [],
        records: [],
      }),
    ).not.toThrow()
    expect(() =>
      feedOutput.schema.$parse({
        feed: [{ $type: 'app.example.view#futureRow', sortAt: createdAt }],
        actors: [],
        records: [{ $type: 'app.example.view#futureRecord' }],
      }),
    ).not.toThrow()

    expect(() => feedOutput.schema.$parse({ feed: [], actors: [] })).toThrow()
    expect(() => feedOutput.schema.$parse({ feed: [], records: [] })).toThrow()
    expect(() =>
      feedOutput.schema.$parse({ actors: [], records: [] }),
    ).toThrow()

    const missingSortAt: JsonObject = { ...itemViewFixture }
    delete missingSortAt.sortAt
    expect(() =>
      feedOutput.schema.$parse({
        feed: [missingSortAt],
        actors: [],
        records: [],
      }),
    ).toThrow()
    expect(() =>
      feedOutput.schema.$parse({
        feed: [
          {
            ...itemViewFixture,
            actor: { $type: accountRefType, did: 'not-a-did' },
          },
        ],
        actors: [],
        records: [],
      }),
    ).toThrow()
    expect(() =>
      feedOutput.schema.$parse({
        feed: [],
        actors: [{ ...actorViewFixture, did: 'not-a-did' }],
        records: [],
      }),
    ).toThrow()
    expect(() =>
      feedOutput.schema.$parse({
        feed: [],
        actors: [],
        records: [{ $type: recordViewBasicType, title: 'Missing URI' }],
      }),
    ).toThrow()

    expect(() =>
      skeletonOutput.schema.$parse({ feed: [itemViewFixture] }),
    ).not.toThrow()
    expect(() =>
      skeletonOutput.schema.$parse({ feed: [], cursor: 'next-page' }),
    ).not.toThrow()
    expect(() =>
      skeletonOutput.schema.$parse({ cursor: 'next-page' }),
    ).toThrow()
    expect(() =>
      skeletonOutput.schema.$parse({
        feed: [{ ...itemViewFixture, kind: 42 }],
      }),
    ).toThrow()
  })

  it('parses representative describeViews output and rejects missing view fields', () => {
    expect(() =>
      describeOutput.schema.$parse({
        views: [
          viewInfoFixture,
          {
            id: 'following-activity',
            requiresViewer: false,
            kinds: [],
            params: [],
            recordTypes: [],
          },
        ],
      }),
    ).not.toThrow()

    expect(() =>
      describeOutput.schema.$parse({
        views: [{ id: 'certified-network', kinds: [], params: [] }],
      }),
    ).toThrow()
    expect(() =>
      describeOutput.schema.$parse({
        views: [
          {
            ...viewInfoFixture,
            params: [{ name: 'kinds' }],
          },
        ],
      }),
    ).toThrow()
    expect(() =>
      describeOutput.schema.$parse({
        views: [
          {
            ...viewInfoFixture,
            paramsType: 'org.hypercerts.view.followingActivity#followingParams',
          },
        ],
      }),
    ).not.toThrow()
    expect(() =>
      describeOutput.schema.$parse({
        views: [{ ...viewInfoFixture, paramsType: 42 }],
      }),
    ).toThrow()
    expect(() =>
      describeOutput.schema.$parse({
        views: [{ ...viewInfoFixture, paramsType: 'x'.repeat(513) }],
      }),
    ).toThrow()
    const missingRecordTypes: JsonObject = { ...viewInfoFixture }
    delete missingRecordTypes.recordTypes
    expect(() =>
      describeOutput.schema.$parse({ views: [missingRecordTypes] }),
    ).toThrow()
    expect(() =>
      describeOutput.schema.$parse({
        views: [{ ...viewInfoFixture, recordTypes: [42] }],
      }),
    ).toThrow()
    expect(() =>
      describeOutput.schema.$parse({
        views: [{ ...viewInfoFixture, recordTypes: ['x'.repeat(513)] }],
      }),
    ).toThrow()
    expect(() => describeOutput.schema.$parse({ views: {} })).toThrow()
  })

  it('parses representative shared definition values and rejects missing required fields', () => {
    expect(() => accountRef.schema.$parse({ did: actorDid })).not.toThrow()
    expect(() => accountRef.schema.$parse({})).toThrow()
    expect(() => recordRef.schema.$parse({ uri: targetUri, cid })).not.toThrow()
    expect(() => recordRef.schema.$parse({ uri: targetUri })).not.toThrow()
    expect(() => recordRef.schema.$parse({ cid })).toThrow()
    expect(() => actorViewBasic.schema.$parse(actorViewFixture)).not.toThrow()
    expect(() => actorViewBasic.schema.$parse({})).toThrow()
    expect(() => recordViewBasic.schema.$parse(recordViews[0])).not.toThrow()
    expect(() =>
      recordViewBasic.schema.$parse({ title: 'Missing URI' }),
    ).toThrow()
    expect(() => activityRecordView.schema.$parse(recordViews[1])).not.toThrow()
    expect(() =>
      activityRecordView.schema.$parse({
        uri: activityUri,
        title: 'With small image',
        image: smallImage,
      }),
    ).not.toThrow()
    expect(() =>
      activityRecordView.schema.$parse({ uri: activityUri }),
    ).toThrow()
    expect(() =>
      collectionRecordView.schema.$parse(recordViews[2]),
    ).not.toThrow()
    expect(() =>
      collectionRecordView.schema.$parse({ uri: collectionUri }),
    ).toThrow()
    expect(() => updateRecordView.schema.$parse(recordViews[3])).not.toThrow()
    expect(() => updateRecordView.schema.$parse({})).toThrow()
    expect(() => engagementView.schema.$parse(recordViews[4])).not.toThrow()
    expect(() =>
      engagementView.schema.$parse({ uri: activityUri }),
    ).not.toThrow()
    expect(() => engagementView.schema.$parse({})).toThrow()
    expect(() =>
      engagementView.schema.$parse({ uri: activityUri, likeCount: -1 }),
    ).toThrow()
    expect(() => itemView.schema.$parse(itemViewFixture)).not.toThrow()
    expect(() =>
      itemView.schema.$parse({ ...itemViewFixture, actor: undefined }),
    ).toThrow()
  })

  it('parses representative grouped rows and rejects invalid group fields', () => {
    expect(() => groupMember.schema.$parse(accountMember)).not.toThrow()
    expect(() => groupMember.schema.$parse(recordMember)).not.toThrow()
    expect(() => groupMember.schema.$parse({})).toThrow()
    expect(() => groupMember.schema.$parse({ ref: 'not-a-ref' })).toThrow()
    expect(() =>
      groupMember.schema.$parse({
        ref: { $type: accountRefType, did: 'not-a-did' },
      }),
    ).toThrow()
    expect(() =>
      groupMember.schema.$parse({ ref: { $type: recordRefType } }),
    ).toThrow()

    expect(() => groupView.schema.$parse(groupViewFixture)).not.toThrow()
    expect(() =>
      groupView.schema.$parse({
        kind: 'endorsement',
        count: 1,
        actors: [accountMember],
        sortAt: createdAt,
      }),
    ).not.toThrow()
    expect(() =>
      groupView.schema.$parse({
        ...groupViewFixture,
        anchor: 'future-anchor',
        kind: 'future-kind',
      }),
    ).not.toThrow()

    const missingCount: JsonObject = { ...groupViewFixture }
    delete missingCount.count
    const missingActors: JsonObject = { ...groupViewFixture }
    delete missingActors.actors
    const missingSortAt: JsonObject = { ...groupViewFixture }
    delete missingSortAt.sortAt
    for (const missingRequired of [
      missingCount,
      missingActors,
      missingSortAt,
    ]) {
      expect(() => groupView.schema.$parse(missingRequired)).toThrow()
    }
    expect(() =>
      groupView.schema.$parse({ ...groupViewFixture, count: 0 }),
    ).toThrow()
    expect(() =>
      groupView.schema.$parse({ ...groupViewFixture, count: 1.5 }),
    ).toThrow()
    expect(() =>
      groupView.schema.$parse({ ...groupViewFixture, anchor: 42 }),
    ).toThrow()
    expect(() =>
      groupView.schema.$parse({ ...groupViewFixture, anchor: 'x'.repeat(17) }),
    ).toThrow()
    expect(() =>
      groupView.schema.$parse({ ...groupViewFixture, from: 'not-a-datetime' }),
    ).toThrow()
    expect(() =>
      groupView.schema.$parse({
        ...groupViewFixture,
        sortAt: 'not-a-datetime',
      }),
    ).toThrow()
    expect(() =>
      groupView.schema.$parse({
        ...groupViewFixture,
        actors: [
          { ...accountMember, ref: { $type: accountRefType, did: 'bad' } },
        ],
      }),
    ).toThrow()
    expect(() =>
      groupView.schema.$parse({
        ...groupViewFixture,
        subjects: [{ $type: groupMemberType }],
      }),
    ).toThrow()

    const feedResponse = {
      feed: [itemViewFixture, groupViewFixture],
      actors: [actorViewFixture],
      records: recordViews,
    }
    expect(() => feedOutput.schema.$parse(feedResponse)).not.toThrow()
    expect(() =>
      skeletonOutput.schema.$parse({
        feed: [itemViewFixture, groupViewFixture],
      }),
    ).not.toThrow()

    for (const missingRequired of [
      missingCount,
      missingActors,
      missingSortAt,
    ]) {
      expect(() =>
        feedOutput.schema.$parse({
          feed: [missingRequired],
          actors: [],
          records: [],
        }),
      ).toThrow()
    }
    expect(() =>
      feedOutput.schema.$parse({
        feed: [
          {
            ...groupViewFixture,
            actors: [
              {
                ...accountMember,
                ref: { $type: accountRefType, did: 'not-a-did' },
              },
            ],
          },
        ],
        actors: [],
        records: [],
      }),
    ).toThrow()
    expect(() =>
      skeletonOutput.schema.$parse({
        feed: [{ ...groupViewFixture, anchor: 42 }],
      }),
    ).toThrow()
  })
})
