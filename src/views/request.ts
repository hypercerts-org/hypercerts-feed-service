import { isPlainObject } from '@atproto/lex'

import type { ServiceAuthCredentials } from '../auth/service-auth.js'
import {
  acceptedViewParamFields,
  invalidViewParamValue,
  invalidViewRequest,
  isValidViewDid,
  viewFeedLabel,
} from './params.js'
import type { ViewFeedRegistry } from './registry.js'
import type {
  NormalizedViewParams,
  ResolvedViewFeedRequest,
  ViewFeedConfig,
  ViewFeedPageRequest,
} from './types.js'

const REQUEST_FIELDS = [
  'feedId',
  'viewerDid',
  'params',
  'limit',
  'cursor',
] as const

const normalizeParams = <Params extends NormalizedViewParams>(
  config: ViewFeedConfig<Params>,
  rawParams: unknown,
): Params => {
  const expectedType = config.paramsType
  if (rawParams === undefined) {
    throw invalidViewRequest(
      `${viewFeedLabel(config)} requires params with $type ${JSON.stringify(expectedType)}; provide params with that $type and accepted fields (${acceptedViewParamFields(config)}) and retry.`,
    )
  }
  if (!isPlainObject(rawParams)) {
    throw invalidViewRequest(
      `params for ${viewFeedLabel(config)} must be a JSON object with $type ${JSON.stringify(expectedType)}; provide that object with the accepted fields (${acceptedViewParamFields(config)}) and retry.`,
    )
  }
  const rawType = rawParams.$type
  if (typeof rawType !== 'string') {
    throw invalidViewRequest(
      `params.$type for ${viewFeedLabel(config)} must be ${JSON.stringify(expectedType)}; include that $type and accepted fields (${acceptedViewParamFields(config)}) and retry.`,
    )
  }
  if (rawType !== expectedType) {
    throw invalidViewRequest(
      `params.$type ${JSON.stringify(rawType)} does not match ${viewFeedLabel(config)}; use ${JSON.stringify(expectedType)} with accepted fields (${acceptedViewParamFields(config)}) and retry.`,
    )
  }
  const acceptedKeys = new Set<string>([
    '$type',
    ...config.acceptedParams.map((param) => param.name),
  ])
  const unsupportedKeys = Object.keys(rawParams).filter(
    (key) => !acceptedKeys.has(key),
  )
  if (unsupportedKeys.length > 0) {
    throw invalidViewRequest(
      `params for ${viewFeedLabel(config)} contains unsupported fields ${unsupportedKeys.map((key) => JSON.stringify(key)).join(', ')}; accepted params fields are ${acceptedViewParamFields(config)} (with required $type ${JSON.stringify(expectedType)}).`,
    )
  }
  return config.parseParams(rawParams)
}

const resolveViewerDid = (
  config: ViewFeedConfig,
  rawViewerDid: unknown,
  credentials: ServiceAuthCredentials | undefined,
): string | undefined => {
  let suppliedViewerDid: string | undefined
  if (rawViewerDid !== undefined) {
    if (!isValidViewDid(rawViewerDid)) {
      throw invalidViewRequest(
        `viewerDid for ${viewFeedLabel(config)} is not a valid DID; provide a syntactically valid DID or a valid service-auth bearer token and retry.`,
      )
    }
    suppliedViewerDid = rawViewerDid
  }

  if (credentials !== undefined) {
    if (
      suppliedViewerDid !== undefined &&
      suppliedViewerDid !== credentials.did
    ) {
      throw invalidViewRequest(
        `viewerDid does not match the verified service-auth issuer for ${viewFeedLabel(config)}; omit viewerDid or use the authenticated viewer DID and retry.`,
      )
    }
    return credentials.did
  }

  if (suppliedViewerDid !== undefined) return suppliedViewerDid
  if (config.requiresViewer) {
    throw invalidViewRequest(
      `viewerDid is required for anonymous requests to ${viewFeedLabel(config)}; provide viewerDid or send a valid service-auth bearer token and retry.`,
    )
  }
  return undefined
}

const resolveLimit = (config: ViewFeedConfig, rawLimit: unknown): number => {
  if (rawLimit === undefined) return config.defaultLimit
  if (
    typeof rawLimit !== 'number' ||
    !Number.isSafeInteger(rawLimit) ||
    rawLimit < 1 ||
    rawLimit > config.maxLimit
  ) {
    throw invalidViewParamValue(
      `limit for ${viewFeedLabel(config)} must be an integer from 1 through ${String(config.maxLimit)}; change limit to a value in that range and retry.`,
    )
  }
  return rawLimit
}

const resolveCursor = (
  config: ViewFeedConfig,
  rawCursor: unknown,
): string | undefined => {
  if (rawCursor === undefined) return undefined
  if (typeof rawCursor !== 'string') {
    throw invalidViewRequest(
      `cursor for ${viewFeedLabel(config)} must be a string returned by a previous page; pass the opaque cursor unchanged or omit it.`,
    )
  }
  return rawCursor
}

/** Validated resolver dependencies shared by view procedure registrations and tests. */
export interface ResolveViewFeedRequestOptions {
  readonly registry: ViewFeedRegistry
  readonly credentials?: ServiceAuthCredentials
}

/**
 * Resolves the raw view request wrapper into a selected feed and normalized
 * page request. Unknown and retired feeds fail before viewer or params checks.
 */
export const resolveViewFeedRequest = (
  input: unknown,
  options: ResolveViewFeedRequestOptions,
): ResolvedViewFeedRequest => {
  if (!isPlainObject(input)) {
    throw invalidViewRequest(
      'View request body must be a JSON object with feedId; provide a JSON object and retry.',
    )
  }
  const feedId = input.feedId
  if (typeof feedId !== 'string') {
    throw invalidViewRequest(
      'View request field feedId must be a string; provide a registered feed identifier and retry.',
    )
  }
  const feed = options.registry.get(feedId)
  const acceptedRequestFields = new Set<string>(REQUEST_FIELDS)
  const unsupportedRequestFields = Object.keys(input).filter(
    (key) => !acceptedRequestFields.has(key),
  )
  if (unsupportedRequestFields.length > 0) {
    throw invalidViewRequest(
      `View request for ${viewFeedLabel(feed)} contains unsupported fields ${unsupportedRequestFields.map((key) => JSON.stringify(key)).join(', ')}; accepted request fields are ${REQUEST_FIELDS.join(', ')}.`,
    )
  }

  const viewerDid = resolveViewerDid(feed, input.viewerDid, options.credentials)
  const params = normalizeParams(feed, input.params)
  const limit = resolveLimit(feed, input.limit)
  const cursor = resolveCursor(feed, input.cursor)
  const request: ViewFeedPageRequest = {
    ...(viewerDid === undefined ? {} : { viewerDid }),
    params,
    limit,
    ...(cursor === undefined ? {} : { cursor }),
  }
  return { feed, request }
}
