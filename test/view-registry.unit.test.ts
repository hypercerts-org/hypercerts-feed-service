import { readFileSync } from 'node:fs'

import { l } from '@atproto/lex'

import { describe, expect, it, vi } from 'vitest'

import { FeedError, FeedErrorCode } from '../src/feed/errors.js'
import { $output as describeOutput } from '../src/lexicons/org/hypercerts/view/describeViews.js'
import { ViewFeedRegistry } from '../src/views/registry.js'
import {
  createRegisteredViewRegistry,
  type ViewFeedDatabase,
} from '../src/views/registered.js'
import type {
  ViewCustomRecordViewDefinition,
  ViewFeedConfig,
} from '../src/views/types.js'

type JsonObject = Record<string, unknown>

const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const readLexicon = (relativePath: string): JsonObject => {
  const source = readFileSync(
    new URL(`../${relativePath}`, import.meta.url),
    'utf8',
  )
  const value: unknown = JSON.parse(source)
  if (!isJsonObject(value)) throw new Error('Expected a Lexicon document')
  return value
}

const expectationFeed = (id: string): ViewFeedConfig => ({
  id,
  description: `${id} description`,
  requiresViewer: true,
  paramsType: `org.hypercerts.view.${id}#params`,
  acceptedParams: [],
  supportedKinds: [],
  defaultLimit: 20,
  maxLimit: 50,
  recordViews: { shared: [], custom: [] },
  parseParams: () => ({ kinds: [] }),
  loadPage: () => Promise.resolve({ rows: [] }),
})

const caughtError = (action: () => void): unknown => {
  try {
    action()
  } catch (error) {
    return error
  }
  return undefined
}

