import {
  graphemeLen,
  utf8Len,
  type $Typed,
  type AtUriString,
  type CidString,
  type UriString,
} from '@atproto/lex'

import { toProtocolBlobRef } from '../hydration/validation.js'
import {
  largeImage as largeImageSchema,
  smallBlob as smallBlobSchema,
  smallImage as smallImageSchema,
  uri as uriSchema,
  type LargeImage,
  type SmallBlob,
  type SmallImage,
  type Uri,
} from '../lexicons/org/hypercerts/defs.js'
import {
  activityRecordView,
  collectionRecordView,
  recordViewBasic,
  updateRecordView,
  type ActivityRecordView,
  type CollectionRecordView,
  type RecordViewBasic,
  type UpdateRecordView,
} from '../lexicons/org/hypercerts/view/defs.js'
import type { ViewRecordContext } from './record-reader.js'
import { validAtUri, validCid, validDatetime, validUri } from './refs.js'
import type {
  ViewCustomRecordViewDefinition,
  ViewRecordViewsConfig,
} from './types.js'
import type { ViewCustomRecordView, ViewRecordView } from './view-types.js'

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

type ViewUriImage = $Typed<Uri>
type ViewSmallImage = $Typed<SmallImage>
type ViewLargeImage = $Typed<LargeImage>
type ViewSmallBlob = $Typed<SmallBlob>
type ViewActorImage = ViewUriImage | ViewSmallImage
type ViewCollectionImage = ViewActorImage | ViewLargeImage
type ViewUpdateImage = ViewUriImage | ViewSmallBlob

type ViewRecordSubtype =
  'activity' | 'collection' | 'update' | 'evaluation' | 'measurement'

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isCustomRecordView = (
  value: unknown,
  expectedType: string,
  expectedUri: string,
): value is ViewCustomRecordView =>
  isObject(value) && value.$type === expectedType && value.uri === expectedUri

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
  if (!isObject(value) || value.$type !== uriSchema.$type) {
    return undefined
  }
  const uri = validUri(value.uri)
  return uri === undefined ? undefined : { $type: uriSchema.$type, uri }
}

const smallImage = (value: unknown): ViewSmallImage | undefined => {
  if (!isObject(value) || value.$type !== smallImageSchema.$type) {
    return undefined
  }
  const image = protocolBlobRef(
    value.image,
    SMALL_IMAGE_MAX_BYTES,
    (mimeType) => ALLOWED_IMAGE_MIME_TYPES.has(mimeType),
  )
  return image === undefined
    ? undefined
    : { $type: smallImageSchema.$type, image }
}

const largeImage = (value: unknown): ViewLargeImage | undefined => {
  if (!isObject(value) || value.$type !== largeImageSchema.$type) {
    return undefined
  }
  const image = protocolBlobRef(
    value.image,
    LARGE_IMAGE_MAX_BYTES,
    (mimeType) => ALLOWED_IMAGE_MIME_TYPES.has(mimeType),
  )
  return image === undefined
    ? undefined
    : { $type: largeImageSchema.$type, image }
}

const smallBlobImage = (value: unknown): ViewSmallBlob | undefined => {
  if (!isObject(value) || value.$type !== smallBlobSchema.$type) {
    return undefined
  }
  const blob = protocolBlobRef(value.blob, SMALL_BLOB_MAX_BYTES, (mimeType) =>
    mimeType.startsWith('image/'),
  )
  return blob === undefined ? undefined : { $type: smallBlobSchema.$type, blob }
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
): UriString | undefined => {
  if (!Array.isArray(record.content)) return undefined
  for (const entry of record.content) {
    const image = uriImage(entry)
    if (image !== undefined) return image.uri
  }
  return undefined
}

const uriImageString = (value: unknown): UriString | undefined =>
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

type BasicRecordFields = Pick<
  RecordViewBasic,
  'title' | 'shortDescription' | 'image'
>

const limitedTitle = (value: unknown): string | undefined =>
  limitedString(value, MAX_TITLE_BYTES, MAX_TITLE_GRAPHEMES)

const limitedDescription = (value: unknown): string | undefined =>
  limitedString(value, MAX_DESCRIPTION_BYTES, MAX_DESCRIPTION_GRAPHEMES)

const basicTitleAndDescriptionFields = (
  titleValue: unknown,
  shortDescriptionValue: unknown,
): BasicRecordFields => {
  const title = limitedTitle(titleValue)
  const shortDescription = limitedDescription(shortDescriptionValue)
  return {
    ...(title === undefined ? {} : { title }),
    ...(shortDescription === undefined ? {} : { shortDescription }),
  }
}

const basicImageField = (image: UriString | undefined): BasicRecordFields => ({
  ...(image === undefined ? {} : { image }),
})

const basicFieldsForSubtype = (
  record: Record<string, unknown>,
  subtype: ViewRecordSubtype,
): BasicRecordFields => {
  switch (subtype) {
    case 'activity':
      return {
        ...basicTitleAndDescriptionFields(
          record.title,
          record.shortDescription,
        ),
        ...basicImageField(uriImageString(record.image)),
      }
    case 'collection':
      return {
        ...basicTitleAndDescriptionFields(
          record.title,
          record.shortDescription,
        ),
        ...basicImageField(
          uriImageString(record.avatar) ?? uriImageString(record.banner),
        ),
      }
    case 'update':
      return {
        ...basicTitleAndDescriptionFields(
          record.title,
          record.shortDescription,
        ),
        ...basicImageField(basicUpdateImage(record)),
      }
    case 'evaluation': {
      const shortDescription = limitedDescription(record.summary)
      return {
        ...(shortDescription === undefined ? {} : { shortDescription }),
      }
    }
    case 'measurement': {
      const title = limitedTitle(record.metric)
      const shortDescription = limitedDescription(record.comment)
      return {
        ...(title === undefined ? {} : { title }),
        ...(shortDescription === undefined ? {} : { shortDescription }),
      }
    }
  }
}

