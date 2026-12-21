import { graphemeLen, utf8Len } from '@atproto/lex'

import { toProtocolBlobRef } from '../hydration/validation.js'
import type { ViewEngagementCounts } from './engagement-reader.js'
import type { ViewRecordContext } from './record-reader.js'
import { validAtUri, validCid, validDatetime, validUri } from './refs.js'
import type { ViewRecordViewsConfig } from './types.js'
import {
  ENGAGEMENT_VIEW_TYPE,
  type ViewActivityView,
  type ViewActorImage,
  type ViewCollectionImage,
  type ViewCollectionView,
  type ViewEngagementView,
  type ViewRecordBasic,
  type ViewRecordSubtype,
  type ViewRecordView,
  type ViewSmallBlob,
  type ViewSmallImage,
  type ViewUpdateImage,
  type ViewUpdateView,
  type ViewUriImage,
} from './view-types.js'

const MAX_TITLE_BYTES = 800
const MAX_TITLE_GRAPHEMES = 80
const MAX_DESCRIPTION_BYTES = 5000
const MAX_DESCRIPTION_GRAPHEMES = 500
const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
])
const SMALL_IMAGE_MAX_BYTES = 5_242_880
const LARGE_IMAGE_MAX_BYTES = 10_485_760
const SMALL_BLOB_MAX_BYTES = 10_485_760

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const limitedString = (
  value: unknown,
  maxBytes: number,
  maxGraphemes: number,
): string | undefined =>
  typeof value === 'string' &&
  utf8Len(value) <= maxBytes &&
  graphemeLen(value) <= maxGraphemes
    ? value
    : undefined

const optionalString = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined

const protocolBlobRef = (
  value: unknown,
  maxBytes: number,
  acceptsMimeType: (mimeType: string) => boolean,
): ReturnType<typeof toProtocolBlobRef> => {
  if (
    !isObject(value) ||
    typeof value.mimeType !== 'string' ||
    !acceptsMimeType(value.mimeType) ||
    typeof value.size !== 'number' ||
    !Number.isInteger(value.size) ||
    value.size < 0 ||
    value.size > maxBytes
  ) {
    return undefined
  }
  return toProtocolBlobRef(value)
}

const uriImage = (value: unknown): ViewUriImage | undefined => {
  if (!isObject(value) || value.$type !== 'org.hypercerts.defs#uri') {
    return undefined
  }
  const uri = validUri(value.uri)
  return uri === undefined
    ? undefined
    : { $type: 'org.hypercerts.defs#uri', uri }
}

const smallImage = (value: unknown): ViewSmallImage | undefined => {
  if (!isObject(value) || value.$type !== 'org.hypercerts.defs#smallImage') {
    return undefined
  }
  const image = protocolBlobRef(
    value.image,
    SMALL_IMAGE_MAX_BYTES,
    (mimeType) => ALLOWED_IMAGE_MIME_TYPES.has(mimeType),
  )
  return image === undefined
    ? undefined
    : { $type: 'org.hypercerts.defs#smallImage', image }
}

const largeImage = (value: unknown): ViewCollectionImage | undefined => {
  if (!isObject(value) || value.$type !== 'org.hypercerts.defs#largeImage') {
    return undefined
  }
  const image = protocolBlobRef(
    value.image,
    LARGE_IMAGE_MAX_BYTES,
    (mimeType) => ALLOWED_IMAGE_MIME_TYPES.has(mimeType),
  )
  return image === undefined
    ? undefined
    : { $type: 'org.hypercerts.defs#largeImage', image }
}

const smallBlobImage = (value: unknown): ViewSmallBlob | undefined => {
  if (!isObject(value) || value.$type !== 'org.hypercerts.defs#smallBlob') {
    return undefined
  }
  const blob = protocolBlobRef(value.blob, SMALL_BLOB_MAX_BYTES, (mimeType) =>
    mimeType.startsWith('image/'),
  )
  return blob === undefined
    ? undefined
    : { $type: 'org.hypercerts.defs#smallBlob', blob }
}

const activityImage = (value: unknown): ViewActorImage | undefined =>
  uriImage(value) ?? smallImage(value)

const collectionImage = (value: unknown): ViewCollectionImage | undefined =>
  uriImage(value) ?? smallImage(value) ?? largeImage(value)

const updateImage = (
  record: Record<string, unknown>,
): ViewUpdateImage | undefined => {
  if (!Array.isArray(record.content)) return undefined
  for (const entry of record.content) {
    const image = uriImage(entry) ?? smallBlobImage(entry)
    if (image !== undefined) return image
  }
  return undefined
}

const basicUpdateImage = (
  record: Record<string, unknown>,
): string | undefined => {
  if (!Array.isArray(record.content)) return undefined
  for (const entry of record.content) {
    const image = uriImage(entry)
    if (image !== undefined) return image.uri
  }
  return undefined
}

