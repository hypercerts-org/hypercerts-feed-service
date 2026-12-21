import type { LexRouter } from '@atproto/lex-server'
import type { Logger } from 'pino'

import type { OptionalServiceAuth } from '../auth/service-auth.js'
import getFeedSkeleton, {
  $output,
} from '../lexicons/org/hypercerts/view/getFeedSkeleton.js'
import type { ViewFeedRegistry } from '../views/registry.js'
import type { ViewFeedSkeletonReader } from '../views/service.js'
import type { ViewSkeletonOutput } from '../views/view-types.js'
import { registerViewProcedure } from './view-procedure.js'

/** Registers org.hypercerts.view.getFeedSkeleton on a LexRouter instance. */
export const registerViewGetFeedSkeleton = (
  router: LexRouter,
  registry: ViewFeedRegistry,
  feedService: ViewFeedSkeletonReader,
  logger: Logger,
  auth?: OptionalServiceAuth,
): void => {
  registerViewProcedure({
    router,
    method: getFeedSkeleton,
    logger,
    auth,
    registry,
    execute: (request) => feedService.getFeedSkeleton(request),
    parseOutput: (output: ViewSkeletonOutput) => $output.schema.parse(output),
    errorLog: 'view feed skeleton generation failed',
  })
}
