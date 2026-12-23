import { LexServerError, type LexRouter } from '@atproto/lex-server'
import type { Logger } from 'pino'

import { FeedErrorCode } from '../feed/errors.js'
import describeViews, {
  $output,
} from '../lexicons/org/hypercerts/view/describeViews.js'
import type { ViewFeedRegistry } from '../views/registry.js'

/** Registers the public org.hypercerts.view.describeViews query. */
export const registerViewDescribeViews = (
  router: LexRouter,
  registry: ViewFeedRegistry,
  logger: Logger,
): void => {
  router.add(describeViews, () => {
    try {
      return { body: $output.schema.parse(registry.describeViews()) }
    } catch (cause) {
      if (cause instanceof LexServerError) throw cause
      logger.error({ err: cause }, 'view description generation failed')
      throw new LexServerError(
        500,
        {
          error: FeedErrorCode.InternalError,
          message:
            'View discovery failed because of an internal service error; retry the request, then contact the operator if it continues.',
        },
        undefined,
        { cause },
      )
    }
  })
}