const uriImageString = (value: unknown): string | undefined =>
  uriImage(value)?.uri

const subtypeForCollection = (
  collection: string,
): ViewRecordSubtype | undefined => {
  switch (collection) {
    case 'org.hypercerts.claim.activity':
      return 'activity'
    case 'org.hypercerts.collection':
      return 'collection'
    case 'org.hypercerts.context.attachment':
      return 'update'
    case 'org.hypercerts.context.evaluation':
      return 'evaluation'
    case 'org.hypercerts.context.measurement':
      return 'measurement'
    default:
      return undefined
  }
}

/** Builds one basic record view, omitting every invalid or oversized field. */
export const buildRecordViewBasic = (
  uri: string,
  context: ViewRecordContext | undefined,
  fallbackCid?: string,
): ViewRecordBasic => {
  const cid = validCid(context?.cid) ?? validCid(fallbackCid)
  if (context === undefined) {
    return {
      $type: 'org.hypercerts.view.defs#recordViewBasic',
      uri,
      ...(cid === undefined ? {} : { cid }),
    }
  }

  const subtype = subtypeForCollection(context.collection)
  const record = isObject(context.record) ? context.record : undefined
  const base: ViewRecordBasic = {
    $type: 'org.hypercerts.view.defs#recordViewBasic',
    uri,
    ...(cid === undefined ? {} : { cid }),
    ...(subtype === undefined ? {} : { subtype }),
  }
  if (record === undefined || subtype === undefined) return base

  switch (subtype) {
    case 'activity': {
      const title = limitedString(
        record.title,
        MAX_TITLE_BYTES,
        MAX_TITLE_GRAPHEMES,
      )
      const shortDescription = limitedString(
        record.shortDescription,
        MAX_DESCRIPTION_BYTES,
        MAX_DESCRIPTION_GRAPHEMES,
      )
      const image = uriImageString(record.image)
      return {
        ...base,
        ...(title === undefined ? {} : { title }),
        ...(shortDescription === undefined ? {} : { shortDescription }),
        ...(image === undefined ? {} : { image }),
      }
    }
    case 'collection': {
      const title = limitedString(
        record.title,
        MAX_TITLE_BYTES,
        MAX_TITLE_GRAPHEMES,
      )
      const shortDescription = limitedString(
        record.shortDescription,
        MAX_DESCRIPTION_BYTES,
        MAX_DESCRIPTION_GRAPHEMES,
      )
      const image =
        uriImageString(record.avatar) ?? uriImageString(record.banner)
      return {
        ...base,
        ...(title === undefined ? {} : { title }),
        ...(shortDescription === undefined ? {} : { shortDescription }),
        ...(image === undefined ? {} : { image }),
      }
    }
    case 'update': {
      const title = limitedString(
        record.title,
        MAX_TITLE_BYTES,
        MAX_TITLE_GRAPHEMES,
      )
      const shortDescription = limitedString(
        record.shortDescription,
        MAX_DESCRIPTION_BYTES,
        MAX_DESCRIPTION_GRAPHEMES,
      )
      const image = basicUpdateImage(record)
      return {
        ...base,
        ...(title === undefined ? {} : { title }),
        ...(shortDescription === undefined ? {} : { shortDescription }),
        ...(image === undefined ? {} : { image }),
      }
    }
    case 'evaluation': {
      const shortDescription = limitedString(
        record.summary,
        MAX_DESCRIPTION_BYTES,
        MAX_DESCRIPTION_GRAPHEMES,
      )
      return {
        ...base,
        ...(shortDescription === undefined ? {} : { shortDescription }),
      }
    }
    case 'measurement': {
      const title = limitedString(
        record.metric,
        MAX_TITLE_BYTES,
        MAX_TITLE_GRAPHEMES,
      )
      const shortDescription = limitedString(
        record.comment,
        MAX_DESCRIPTION_BYTES,
        MAX_DESCRIPTION_GRAPHEMES,
      )
      return {
        ...base,
        ...(title === undefined ? {} : { title }),
        ...(shortDescription === undefined ? {} : { shortDescription }),
      }
    }
  }
}

const buildActivityView = (
  uri: string,
  context: ViewRecordContext,
  record: Record<string, unknown>,
): ViewActivityView | undefined => {
  const title = record.title
  if (typeof title !== 'string') return undefined
  const cid = validCid(context.cid)
  const shortDescription = optionalString(record.shortDescription)
  const image = activityImage(record.image)
  const createdAt = validDatetime(record.createdAt)
  const startDate = validDatetime(record.startDate)
  const endDate = validDatetime(record.endDate)
  const locationCount = Array.isArray(record.locations)
    ? record.locations.length
    : undefined
  return {
    $type: 'org.hypercerts.view.defs#activityView',
    uri,
    ...(cid === undefined ? {} : { cid }),
    title,
    ...(shortDescription === undefined ? {} : { shortDescription }),
    ...(image === undefined ? {} : { image }),
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(startDate === undefined ? {} : { startDate }),
    ...(endDate === undefined ? {} : { endDate }),
    ...(locationCount === undefined ? {} : { locationCount }),
  }
}

