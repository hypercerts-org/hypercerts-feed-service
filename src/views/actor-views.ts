import { graphemeLen, utf8Len, type DidString } from '@atproto/lex'

import {
  isMeaningfulCertifiedProfile,
  validateCertifiedProfile,
} from '../hydration/validation.js'
import type { ViewActorContext } from './actor-reader.js'
import { actorImage } from './image-sources.js'
import { buildImageUrl, type ViewImageUrlTemplates } from './image-urls.js'
import type { ActorViewBasic } from '../lexicons/org/hypercerts/view/defs.js'

const MAX_DISPLAY_NAME_BYTES = 640
const MAX_DISPLAY_NAME_GRAPHEMES = 64

const fitsDisplayName = (value: string): boolean =>
  utf8Len(value) <= MAX_DISPLAY_NAME_BYTES &&
  graphemeLen(value) <= MAX_DISPLAY_NAME_GRAPHEMES

const avatarFields = (
  did: DidString,
  certifiedProfile: unknown,
  templates: ViewImageUrlTemplates,
): Pick<ActorViewBasic, 'avatar' | 'avatarUrl'> => {
  const avatar =
    typeof certifiedProfile === 'object' &&
    certifiedProfile !== null &&
    'avatar' in certifiedProfile
      ? actorImage(certifiedProfile.avatar)
      : undefined
  if (avatar === undefined) return {}
  const avatarUrl = buildImageUrl(templates.avatar, did, avatar)
  return { avatar, ...(avatarUrl === undefined ? {} : { avatarUrl }) }
}

/**
 * Builds the public actor view from current profile and organization state.
 * Handles are intentionally omitted because this service has no handle source.
 */
export const buildActorViewBasic = (
  did: DidString,
  context: ViewActorContext | undefined,
  templates: ViewImageUrlTemplates,
): ActorViewBasic => {
  const isOrganization = context?.isOrganization ?? false
  const profile = validateCertifiedProfile(context?.certifiedProfile)
  if (profile === undefined || !isMeaningfulCertifiedProfile(profile)) {
    return { did, isOrganization }
  }

  const displayName =
    profile.displayName !== undefined && fitsDisplayName(profile.displayName)
      ? profile.displayName
      : undefined
  return {
    did,
    ...(displayName === undefined ? {} : { displayName }),
    ...avatarFields(did, context?.certifiedProfile, templates),
    isOrganization,
  }
}
