import type { LexRouter } from '@atproto/lex-server'
import type { Logger } from 'pino'

import type { OptionalServiceAuth } from '../auth/service-auth.js'
import getFeed, { $output } from '../lexicons/org/hypercerts/view/getFeed.js'
import type { ViewFeedRegistry } from '../views/registry.js'
import type { ViewFeedReader } from '../views/service.js'
import type { ViewGetFeedOutput } from '../views/view-types.js'
import { registerViewProcedure } from './view-procedure.js'

/** Registers org.hypercerts.view.getFeed on a LexRouter instance. */
export const registerViewGetFeed = (
  router: LexRouter,
  registry: ViewFeedRegistry,
  feedService: ViewFeedReader,
  logger: Logger,
  auth?: OptionalServiceAuth,
): void => {
  registerViewProcedure({
    router,
    method: getFeed,
    logger,
    auth,
    registry,
    execute: (request) => feedService.getFeed(request),
    parseOutput: (output: ViewGetFeedOutput) => $output.schema.parse(output),
    errorLog: 'hydrated view feed generation failed',
  })
}
