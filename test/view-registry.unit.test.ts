import { describe, expect, it } from 'vitest'

import { FeedError, FeedErrorCode } from '../src/feed/errors.js'
import { $output as describeOutput } from '../src/lexicons/org/hypercerts/view/describeViews.js'
import { ViewFeedRegistry } from '../src/views/registry.js'
import {
  createRegisteredViewRegistry,
  type ViewFeedDatabase,
} from '../src/views/registered.js'
import type { ViewFeedConfig } from '../src/views/types.js'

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
  parseParams: () => ({ kinds: [], trustedEvaluators: [] }),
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
      'certified.network',
      'maearth.following',
    ])
    expect(registry.has('certified.network')).toBe(true)
    expect(registry.has('hypercerts')).toBe(false)

    const output = registry.describeViews()
    expect(output).toEqual({
      views: [
        {
          id: 'certified.network',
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
          paramsType: 'org.hypercerts.view.certified#networkParams',
        },
        {
          id: 'maearth.following',
          description:
            'Viewer-scoped MaEarth Following feed over current Certified follows, project follows, and reposts.',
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
          paramsType: 'org.hypercerts.view.maearth#followingParams',
        },
      ],
    })
    expect(() => describeOutput.schema.$parse(output)).not.toThrow()
    expect(queryCalls).toBe(0)
  })

  it.each(['hypercerts', 'maearth', 'future.unknown'])(
    'throws UnsupportedFeed for retired or unknown id %s',
    (feedId) => {
      const registry = new ViewFeedRegistry([
        expectationFeed('certified.network'),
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
      expect(error.message).toContain('certified.network')
      expect(error.message).toContain('and retry')
    },
  )

  it('rejects duplicate feed identifiers at construction', () => {
    expect(
      () =>
        new ViewFeedRegistry([
          expectationFeed('certified.network'),
          expectationFeed('certified.network'),
        ]),
    ).toThrow(
      'View feed registry contains duplicate feedId "certified.network"; register each view feed identifier exactly once.',
    )
  })

  it('rejects a feed declaring paramsType without a parseParams parser', () => {
    const { parseParams: _parseParams, ...feedWithoutParser } =
      expectationFeed('certified.network')

    expect(() => new ViewFeedRegistry([feedWithoutParser])).toThrow(
      'View feed registry entry "certified.network" declares paramsType "org.hypercerts.view.certified.network#params" without parseParams; configure that feed\'s params parser and normalizer before registering it.',
    )
  })

  it('preserves caller registration order in describeViews', () => {
    const registry = new ViewFeedRegistry([
      expectationFeed('maearth.following'),
      expectationFeed('certified.network'),
    ])

    expect(registry.describeViews().views.map((view) => view.id)).toEqual([
      'maearth.following',
      'certified.network',
    ])
  })
})
