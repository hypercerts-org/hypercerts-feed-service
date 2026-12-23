import { FeedError, FeedErrorCode } from '../feed/errors.js'
import type {
  ViewDescribeOutput,
  ViewFeedConfig,
  ViewFeedRegistration,
  ViewInfo,
  ViewParamInfo,
  ViewRecordViewsConfig,
} from './types.js'

const SHARED_RECORD_VIEW_NSID = 'org.hypercerts.view.defs'

const recordTypesFor = (
  recordViews: ViewRecordViewsConfig,
): readonly string[] => [
  ...recordViews.shared.map((name) => `${SHARED_RECORD_VIEW_NSID}#${name}`),
  ...recordViews.custom,
]

const assertCustomRecordViews = (feed: ViewFeedRegistration): void => {
  const seen = new Set<string>()
  for (const definition of feed.customRecordViews ?? []) {
    if (seen.has(definition.$type)) {
      throw new Error(
        `View feed registry entry ${JSON.stringify(feed.id)} configures duplicate customRecordViews for ${JSON.stringify(definition.$type)}; configure each custom record view once.`,
      )
    }
    seen.add(definition.$type)
    if (!feed.recordViews.custom.includes(definition.$type)) {
      throw new Error(
        `View feed registry entry ${JSON.stringify(feed.id)} configures customRecordViews for ${JSON.stringify(definition.$type)} without listing it in recordViews.custom; add that $type to recordViews.custom so describeViews advertises it, or remove the builder.`,
      )
    }
  }
}

/** Dispatches exact view feed ids and projects describeViews from the same registrations. */
export class ViewFeedRegistry {
  readonly #feeds = new Map<string, ViewFeedConfig>()

  constructor(feeds: readonly ViewFeedRegistration[]) {
    for (const feed of feeds) {
      if (this.#feeds.has(feed.id)) {
        throw new Error(
          `View feed registry contains duplicate feedId ${JSON.stringify(feed.id)}; register each view feed identifier exactly once.`,
        )
      }
      assertCustomRecordViews(feed)
      const parseParams = feed.parseParams
      if (typeof parseParams !== 'function') {
        throw new TypeError(
          `View feed registry entry ${JSON.stringify(feed.id)} declares paramsType ${JSON.stringify(feed.paramsType)} without parseParams; configure that feed's params parser and normalizer before registering it.`,
        )
      }
      this.#feeds.set(feed.id, { ...feed, parseParams })
    }
  }

  /** Registered feeds in registration order. */
  get feeds(): readonly ViewFeedConfig[] {
    return [...this.#feeds.values()]
  }

  /** Whether an exact feed id is registered. */
  has(feedId: string): boolean {
    return this.#feeds.has(feedId)
  }

  /** Returns the exact registered feed or throws UnsupportedFeed for unknown and retired ids. */
  get(feedId: string): ViewFeedConfig {
    const feed = this.#feeds.get(feedId)
    if (feed === undefined) {
      const supported = [...this.#feeds.keys()].join(', ')
      throw new FeedError(
        FeedErrorCode.UnsupportedFeed,
        `feedId ${JSON.stringify(feedId)} is not registered by this service; use a supported view feed identifier (${supported}) and retry.`,
      )
    }
    return feed
  }

  /** Public metadata for every registered feed in registration order. */
  describeViews(): ViewDescribeOutput {
    const views: ViewInfo[] = [...this.#feeds.values()].map((feed) => ({
      id: feed.id,
      description: feed.description,
      requiresViewer: feed.requiresViewer,
      kinds: [...feed.supportedKinds],
      params: feed.acceptedParams.map((param): ViewParamInfo => ({
        name: param.name,
        description: param.description,
      })),
      paramsType: feed.paramsType,
      recordTypes: recordTypesFor(feed.recordViews),
    }))
    return { views }
  }
}
