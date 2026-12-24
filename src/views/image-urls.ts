/** Configured display URL templates for view images and the pure URL builders that fill them. */
import type { DidString, UriString } from '@atproto/lex'

import {
  smallBlob as smallBlobSchema,
  uri as uriSchema,
} from '../lexicons/org/hypercerts/defs.js'
import type { ViewImageSource } from './image-sources.js'
import { validUri } from './refs.js'

/** URL templates with `{did}` (blob owner) and `{cid}` (blob CID) placeholders. */
export interface ViewImageUrlTemplates {
  readonly avatar: string
  readonly image: string
}

export const DEFAULT_VIEW_IMAGE_URLS: ViewImageUrlTemplates = {
  avatar: 'https://cdn.bsky.app/img/avatar_thumbnail/plain/{did}/{cid}@jpeg',
  image: 'https://cdn.bsky.app/img/feed_thumbnail/plain/{did}/{cid}@jpeg',
}

const TEMPLATE_KEYS: ReadonlySet<string> = new Set(['avatar', 'image'])
const PLACEHOLDERS = ['{did}', '{cid}'] as const
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isAllowedUrl = (value: string): boolean => {
  if (/\s/.test(value) || !/^https?:\/\//i.test(value)) return false
  if (!URL.canParse(value) || validUri(value) === undefined) return false
  const url = new URL(value)
  return url.protocol === 'https:' || LOOPBACK_HOSTS.has(url.hostname)
}

const parseTemplate = (value: unknown, key: string): string => {
  const name = `VIEW_IMAGE_URLS.${key}`
  if (typeof value !== 'string' || value === '') {
    throw new Error(
      `${name} must be a non-empty URL string; change ${name} to a URL template containing {did} and {cid}.`,
    )
  }
  const sample = PLACEHOLDERS.reduce(
    (result, placeholder) => result.replaceAll(placeholder, 'sample'),
    value,
  )
  if (/[{}]/.test(sample)) {
    throw new Error(
      `${name} contains an unknown placeholder; change ${name} to use only {did} and {cid}.`,
    )
  }
  const missing = PLACEHOLDERS.find(
    (placeholder) => !value.includes(placeholder),
  )
  if (missing !== undefined) {
    throw new Error(
      `${name} is missing ${missing}; change ${name} to include both {did} and {cid}.`,
    )
  }
  if (!isAllowedUrl(sample)) {
    throw new Error(
      `${name} is not an allowed URL; change ${name} to an https:// URL (http:// only for localhost, 127.0.0.1 or [::1]).`,
    )
  }
  return value
}

const parseJsonObject = (raw: string): Record<string, unknown> => {
  const message =
    'VIEW_IMAGE_URLS must be a JSON object; change VIEW_IMAGE_URLS to {"avatar":"...","image":"..."}, or unset it to use the defaults.'
  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch (cause) {
    throw new Error(message, { cause })
  }
  if (!isObject(parsed)) throw new Error(message)
  return parsed
}

/** Parses VIEW_IMAGE_URLS, using the built-in defaults when it is unset or empty. */
export const loadViewImageUrls = (
  env: NodeJS.ProcessEnv,
): ViewImageUrlTemplates => {
  const raw = env.VIEW_IMAGE_URLS
  if (raw === undefined || raw === '') return DEFAULT_VIEW_IMAGE_URLS
  const parsed = parseJsonObject(raw)
  const unknownKey = Object.keys(parsed).find((key) => !TEMPLATE_KEYS.has(key))
  if (unknownKey !== undefined) {
    throw new Error(
      `VIEW_IMAGE_URLS contains unknown key ${JSON.stringify(unknownKey)}; change VIEW_IMAGE_URLS to contain only "avatar" and "image".`,
    )
  }
  return {
    avatar: parseTemplate(parsed.avatar, 'avatar'),
    image: parseTemplate(parsed.image, 'image'),
  }
}

// ':' stays readable and valid %XX escapes (as in a did:web port) are kept so a server decodes the exact DID.
const encodeDid = (did: DidString): string =>
  did.replace(/%(?![0-9A-Fa-f]{2})|[^A-Za-z0-9._:%-]/g, (char) =>
    encodeURIComponent(char),
  )

const externalImageUrl = (value: UriString): UriString | undefined =>
  URL.canParse(value) && new URL(value).protocol === 'https:'
    ? value
    : undefined

/**
 * Display URL for one validated image source: an https external URI as is, or
 * the template filled for a blob. Returns undefined when no safe URL exists.
 */
export const buildImageUrl = (
  template: string,
  ownerDid: DidString | undefined,
  source: ViewImageSource | undefined,
): UriString | undefined => {
  if (source === undefined) return undefined
  if (source.$type === uriSchema.$type) return externalImageUrl(source.uri)
  if (ownerDid === undefined) return undefined
  const blob =
    source.$type === smallBlobSchema.$type ? source.blob : source.image
  return validUri(
    template
      .replaceAll('{did}', encodeDid(ownerDid))
      .replaceAll('{cid}', '$type' in blob ? blob.ref.toString() : blob.cid),
  )
}
