import { isPlainObject, type Schema } from '@atproto/lex'
import { isValidDid } from '@atproto/syntax'

import { FeedError, FeedErrorCode } from '../feed/errors.js'
import {
  ORGANIZATION_QUALITIES,
  type OrganizationQuality,
  type OrganizationQualityPolicy,
} from '../feed/types.js'
import type { ViewKind, ViewParamInfo } from './types.js'

const MAX_KINDS = 16
const MAX_EVALUATORS = 64
const MAX_DID_LENGTH = 256
const QUALITY_SET = new Set<string>(ORGANIZATION_QUALITIES)

/** Feed metadata needed to validate and normalize that feed's accepted params. */
export interface ViewParamsContext {
  readonly id: string
  readonly paramsType: string
  readonly acceptedParams: readonly ViewParamInfo[]
  readonly supportedKinds: readonly ViewKind[]
}

export const invalidViewRequest = (message: string): FeedError =>
  new FeedError(FeedErrorCode.InvalidRequest, message, 400)

export const invalidViewParamValue = (message: string): FeedError =>
  new FeedError(FeedErrorCode.InvalidRequest, message, 422)

export const acceptedViewParamFields = (
  context: Pick<ViewParamsContext, 'acceptedParams'>,
): string =>
  context.acceptedParams.length === 0
    ? 'no feed-specific fields'
    : context.acceptedParams.map((param) => param.name).join(', ')

export const viewFeedLabel = (context: Pick<ViewParamsContext, 'id'>): string =>
  `feedId ${JSON.stringify(context.id)}`

export const isValidViewDid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= MAX_DID_LENGTH &&
  isValidDid(value)

const isOrganizationQuality = (value: string): value is OrganizationQuality =>
  QUALITY_SET.has(value)

const requireStringArray = (
  context: ViewParamsContext,
  field: string,
  raw: unknown,
  guidance: string,
): readonly string[] => {
  if (!Array.isArray(raw)) {
    throw invalidViewParamValue(
      `params.${field} for ${viewFeedLabel(context)} must be an array of strings; ${guidance}.`,
    )
  }
  const values: string[] = []
  for (const [index, value] of raw.entries()) {
    if (typeof value !== 'string') {
      throw invalidViewParamValue(
        `params.${field}[${String(index)}] for ${viewFeedLabel(context)} must be a string; ${guidance}.`,
      )
    }
    values.push(value)
  }
  return values
}

/** Validates and normalizes a feed's public `kinds` array with dedupe before the 16-kind cap. */
export const parseViewKinds = (
  context: ViewParamsContext,
  raw: unknown,
): ViewKind[] => {
  if (raw === undefined) return []
  const supported = context.supportedKinds
  const values = requireStringArray(
    context,
    'kinds',
    raw,
    `use one of the supported kinds (${supported.join(', ')})`,
  )
  const deduped = [...new Set(values)]
  if (deduped.length > MAX_KINDS) {
    throw invalidViewParamValue(
      `params.kinds for ${viewFeedLabel(context)} contains ${String(deduped.length)} unique values after deduplication, exceeding the maximum of ${String(MAX_KINDS)}; request at most ${String(MAX_KINDS)} supported kinds.`,
    )
  }
  const supportedSet = new Set<string>(supported)
  const unsupportedKind = deduped.find((kind) => !supportedSet.has(kind))
  if (unsupportedKind !== undefined) {
    throw invalidViewParamValue(
      `params.kinds for ${viewFeedLabel(context)} contains unsupported value ${JSON.stringify(unsupportedKind)}; use one of: ${supported.join(', ')}.`,
    )
  }
  const kinds: ViewKind[] = []
  for (const kind of deduped) {
    const knownKind = supported.find((item) => item === kind)
    if (knownKind !== undefined) kinds.push(knownKind)
  }
  return kinds
}

