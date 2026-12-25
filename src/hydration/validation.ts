import { isBlobRef, lexParse, type BlobRef } from '@atproto/lex'
import { jsonToLex as jsonToLegacyLex } from '@atproto/lexicon'
import { AppCertifiedActorProfile } from '@hypercerts-org/lexicon'

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
])
const SMALL_IMAGE_MAX_BYTES = 5_242_880
const LARGE_IMAGE_MAX_BYTES = 10_485_760

/** Certified profile shape accepted by the authoritative v1.0.0 validator. */
type ValidatedCertifiedProfile = AppCertifiedActorProfile.Record

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/** Bridges validated legacy BlobRef values into the protocol representation used by generated feed schemas. */
export const toProtocolBlobRef = (blob: unknown): BlobRef | undefined => {
  try {
    if (isBlobRef(blob)) return blob
    const parsed = lexParse(JSON.stringify(blob), { strict: true })
    return isBlobRef(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

const hasValidBlobRef = (
  blob: unknown,
  maxSize: number,
  allowedMimeTypes?: ReadonlySet<string>,
): boolean =>
  isObject(blob) &&
  typeof blob.mimeType === 'string' &&
  (allowedMimeTypes === undefined || allowedMimeTypes.has(blob.mimeType)) &&
  typeof blob.size === 'number' &&
  Number.isInteger(blob.size) &&
  blob.size >= 0 &&
  blob.size <= maxSize &&
  toProtocolBlobRef(blob) !== undefined

const hasValidKnownBlob = (
  value: unknown,
  type: 'org.hypercerts.defs#smallImage' | 'org.hypercerts.defs#largeImage',
  maxSize: number,
): boolean => {
  if (!isObject(value) || value.$type !== type) return true
  return hasValidBlobRef(value.image, maxSize, ALLOWED_IMAGE_MIME_TYPES)
}

const hasValidKnownProfileBlobs = (
  profile: ValidatedCertifiedProfile,
): boolean =>
  hasValidKnownBlob(
    profile.avatar,
    'org.hypercerts.defs#smallImage',
    SMALL_IMAGE_MAX_BYTES,
  ) &&
  hasValidKnownBlob(
    profile.banner,
    'org.hypercerts.defs#largeImage',
    LARGE_IMAGE_MAX_BYTES,
  )

/** Validates an indexed Certified profile before any field reaches a public summary. */
export const validateCertifiedProfile = (
  value: unknown,
): ValidatedCertifiedProfile | undefined => {
  try {
    // The generated validator requires its own BlobRef class, so the parser and
    // @hypercerts-org/lexicon must resolve the same @atproto/lexicon version.
    const indexedJson = value
    const result = AppCertifiedActorProfile.validateRecord(
      jsonToLegacyLex(indexedJson),
    )
    if (!result.success || !hasValidKnownProfileBlobs(result.value)) {
      return undefined
    }
    return result.value
  } catch {
    return undefined
  }
}

/** Whether a validated Certified profile contains any user-authored profile content. */
export const isMeaningfulCertifiedProfile = (
  profile: ValidatedCertifiedProfile,
): boolean =>
  (profile.displayName !== undefined && profile.displayName !== '') ||
  (profile.description !== undefined && profile.description !== '') ||
  profile.avatar !== undefined ||
  profile.banner !== undefined ||
  (profile.pronouns !== undefined && profile.pronouns !== '') ||
  (profile.website !== undefined && profile.website !== '')