/** Builds one basic record view, omitting every invalid or oversized field. */
export const buildRecordViewBasic = (
  uri: AtUriString,
  context: ViewRecordContext | undefined,
  fallbackCid?: string,
): $Typed<RecordViewBasic> => {
  const cid = validCid(context?.cid) ?? validCid(fallbackCid)
  if (context === undefined) {
    return {
      $type: recordViewBasic.$type,
      uri,
      ...(cid === undefined ? {} : { cid }),
    }
  }

  const subtype = subtypeForCollection(context.collection)
  const record = isObject(context.record) ? context.record : undefined
  const base: $Typed<RecordViewBasic> = {
    $type: recordViewBasic.$type,
    uri,
    ...(cid === undefined ? {} : { cid }),
    ...(subtype === undefined ? {} : { subtype }),
  }
  if (record === undefined || subtype === undefined) return base
  return {
    ...base,
    ...basicFieldsForSubtype(record, subtype),
  }
}

const buildActivityRecordView = (
  uri: AtUriString,
  context: ViewRecordContext,
  record: Record<string, unknown>,
): $Typed<ActivityRecordView> | undefined => {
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
    $type: activityRecordView.$type,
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

const buildCollectionRecordView = (
  uri: AtUriString,
  context: ViewRecordContext,
  record: Record<string, unknown>,
): $Typed<CollectionRecordView> | undefined => {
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
    $type: collectionRecordView.$type,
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
): { readonly uri: AtUriString; readonly cid: CidString } | undefined => {
  if (!isObject(value)) return undefined
  const uri = validAtUri(value.uri)
  const cid = validCid(value.cid)
  return uri === undefined || cid === undefined ? undefined : { uri, cid }
}

const buildUpdateRecordView = (
  uri: AtUriString,
  context: ViewRecordContext,
  record: Record<string, unknown>,
): $Typed<UpdateRecordView> => {
  const cid = validCid(context.cid)
  const title = optionalString(record.title)
  const shortDescription = optionalString(record.shortDescription)
  const image = updateImage(record)
  const createdAt = validDatetime(record.createdAt)
  const target = Array.isArray(record.subjects)
    ? updateTarget(record.subjects[0])
    : undefined
  return {
    $type: updateRecordView.$type,
    uri,
    ...(cid === undefined ? {} : { cid }),
    ...(title === undefined ? {} : { title }),
    ...(shortDescription === undefined ? {} : { shortDescription }),
    ...(image === undefined ? {} : { image }),
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(target === undefined ? {} : { target }),
  }
}

const buildCustomRecordView = (
  uri: string,
  context: ViewRecordContext | undefined,
  fallbackCid: string | undefined,
  customRecordViews: readonly ViewCustomRecordViewDefinition[] | undefined,
  hydrated: unknown,
): ViewCustomRecordView | undefined => {
  if (customRecordViews === undefined) return undefined
  for (const definition of customRecordViews) {
    let candidate: unknown
    try {
      candidate = definition.build({
        uri,
        context,
        fallbackCid,
        ...(hydrated === undefined ? {} : { hydrated }),
      })
    } catch {
      continue
    }
    if (!isCustomRecordView(candidate, definition.$type, uri)) continue
    try {
      definition.validate.parse(candidate)
      return candidate
    } catch {
      continue
    }
  }
  return undefined
}

const buildSharedRecordView = (
  uri: AtUriString,
  context: ViewRecordContext,
  record: Record<string, unknown>,
  recordViews: ViewRecordViewsConfig,
): ViewRecordView | undefined => {
  if (
    context.collection === 'org.hypercerts.claim.activity' &&
    recordViews.shared.includes('activityRecordView')
  ) {
    return buildActivityRecordView(uri, context, record)
  }
  if (
    context.collection === 'org.hypercerts.collection' &&
    recordViews.shared.includes('collectionRecordView')
  ) {
    return buildCollectionRecordView(uri, context, record)
  }
  if (
    context.collection === 'org.hypercerts.context.attachment' &&
    recordViews.shared.includes('updateRecordView')
  ) {
    return buildUpdateRecordView(uri, context, record)
  }
  return undefined
}

/**
 * Builds the configured custom or shared typed record view for a feed, or
 * falls back to recordViewBasic when the record cannot satisfy a view contract.
 */
export const buildRecordView = (
  uri: AtUriString,
  context: ViewRecordContext | undefined,
  fallbackCid: string | undefined,
  recordViews: ViewRecordViewsConfig,
  customRecordViews?: readonly ViewCustomRecordViewDefinition[],
  hydrated?: unknown,
): ViewRecordView => {
  const custom = buildCustomRecordView(
    uri,
    context,
    fallbackCid,
    customRecordViews,
    hydrated,
  )
  if (custom !== undefined) return custom

  if (context !== undefined && isObject(context.record)) {
    const sharedView = buildSharedRecordView(
      uri,
      context,
      context.record,
      recordViews,
    )
    if (sharedView !== undefined) return sharedView
  }
  return buildRecordViewBasic(uri, context, fallbackCid)
}