/** Validates and normalizes trusted evaluator DIDs with dedupe before the 64-DID cap. */
export const parseViewTrustedEvaluators = (
  context: ViewParamsContext,
  raw: unknown,
): string[] => {
  if (raw === undefined) return []
  const values = requireStringArray(
    context,
    'trustedEvaluators',
    raw,
    'provide valid DIDs and retry',
  )
  const deduped = [...new Set(values)]
  if (deduped.length > MAX_EVALUATORS) {
    throw invalidViewParamValue(
      `params.trustedEvaluators for ${viewFeedLabel(context)} contains ${String(deduped.length)} unique DIDs after deduplication, exceeding the maximum of ${String(MAX_EVALUATORS)}; remove evaluators before retrying.`,
    )
  }
  const invalidIndex = deduped.findIndex((did) => !isValidDid(did))
  if (invalidIndex !== -1) {
    throw invalidViewParamValue(
      `params.trustedEvaluators[${String(invalidIndex)}] for ${viewFeedLabel(context)} is not a valid DID; replace it with a syntactically valid DID and retry.`,
    )
  }
  return deduped
}

/** Validates and normalizes the organization quality policy with known-value checks. */
export const parseViewOrganizationQuality = (
  context: ViewParamsContext,
  raw: unknown,
): OrganizationQualityPolicy | undefined => {
  if (raw === undefined) return undefined
  if (!isPlainObject(raw)) {
    throw invalidViewRequest(
      `params.organizationQuality for ${viewFeedLabel(context)} must be a JSON object with allowed and includeUnrated fields; provide both fields and retry.`,
    )
  }
  const record = raw
  const allowedKeys = new Set(['allowed', 'includeUnrated'])
  const unsupportedKeys = Object.keys(record).filter(
    (key) => !allowedKeys.has(key),
  )
  if (unsupportedKeys.length > 0) {
    throw invalidViewRequest(
      `params.organizationQuality for ${viewFeedLabel(context)} contains unsupported fields ${unsupportedKeys.map((key) => JSON.stringify(key)).join(', ')}; accepted fields are allowed and includeUnrated.`,
    )
  }
  if (!Object.hasOwn(record, 'allowed') || record.allowed === undefined) {
    throw invalidViewRequest(
      `params.organizationQuality for ${viewFeedLabel(context)} is missing required allowed; provide an array of quality labels (${ORGANIZATION_QUALITIES.join(', ')}) and an includeUnrated boolean.`,
    )
  }
  if (
    !Object.hasOwn(record, 'includeUnrated') ||
    record.includeUnrated === undefined
  ) {
    throw invalidViewRequest(
      `params.organizationQuality for ${viewFeedLabel(context)} is missing required includeUnrated; set includeUnrated to true or false and retry.`,
    )
  }
  const rawAllowed = requireStringArray(
    context,
    'organizationQuality.allowed',
    record.allowed,
    `use one of: ${ORGANIZATION_QUALITIES.join(', ')}`,
  )
  const includeUnrated = record.includeUnrated
  if (typeof includeUnrated !== 'boolean') {
    throw invalidViewParamValue(
      `params.organizationQuality.includeUnrated for ${viewFeedLabel(context)} must be a boolean; set it to true or false and retry.`,
    )
  }
  const deduped = [...new Set(rawAllowed)]
  const invalidQuality = deduped.find((quality) => !QUALITY_SET.has(quality))
  if (invalidQuality !== undefined) {
    throw invalidViewParamValue(
      `params.organizationQuality.allowed for ${viewFeedLabel(context)} contains unsupported quality ${JSON.stringify(invalidQuality)}; use one of: ${ORGANIZATION_QUALITIES.join(', ')}.`,
    )
  }
  return {
    allowed: deduped.filter(isOrganizationQuality),
    includeUnrated,
  }
}

/** Validates an optional actor DID filter. */
export const parseViewActorDid = (
  context: ViewParamsContext,
  raw: unknown,
): string => {
  if (!isValidViewDid(raw)) {
    throw invalidViewParamValue(
      `params.actorDid for ${viewFeedLabel(context)} is not a valid DID; provide a syntactically valid DID and retry.`,
    )
  }
  return raw
}

/** Runs the feed-owned generated Lexicon parser and converts failures to actionable errors. */
export const assertViewParamsMatchLexicon = (
  context: ViewParamsContext,
  schema: Schema,
  params: Readonly<Record<string, unknown>>,
): void => {
  try {
    schema.parse(params)
  } catch (cause) {
    const detail =
      cause instanceof Error && cause.message !== '' ? `: ${cause.message}` : ''
    throw new FeedError(
      FeedErrorCode.InvalidRequest,
      `params for ${viewFeedLabel(context)} does not match ${JSON.stringify(context.paramsType)}${detail}; correct the accepted fields (${acceptedViewParamFields(context)}) and retry.`,
      422,
      { cause },
    )
  }
}