const buildCollectionView = (
  uri: string,
  context: ViewRecordContext,
  record: Record<string, unknown>,
): ViewCollectionView | undefined => {
  const title = record.title
  if (typeof title !== 'string') return undefined
  const cid = validCid(context.cid)
  const collectionType = optionalString(record.type)
  const shortDescription = optionalString(record.shortDescription)
  const image = collectionImage(record.avatar) ?? collectionImage(record.banner)
  const createdAt = validDatetime(record.createdAt)
  const itemCount = Array.isArray(record.items)
    ? record.items.length
    : undefined
  return {
    $type: 'org.hypercerts.view.defs#collectionView',
    uri,
    ...(cid === undefined ? {} : { cid }),
    ...(collectionType === undefined ? {} : { collectionType }),
    title,
    ...(shortDescription === undefined ? {} : { shortDescription }),
    ...(image === undefined ? {} : { image }),
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(itemCount === undefined ? {} : { itemCount }),
  }
}

const updateTarget = (
  value: unknown,
): { readonly uri: string; readonly cid: string } | undefined => {
  if (!isObject(value)) return undefined
  const uri = validAtUri(value.uri)
  const cid = validCid(value.cid)
  return uri === undefined || cid === undefined ? undefined : { uri, cid }
}

const buildUpdateView = (
  uri: string,
  context: ViewRecordContext,
  record: Record<string, unknown>,
): ViewUpdateView => {
  const cid = validCid(context.cid)
  const title = optionalString(record.title)
  const shortDescription = optionalString(record.shortDescription)
  const image = updateImage(record)
  const createdAt = validDatetime(record.createdAt)
  const target = Array.isArray(record.subjects)
    ? updateTarget(record.subjects[0])
    : undefined
  return {
    $type: 'org.hypercerts.view.defs#updateView',
    uri,
    ...(cid === undefined ? {} : { cid }),
    ...(title === undefined ? {} : { title }),
    ...(shortDescription === undefined ? {} : { shortDescription }),
    ...(image === undefined ? {} : { image }),
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(target === undefined ? {} : { target }),
  }
}

const validCount = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined

const buildEngagementView = (
  uri: string,
  context: ViewRecordContext | undefined,
  fallbackCid: string | undefined,
  counts: ViewEngagementCounts,
): ViewEngagementView => {
  const cid = validCid(context?.cid) ?? validCid(fallbackCid)
  const likeCount = validCount(counts.likeCount)
  const repostCount = validCount(counts.repostCount)
  const replyCount = validCount(counts.replyCount)
  return {
    $type: ENGAGEMENT_VIEW_TYPE,
    uri,
    ...(cid === undefined ? {} : { cid }),
    ...(likeCount === undefined ? {} : { likeCount }),
    ...(repostCount === undefined ? {} : { repostCount }),
    ...(replyCount === undefined ? {} : { replyCount }),
  }
}

/**
 * Builds the typed record view configured for a feed, preferring a feed-owned
 * engagement view when counts are available, and otherwise falling back to the
 * configured shared typed view or recordViewBasic.
 */
export const buildRecordView = (
  uri: string,
  context: ViewRecordContext | undefined,
  fallbackCid: string | undefined,
  recordViews: ViewRecordViewsConfig,
  engagement?: ViewEngagementCounts,
): ViewRecordView => {
  if (
    engagement !== undefined &&
    recordViews.custom.includes(ENGAGEMENT_VIEW_TYPE)
  ) {
    return buildEngagementView(uri, context, fallbackCid, engagement)
  }
  if (context !== undefined && isObject(context.record)) {
    const record = context.record
    if (
      context.collection === 'org.hypercerts.claim.activity' &&
      recordViews.shared.includes('activityView')
    ) {
      const view = buildActivityView(uri, context, record)
      if (view !== undefined) return view
    } else if (
      context.collection === 'org.hypercerts.collection' &&
      recordViews.shared.includes('collectionView')
    ) {
      const view = buildCollectionView(uri, context, record)
      if (view !== undefined) return view
    } else if (
      context.collection === 'org.hypercerts.context.attachment' &&
      recordViews.shared.includes('updateView')
    ) {
      return buildUpdateView(uri, context, record)
    }
  }
  return buildRecordViewBasic(uri, context, fallbackCid)
}
