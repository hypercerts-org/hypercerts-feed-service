import { getMain } from '@atproto/lex-schema'
import type {
  InferMethodOutputBody,
  LexValue,
  Main,
  NsidString,
  ParamsSchema,
  Payload,
  Procedure,
  Schema,
} from '@atproto/lex-schema'
import {
  LexServerAuthError,
  LexServerError,
  type LexRouter,
  type LexRouterMethodHandler,
} from '@atproto/lex-server'
import type { Logger } from 'pino'

import type { $input as viewFeedInput } from '../lexicons/org/hypercerts/view/getFeed.defs.js'
import type {
  OptionalServiceAuth,
  ServiceAuthCredentials,
} from '../auth/service-auth.js'
import { FeedError, FeedErrorCode } from '../feed/errors.js'
import { resolveViewFeedRequest } from '../views/request.js'
import type { ViewFeedRegistry } from '../views/registry.js'
import type { ResolvedViewFeedRequest } from '../views/types.js'

type ViewProcedure = Procedure<
  NsidString,
  ParamsSchema,
  typeof viewFeedInput,
  Payload<'application/json', Schema<LexValue>>
>

type ViewProcedureOutputParser<Output> = (
  output: Output,
) => InferMethodOutputBody<ViewProcedure>

const rejectUnverifiedAuthorization: OptionalServiceAuth = ({ request }) => {
  if (request.headers.get('authorization') === null) {
    return Promise.resolve(undefined)
  }
  return Promise.reject(
    new LexServerAuthError(
      'AuthenticationRequired',
      'Service authentication is not configured on this service; remove the Authorization header or configure service auth before retrying.',
      { Bearer: { error: 'InvalidToken' } },
    ),
  )
}

interface RegisterViewProcedureOptions<Output> {
  readonly router: LexRouter
  readonly method: Main<ViewProcedure>
  readonly logger: Logger
  readonly auth: OptionalServiceAuth | undefined
  readonly registry: ViewFeedRegistry
  readonly execute: (request: ResolvedViewFeedRequest) => Promise<Output>
  readonly parseOutput?: ViewProcedureOutputParser<Output>
  readonly errorLog: string
}

/**
 * Registers a view procedure with shared optional service auth, request
 * resolution, optional output validation, and stable error translation.
 */
export const registerViewProcedure = <Output>({
  router,
  method,
  logger,
  auth,
  registry,
  execute,
  parseOutput,
  errorLog,
}: RegisterViewProcedureOptions<Output>): void => {
  const outputSchema = getMain(method).output.schema
  const handler: LexRouterMethodHandler<
    ViewProcedure,
    ServiceAuthCredentials | undefined
  > = async ({ input, credentials }) => {
    try {
      const resolved = resolveViewFeedRequest(input.body, {
        registry,
        ...(credentials === undefined ? {} : { credentials }),
      })
      const output = await execute(resolved)
      const body =
        parseOutput === undefined
          ? outputSchema.parse(output)
          : parseOutput(output)
      return { body }
    } catch (cause) {
      if (cause instanceof FeedError) {
        throw new LexServerError(
          cause.status,
          { error: cause.code, message: cause.message },
          undefined,
          { cause },
        )
      }

      logger.error({ err: cause }, errorLog)
      throw new LexServerError(
        500,
        {
          error: FeedErrorCode.InternalError,
          message:
            'Feed generation failed because of an internal service error; retry the request, then contact the operator if it continues.',
        },
        undefined,
        { cause },
      )
    }
  }

  router.add(method, {
    auth: auth ?? rejectUnverifiedAuthorization,
    handler,
  })
}
