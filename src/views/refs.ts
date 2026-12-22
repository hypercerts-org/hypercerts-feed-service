import {
  isAtUriString,
  isCidString,
  isDatetimeString,
  isDidString,
  isUriString,
  type AtUriString,
  type CidString,
  type DatetimeString,
  type DidString,
  type UriString,
} from '@atproto/lex'

import {
  accountRef as accountRefSchema,
  recordRef as recordRefSchema,
} from '../lexicons/org/hypercerts/view/defs.js'
import type { ViewAccountRef, ViewRecordRef } from './types.js'

const MAX_DID_LENGTH = 256
const MAX_URI_LENGTH = 8192

/** Returns a syntactically valid CID string, or undefined for malformed values. */
export const validCid = (value: unknown): CidString | undefined =>
  typeof value === 'string' && isCidString(value) ? value : undefined

/** Returns a bounded AT-URI string, or undefined for malformed values. */
export const validAtUri = (value: unknown): AtUriString | undefined =>
  typeof value === 'string' &&
  value.length <= MAX_URI_LENGTH &&
  isAtUriString(value)
    ? value
    : undefined

/** Returns a valid atproto datetime string, or undefined for malformed values. */
export const validDatetime = (value: unknown): DatetimeString | undefined =>
  typeof value === 'string' && isDatetimeString(value) ? value : undefined

/** Returns a valid URI string, or undefined for malformed values. */
export const validUri = (value: unknown): UriString | undefined =>
  typeof value === 'string' && isUriString(value) ? value : undefined

/** Returns a syntactically valid DID within the wire limit, or undefined. */
export const validDid = (value: unknown): DidString | undefined =>
  typeof value === 'string' &&
  value.length <= MAX_DID_LENGTH &&
  isDidString(value)
    ? value
    : undefined

/** Builds an accountRef only when the DID is valid and within the wire limit. */
export const accountRef = (did: unknown): ViewAccountRef | undefined => {
  const valid = validDid(did)
  return valid === undefined
    ? undefined
    : { $type: accountRefSchema.$type, did: valid }
}

/** Builds a recordRef, omitting a malformed optional CID. */
export const recordRef = (
  uri: unknown,
  cid?: unknown,
): ViewRecordRef | undefined => {
  const validUriValue = validAtUri(uri)
  if (validUriValue === undefined) return undefined
  const validCidValue = validCid(cid)
  return {
    $type: recordRefSchema.$type,
    uri: validUriValue,
    ...(validCidValue === undefined ? {} : { cid: validCidValue }),
  }
}
