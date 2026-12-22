import type { $Typed } from '@atproto/lex'

import {
  engagementView,
  type EngagementView,
} from '../../src/lexicons/org/hypercerts/view/defs.js'
import { validAtUri, validCid } from '../../src/views/refs.js'
import type {
  ViewCustomRecordViewDefinition,
  ViewCustomRecordViewInput,
} from '../../src/views/types.js'
const validCount = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Builds one engagement record view from the feed's hydrated counts. Returns
 * undefined when no counts were hydrated so the shared view fallback applies.
 */
export const buildEngagementView = ({
  uri,
  context,
  fallbackCid,
  hydrated,
}: ViewCustomRecordViewInput): $Typed<EngagementView> | undefined => {
  if (!isRecord(hydrated)) return undefined
  const validUriValue = validAtUri(uri)
  if (validUriValue === undefined) return undefined
  const cid = validCid(context?.cid) ?? validCid(fallbackCid)
  const likeCount = validCount(hydrated.likeCount)
  const repostCount = validCount(hydrated.repostCount)
  const replyCount = validCount(hydrated.replyCount)
  return {
    $type: engagementView.$type,
    uri: validUriValue,
    ...(cid === undefined ? {} : { cid }),
    ...(likeCount === undefined ? {} : { likeCount }),
    ...(repostCount === undefined ? {} : { repostCount }),
    ...(replyCount === undefined ? {} : { replyCount }),
  }
}

/** Feed-owned engagement record view validated against the shared Lexicon def. */
export const FOLLOWING_ACTIVITY_ENGAGEMENT_VIEW: ViewCustomRecordViewDefinition =
  {
    $type: engagementView.$type,
    build: buildEngagementView,
    validate: engagementView,
  }
