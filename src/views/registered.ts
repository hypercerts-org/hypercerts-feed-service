import type { Database } from '../database.js'
import { createCertifiedNetworkFeed } from '../../views/certified-network/config.js'
import { createMaearthFollowingFeed } from '../../views/maearth-following/config.js'
import { ViewFeedRegistry } from './registry.js'

/** Generic database boundary used to compose registered feeds with distinct row types. */
export type ViewFeedDatabase = Pick<Database, 'query'>

export interface RegisteredViewFeedsOptions {
  readonly trustedQualityLabelerDids: readonly string[]
}

/** Builds the production registry with certified.network then maearth.following in registration order. */
export const createRegisteredViewRegistry = (
  database: ViewFeedDatabase,
  options: RegisteredViewFeedsOptions,
): ViewFeedRegistry =>
  new ViewFeedRegistry([
    createCertifiedNetworkFeed({ database }, options.trustedQualityLabelerDids),
    createMaearthFollowingFeed({ database }),
  ])
