import {
  graphemeLen,
  utf8Len,
  type $Typed,
  type AtUriString,
  type CidString,
  type UriString,
} from '@atproto/lex'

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
import {
  actorImage,
  collectionImage,
  updateImage,
  type ViewImageSource,
} from './image-sources.js'
import { buildImageUrl, type ViewImageUrlTemplates } from './image-urls.js'
import type { ViewRecordContext } from './record-reader.js'
import { validAtUri, validCid, validDatetime, validDid } from './refs.js'
import type {
  ViewCustomRecordViewDefinition,
  ViewRecordViewsConfig,
} from './types.js'
import type { ViewCustomRecordView, ViewRecordView } from './view-types.js'

const MAX_TITLE_BYTES = 800
const MAX_TITLE_GRAPHEMES = 80
const MAX_DESCRIPTION_BYTES = 5000
const MAX_DESCRIPTION_GRAPHEMES = 500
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
  'title' | 'shortDescription' | 'image' | 'imageUrl'
>

/** The source ref and its display URL; the record's AT-URI authority owns any blob. */
const imageFields = <Image extends ViewImageSource>(
  uri: AtUriString,
  image: Image | undefined,
  templates: ViewImageUrlTemplates,
): { image?: Image; imageUrl?: UriString } => {
  if (image === undefined) return {}
  const owner = validDid(uri.split('/')[2])
  const imageUrl = buildImageUrl(templates.image, owner, image)
  return { image, ...(imageUrl === undefined ? {} : { imageUrl }) }
}

const collectionSource = (record: Record<string, unknown>) =>
  collectionImage(record.avatar) ?? collectionImage(record.banner)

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

const basicFieldsForSubtype = (
  uri: AtUriString,
  record: Record<string, unknown>,
  subtype: ViewRecordSubtype,
  templates: ViewImageUrlTemplates,
): BasicRecordFields => {
  switch (subtype) {
    case 'activity':
      return {
        ...basicTitleAndDescriptionFields(
          record.title,
          record.shortDescription,
        ),
        ...imageFields(uri, actorImage(record.image), templates),
      }
    case 'collection':
      return {
        ...basicTitleAndDescriptionFields(
          record.title,
          record.shortDescription,
        ),
        ...imageFields(uri, collectionSource(record), templates),
      }
    case 'update':
      return {
        ...basicTitleAndDescriptionFields(
          record.title,
          record.shortDescription,
        ),
        ...imageFields(uri, updateImage(record), templates),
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
  fallbackCid: string | undefined,
  templates: ViewImageUrlTemplates,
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
    ...basicFieldsForSubtype(uri, record, subtype, templates),
  }
}

const buildActivityRecordView = (
  uri: AtUriString,
  context: ViewRecordContext,
  record: Record<string, unknown>,
  templates: ViewImageUrlTemplates,
): $Typed<ActivityRecordView> | undefined => {
  const title = record.title
  if (typeof title !== 'string') return undefined
  const cid = validCid(context.cid)
  const shortDescription = optionalString(record.shortDescription)
  const image = imageFields(uri, actorImage(record.image), templates)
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
    ...image,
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
  templates: ViewImageUrlTemplates,
): $Typed<CollectionRecordView> | undefined => {
  const title = record.title
  if (typeof title !== 'string') return undefined
  const cid = validCid(context.cid)
  const collectionType = optionalString(record.type)
  const shortDescription = optionalString(record.shortDescription)
  const image = imageFields(uri, collectionSource(record), templates)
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
    ...image,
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
  templates: ViewImageUrlTemplates,
): $Typed<UpdateRecordView> => {
  const cid = validCid(context.cid)
  const title = optionalString(record.title)
  const shortDescription = optionalString(record.shortDescription)
  const image = imageFields(uri, updateImage(record), templates)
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
    ...image,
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
  templates: ViewImageUrlTemplates,
): ViewRecordView | undefined => {
  if (
    context.collection === 'org.hypercerts.claim.activity' &&
    recordViews.shared.includes('activityRecordView')
  ) {
    return buildActivityRecordView(uri, context, record, templates)
  }
  if (
    context.collection === 'org.hypercerts.collection' &&
    recordViews.shared.includes('collectionRecordView')
  ) {
    return buildCollectionRecordView(uri, context, record, templates)
  }
  if (
    context.collection === 'org.hypercerts.context.attachment' &&
    recordViews.shared.includes('updateRecordView')
  ) {
    return buildUpdateRecordView(uri, context, record, templates)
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
  templates: ViewImageUrlTemplates,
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
      templates,
    )
    if (sharedView !== undefined) return sharedView
  }
  return buildRecordViewBasic(uri, context, fallbackCid, templates)
}
