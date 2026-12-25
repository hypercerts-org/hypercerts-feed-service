import { lexParse, type DidString } from '@atproto/lex'
import { describe, expect, it } from 'vitest'

import { loadConfig } from '../src/config.js'
import {
  buildImageUrl,
  DEFAULT_VIEW_IMAGE_URLS,
  loadViewImageUrls,
} from '../src/views/image-urls.js'
import type { ViewImageSource } from '../src/views/image-sources.js'

const validEnvironment = {
  DATABASE_URL: 'postgres://feed:secret@localhost:5432/indexer',
  SERVICE_DID: 'did:web:feed.example',
}
const actorDid = 'did:plc:ewvi7nxzyoun6zhxrhs64oiz' as DidString
const blobCid = 'bafkreiehxpuhtr5f6v4eu4byjo2j7kkrhjvd7psmfu4imnpdzb3bdqb7vy'
const templates = {
  avatar: 'https://cdn.example/avatar/{did}/{cid}',
  image: 'https://cdn.example/image/{did}/{cid}',
}
const smallImage = (): ViewImageSource =>
  lexParse<ViewImageSource>(
    JSON.stringify({
      $type: 'org.hypercerts.defs#smallImage',
      image: {
        $type: 'blob',
        ref: { $link: blobCid },
        mimeType: 'image/png',
        size: 128,
      },
    }),
    { strict: true },
  )

describe('loadViewImageUrls', () => {
  it('uses the built-in templates when unset or empty', () => {
    expect(loadViewImageUrls({})).toEqual(DEFAULT_VIEW_IMAGE_URLS)
    expect(loadViewImageUrls({ VIEW_IMAGE_URLS: '' })).toEqual(
      DEFAULT_VIEW_IMAGE_URLS,
    )
  })

  it('accepts a valid override with both templates', () => {
    expect(
      loadViewImageUrls({
        VIEW_IMAGE_URLS: JSON.stringify({
          avatar: 'http://localhost:8080/avatar/{did}/{cid}@jpeg',
          image: 'http://[::1]:8080/image/{cid}/{did}',
        }),
      }),
    ).toEqual({
      avatar: 'http://localhost:8080/avatar/{did}/{cid}@jpeg',
      image: 'http://[::1]:8080/image/{cid}/{did}',
    })
  })

  it('rejects malformed JSON, non-objects, unknown keys, and missing templates', () => {
    expect(() => loadViewImageUrls({ VIEW_IMAGE_URLS: '{' })).toThrow(
      'VIEW_IMAGE_URLS must be a JSON object',
    )
    expect(() => loadViewImageUrls({ VIEW_IMAGE_URLS: '[]' })).toThrow(
      'VIEW_IMAGE_URLS must be a JSON object',
    )
    expect(() =>
      loadViewImageUrls({
        VIEW_IMAGE_URLS: JSON.stringify({ ...templates, extra: 'x' }),
      }),
    ).toThrow('unknown key "extra"')
    expect(() =>
      loadViewImageUrls({
        VIEW_IMAGE_URLS: JSON.stringify({ avatar: templates.avatar }),
      }),
    ).toThrow('VIEW_IMAGE_URLS.image must be a non-empty URL string')
    expect(() =>
      loadViewImageUrls({
        VIEW_IMAGE_URLS: JSON.stringify({ image: templates.image }),
      }),
    ).toThrow('VIEW_IMAGE_URLS.avatar must be a non-empty URL string')
    expect(() =>
      loadViewImageUrls({
        VIEW_IMAGE_URLS: JSON.stringify({ ...templates, avatar: '' }),
      }),
    ).toThrow('VIEW_IMAGE_URLS.avatar must be a non-empty URL string')
  })

  it('rejects unknown or missing placeholders and unsafe URLs', () => {
    expect(() =>
      loadViewImageUrls({
        VIEW_IMAGE_URLS: JSON.stringify({
          ...templates,
          avatar: 'https://cdn.example/{did}/{cid}/{rkey}',
        }),
      }),
    ).toThrow('VIEW_IMAGE_URLS.avatar contains an unknown placeholder')
    expect(() =>
      loadViewImageUrls({
        VIEW_IMAGE_URLS: JSON.stringify({
          ...templates,
          image: 'https://cdn.example/{did}',
        }),
      }),
    ).toThrow('VIEW_IMAGE_URLS.image is missing {cid}')
    expect(() =>
      loadViewImageUrls({
        VIEW_IMAGE_URLS: JSON.stringify({
          ...templates,
          avatar: 'https://cdn.example/{cid}',
        }),
      }),
    ).toThrow('VIEW_IMAGE_URLS.avatar is missing {did}')
    for (const url of [
      'http://cdn.example/{did}/{cid}',
      'ftp://cdn.example/{did}/{cid}',
      'data:image/png;base64,{did}{cid}',
      'https://cdn.example/{did} {cid}',
    ]) {
      expect(() =>
        loadViewImageUrls({
          VIEW_IMAGE_URLS: JSON.stringify({ ...templates, image: url }),
        }),
      ).toThrow('VIEW_IMAGE_URLS.image is not an allowed URL')
    }
  })

  it('loads templates through loadConfig and fails startup on invalid values', () => {
    expect(
      loadConfig({
        ...validEnvironment,
        VIEW_IMAGE_URLS: JSON.stringify(templates),
      }).viewImageUrls,
    ).toEqual(templates)
    expect(loadConfig(validEnvironment).viewImageUrls).toEqual(
      DEFAULT_VIEW_IMAGE_URLS,
    )
    expect(() =>
      loadConfig({ ...validEnvironment, VIEW_IMAGE_URLS: 'not json' }),
    ).toThrow('VIEW_IMAGE_URLS must be a JSON object')
  })
})

describe('buildImageUrl', () => {
  it('fills blob templates with the owner DID and blob CID', () => {
    expect(buildImageUrl(templates.avatar, actorDid, smallImage())).toBe(
      `https://cdn.example/avatar/${actorDid}/${blobCid}`,
    )
    expect(
      buildImageUrl(
        templates.image,
        'did:web:example.com%3A8080',
        smallImage(),
      ),
    ).toBe(`https://cdn.example/image/did:web:example.com%3A8080/${blobCid}`)
    expect(
      buildImageUrl(templates.image, undefined, smallImage()),
    ).toBeUndefined()
  })

  it('returns https external URIs unchanged and omits other schemes', () => {
    for (const uri of [
      'https://example.com/a.png',
      'http://example.com/a.png',
      'data:image/png;base64,AA',
    ]) {
      const result = buildImageUrl(
        templates.image,
        actorDid,
        lexParse<ViewImageSource>(
          JSON.stringify({ $type: 'org.hypercerts.defs#uri', uri }),
          { strict: true },
        ),
      )
      expect(result).toBe(uri.startsWith('https:') ? uri : undefined)
    }
    expect(buildImageUrl(templates.image, actorDid, undefined)).toBeUndefined()
  })
})
