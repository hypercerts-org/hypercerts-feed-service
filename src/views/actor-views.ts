import {
  graphemeLen,
  utf8Len,
  type DidString,
  type UriString,
} from '@atproto/lex'

import {
  isMeaningfulCertifiedProfile,
  validateCertifiedProfile,
  type ValidatedCertifiedProfile,
} from '../hydration/validation.js'
import type { ViewActorContext } from './actor-reader.js'
import { validUri } from './refs.js'
import type { ActorViewBasic } from '../lexicons/org/hypercerts/view/defs.js'

const MAX_DISPLAY_NAME_BYTES = 640
const MAX_DISPLAY_NAME_GRAPHEMES = 64

const fitsDisplayName = (value: string): boolean =>
  utf8Len(value) <= MAX_DISPLAY_NAME_BYTES &&
  graphemeLen(value) <= MAX_DISPLAY_NAME_GRAPHEMES

const profileAvatarUri = (
  profile: ValidatedCertifiedProfile,
): UriString | undefined => {
  const avatar: unknown = profile.avatar
  if (
    typeof avatar !== 'object' ||
    avatar === null ||
    !('$type' in avatar) ||
    avatar.$type !== 'org.hypercerts.defs#uri' ||
    !('uri' in avatar)
  ) {
    return undefined
  }
  return validUri(avatar.uri)
}

/**
 * Builds the public actor view from current profile and organization state.
 * Handles are intentionally omitted because this service has no handle source.
 */
export const buildActorViewBasic = (
  did: DidString,
  context: ViewActorContext | undefined,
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
  const avatar = profileAvatarUri(profile)
  return {
    did,
    ...(displayName === undefined ? {} : { displayName }),
    ...(avatar === undefined ? {} : { avatar }),
    isOrganization,
  }
}