describe('ViewFeedRegistry', () => {
  it('registers exact ids in order and projects describeViews from the same configs', () => {
    let queryCalls = 0
    const database: ViewFeedDatabase = {
      query: () => {
        queryCalls += 1
        return Promise.reject(new Error('describeViews must not query'))
      },
    }
    const registry = createRegisteredViewRegistry(database, {
      trustedQualityLabelerDids: [],
    })

    expect(registry.feeds.map((feed) => feed.id)).toEqual([
      'certified-network',
      'following-activity',
    ])
    expect(registry.has('certified-network')).toBe(true)
    expect(registry.has('following-activity')).toBe(true)
    expect(registry.has('hypercerts')).toBe(false)

    const output = registry.describeViews()
    expect(output).toEqual({
      views: [
        {
          id: 'certified-network',
          description:
            'Viewer-scoped Hypercerts network activity feed built from current Certified follows, selected projects, and trusted evaluation scope.',
          requiresViewer: true,
          kinds: [
            'cert',
            'collection',
            'project-with-cert',
            'evaluation',
            'measurement',
            'endorsement',
            'update',
          ],
          params: [
            {
              name: 'kinds',
              description:
                'Item kinds to include. Omitted or empty means every kind the feed supports; values are deduplicated before the maximum of 16 kinds.',
            },
            {
              name: 'trustedEvaluators',
              description:
                'Evaluator DIDs whose active endorsement subjects extend the author scope. DIDs are deduplicated before the maximum of 64 evaluators.',
            },
            {
              name: 'organizationQuality',
              description:
                'Organization quality policy with allowed labels and includeUnrated applied before pagination. Applies only to known organizations.',
            },
          ],
          paramsType: 'org.hypercerts.view.certifiedNetwork#networkParams',
          recordTypes: [
            'org.hypercerts.view.defs#recordViewBasic',
            'org.hypercerts.view.defs#activityRecordView',
            'org.hypercerts.view.defs#collectionRecordView',
            'org.hypercerts.view.defs#updateRecordView',
          ],
        },
        {
          id: 'following-activity',
          description:
            'Viewer-scoped Following activity feed over current Certified follows, project follows, and reposts.',
          requiresViewer: true,
          kinds: ['update', 'repost', 'project-follow', 'account-follow'],
          params: [
            {
              name: 'kinds',
              description:
                'Item kinds to include. Omitted or empty means every kind the feed supports; values are deduplicated before the maximum of 16 kinds.',
            },
            {
              name: 'actorDid',
              description:
                'Narrow to activity by one account DID within the viewer Following scope. Must be a syntactically valid DID.',
            },
          ],
          paramsType: 'org.hypercerts.view.followingActivity#followingParams',
          recordTypes: [
            'org.hypercerts.view.defs#recordViewBasic',
            'org.hypercerts.view.defs#updateRecordView',
            'org.hypercerts.view.defs#engagementView',
          ],
        },
      ],
    })
    expect(() => describeOutput.schema.$parse(output)).not.toThrow()
    expect(queryCalls).toBe(0)
  })

  it('emits recordTypes that resolve to defs in shared or feed lexicons', () => {
    const registry = createRegisteredViewRegistry(
      {
        query: () => Promise.reject(new Error('describeViews must not query')),
      },
      { trustedQualityLabelerDids: [] },
    )
    const lexicons = new Map<string, JsonObject>([
      [
        'org.hypercerts.view.defs',
        readLexicon('lexicons/org/hypercerts/view/defs.json'),
      ],
      [
        'org.hypercerts.view.certifiedNetwork',
        readLexicon('views/certified-network/lexicon.json'),
      ],
      [
        'org.hypercerts.view.followingActivity',
        readLexicon('views/following-activity/lexicon.json'),
      ],
    ])

    for (const view of registry.describeViews().views) {
      expect(view.recordTypes).toContain(
        'org.hypercerts.view.defs#recordViewBasic',
      )
      expect(view.recordTypes.length).toBeGreaterThan(1)
      for (const recordType of view.recordTypes) {
        const separatorIndex = recordType.indexOf('#')
        if (separatorIndex <= 0 || separatorIndex === recordType.length - 1) {
          throw new Error(
            `Expected recordType ${JSON.stringify(recordType)} to use <nsid>#<def>`,
          )
        }
        const nsid = recordType.slice(0, separatorIndex)
        const def = recordType.slice(separatorIndex + 1)
        const document = lexicons.get(nsid)
        if (document === undefined) {
          throw new Error(
            `recordType ${JSON.stringify(recordType)} references unknown lexicon ${JSON.stringify(nsid)}`,
          )
        }
        const defs = document.defs
        if (!isJsonObject(defs)) {
          throw new Error(
            `Lexicon ${JSON.stringify(nsid)} must declare a defs object`,
          )
        }
        expect(defs).toHaveProperty(def)
      }
    }
  })

  it.each([
    'hypercerts',
    'maearth',
    'certified.network',
    'maearth.following',
    'future.unknown',
  ])(
    'throws UnsupportedFeed for retired, interim, or unknown id %s',
    (feedId) => {
      const registry = new ViewFeedRegistry([
        expectationFeed('certified-network'),
      ])
      const error = caughtError(() => {
        registry.get(feedId)
      })

      expect(error).toBeInstanceOf(FeedError)
      expect(error).toMatchObject({
        code: FeedErrorCode.UnsupportedFeed,
        status: 400,
      })
      if (!(error instanceof FeedError)) throw new Error('Expected FeedError')
      expect(error.message).toContain(JSON.stringify(feedId))
      expect(error.message).toContain('certified-network')
      expect(error.message).toContain('and retry')
    },
  )

  it('rejects duplicate feed identifiers at construction', () => {
    expect(
      () =>
        new ViewFeedRegistry([
          expectationFeed('certified-network'),
          expectationFeed('certified-network'),
        ]),
    ).toThrow(
      'View feed registry contains duplicate feedId "certified-network"; register each view feed identifier exactly once.',
    )
  })

  it('rejects a feed declaring paramsType without a parseParams parser', () => {
    const { parseParams: _parseParams, ...feedWithoutParser } =
      expectationFeed('certified-network')

    expect(() => new ViewFeedRegistry([feedWithoutParser])).toThrow(
      'View feed registry entry "certified-network" declares paramsType "org.hypercerts.view.certified-network#params" without parseParams; configure that feed\'s params parser and normalizer before registering it.',
    )
  })

  it('requires configured custom record view builders to match recordViews.custom', () => {
    const customRecordView: ViewCustomRecordViewDefinition = {
      $type: 'org.hypercerts.view.test#customRecordView',
      build: () => undefined,
      validate: l.typedObject(
        'org.hypercerts.view.test',
        'customRecordView',
        l.object({ uri: l.string() }),
      ),
    }
    const mismatched = {
      ...expectationFeed('custom-feed'),
      customRecordViews: [customRecordView],
    }

    expect(() => new ViewFeedRegistry([mismatched])).toThrow(
      'View feed registry entry "custom-feed" configures customRecordViews for "org.hypercerts.view.test#customRecordView" without listing it in recordViews.custom; add that $type to recordViews.custom so describeViews advertises it, or remove the builder.',
    )

    const duplicate = {
      ...expectationFeed('custom-feed'),
      recordViews: {
        shared: [],
        custom: ['org.hypercerts.view.test#customRecordView'],
      },
      customRecordViews: [customRecordView, customRecordView],
    }
    expect(() => new ViewFeedRegistry([duplicate])).toThrow(
      'configures duplicate customRecordViews for "org.hypercerts.view.test#customRecordView"',
    )
  })

  it('forwards optional view metrics to registered feed loaders', async () => {
    const observeDatabase = vi.fn()
    const observeResult = vi.fn()
    const registry = createRegisteredViewRegistry(
      {
        query: () =>
          Promise.resolve({
            rows: [],
            command: 'SELECT',
            rowCount: 0,
            oid: 0,
            fields: [],
          }),
      },
      {
        trustedQualityLabelerDids: [],
        metrics: { observeDatabase, observeResult },
      },
    )
    const feed = registry.get('certified-network')

    await feed.loadPage({
      viewerDid: 'did:plc:viewer',
      params: { kinds: [] },
      limit: 20,
    })

    expect(observeDatabase).toHaveBeenCalledWith('view', expect.any(Number))
    expect(observeResult).toHaveBeenCalledWith([])
  })

  it('preserves caller registration order in describeViews', () => {
    const registry = new ViewFeedRegistry([
      expectationFeed('following-activity'),
      expectationFeed('certified-network'),
    ])

    expect(registry.describeViews().views.map((view) => view.id)).toEqual([
      'following-activity',
      'certified-network',
    ])
  })
})
