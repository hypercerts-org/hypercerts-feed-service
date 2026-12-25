/** Parsers for the image source refs that view records and profiles can carry. */
import { type $Typed } from '@atproto/lex'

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
import { validUri } from './refs.js'

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
])
const SMALL_IMAGE_MAX_BYTES = 5_242_880
const LARGE_IMAGE_MAX_BYTES = 10_485_760
const SMALL_BLOB_MAX_BYTES = 10_485_760

export type ViewUriImage = $Typed<Uri>
export type ViewSmallImage = $Typed<SmallImage>
export type ViewLargeImage = $Typed<LargeImage>
export type ViewSmallBlob = $Typed<SmallBlob>
export type ViewActorImage = ViewUriImage | ViewSmallImage
export type ViewCollectionImage = ViewActorImage | ViewLargeImage
export type ViewUpdateImage = ViewUriImage | ViewSmallBlob
export type ViewImageSource = ViewCollectionImage | ViewUpdateImage

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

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

/** Image of an activity record or avatar of a Certified profile. */
export const actorImage = (value: unknown): ViewActorImage | undefined =>
  uriImage(value) ?? smallImage(value)

export const collectionImage = (
  value: unknown,
): ViewCollectionImage | undefined =>
  uriImage(value) ?? smallImage(value) ?? largeImage(value)

/** First usable image among an update record's content entries. */
export const updateImage = (
  record: Record<string, unknown>,
): ViewUpdateImage | undefined => {
  if (!Array.isArray(record.content)) return undefined
  for (const entry of record.content) {
    const image = uriImage(entry) ?? smallBlobImage(entry)
    if (image !== undefined) return image
  }
  return undefined
}
