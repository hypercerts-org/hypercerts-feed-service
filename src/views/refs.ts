import {
  isAtUriString,
  isCidString,
  isDatetimeString,
  isDidString,
  isUriString,
} from '@atproto/lex'

import type { ViewAccountRef, ViewRecordRef } from './types.js'

const MAX_DID_LENGTH = 256
const MAX_URI_LENGTH = 8192

/** Returns a syntactically valid CID string, or undefined for malformed values. */
export const validCid = (value: unknown): string | undefined =>
  typeof value === 'string' && isCidString(value) ? value : undefined

/** Returns a bounded AT-URI string, or undefined for malformed values. */
export const validAtUri = (value: unknown): string | undefined =>
  typeof value === 'string' &&
  value.length <= MAX_URI_LENGTH &&
  isAtUriString(value)
    ? value
    : undefined

/** Returns a valid atproto datetime string, or undefined for malformed values. */
export const validDatetime = (value: unknown): string | undefined =>
  typeof value === 'string' && isDatetimeString(value) ? value : undefined

/** Returns a valid URI string, or undefined for malformed values. */
export const validUri = (value: unknown): string | undefined =>
  typeof value === 'string' && isUriString(value) ? value : undefined

/** Builds an accountRef only when the DID is valid and within the wire limit. */
export const accountRef = (did: unknown): ViewAccountRef | undefined =>
  typeof did === 'string' && did.length <= MAX_DID_LENGTH && isDidString(did)
    ? { $type: 'org.hypercerts.view.defs#accountRef', did }
    : undefined

/** Builds a recordRef, omitting a malformed optional CID. */
export const recordRef = (
  uri: unknown,
  cid?: unknown,
): ViewRecordRef | undefined => {
  const validUriValue = validAtUri(uri)
  if (validUriValue === undefined) return undefined
  const validCidValue = validCid(cid)
  return {
    $type: 'org.hypercerts.view.defs#recordRef',
    uri: validUriValue,
    ...(validCidValue === undefined ? {} : { cid: validCidValue }),
  }
}
