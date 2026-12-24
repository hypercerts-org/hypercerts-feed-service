import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  PUBLISH_TARGET,
  canonicalJson,
  collectOwnedLexicons,
  diffLexicons,
  runPublisher,
  validateAuthorityTxt,
  type FetchLike,
  type PublishedLexicon,
} from '../scripts/publish-lexicons.mjs'

type JsonObject = Record<string, unknown>

const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const parseObject = (source: string): JsonObject => {
  const value: unknown = JSON.parse(source)
  if (!isJsonObject(value)) throw new Error('Expected a JSON object')
  return value
}

const asJsonObject = (value: unknown): JsonObject => {
  if (!isJsonObject(value)) throw new Error('Expected a JSON object')
  return value
}

const writeJson = async (path: string, value: unknown): Promise<void> => {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`)
}

const viewLexicon = (id: string, description: string): JsonObject => ({
  lexicon: 1,
  id,
  description,
  defs: {},
})

const writeViewFolder = async (
  root: string,
  folder: string,
  lexiconId: string,
): Promise<void> => {
  const feedDirectory = join(root, 'views', folder)
  await mkdir(feedDirectory, { recursive: true })
  await writeFile(join(feedDirectory, 'config.ts'), 'export {}\n')
  await writeFile(join(feedDirectory, 'query.sql'), 'SELECT 1\n')
  await writeJson(
    join(feedDirectory, 'lexicon.json'),
    viewLexicon(lexiconId, `Feed params for ${folder}.`),
  )
}

const withFixture = async (
  action: (root: string, documents: Map<string, JsonObject>) => Promise<void>,
): Promise<void> => {
  const root = await mkdtemp(join(tmpdir(), 'publish-lexicons-'))
  try {
    const sharedId = 'org.hypercerts.view.defs'
    const feedId = 'org.hypercerts.view.certifiedNetwork'
    const sharedDocument = viewLexicon(sharedId, 'Shared view defs.')
    await writeJson(
      join(root, 'lexicons/org/hypercerts/view/defs.json'),
      sharedDocument,
    )
    await writeJson(
      join(root, 'lexicons/org/hypercerts/feed/defs.json'),
      viewLexicon('org.hypercerts.feed.defs', 'Legacy feed defs.'),
    )
    await writeViewFolder(root, 'certified-network', feedId)
    const documents = new Map<string, JsonObject>([
      [feedId, viewLexicon(feedId, 'Feed params for certified-network.')],
      [sharedId, sharedDocument],
    ])
    await action(root, documents)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

interface FakeRecord {
  readonly cid: string
  readonly value: JsonObject
}

interface RecordedRequest {
  readonly method: string
  readonly path: string
  readonly url: URL
  readonly authorization: string | null
  readonly body: JsonObject | undefined
}

const createFakePds = ({
  initial = {},
  ignoreWrites = false,
}: {
  initial?: Record<string, FakeRecord>
  ignoreWrites?: boolean
} = {}): {
  readonly state: Map<string, FakeRecord>
  readonly requests: RecordedRequest[]
  readonly fetchImpl: FetchLike
} => {
  const state = new Map<string, FakeRecord>(Object.entries(initial))
  const requests: RecordedRequest[] = []
  let commitCid = 'bafycommit'
  const jsonResponse = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })

  const fetchImpl: FetchLike = (input, init) => {
    const url = input instanceof URL ? input : new URL(input)
    const method = init?.method ?? 'GET'
    const headers = new Headers(init?.headers)
    let body: JsonObject | undefined
    if (typeof init?.body === 'string') {
      body = parseObject(init.body)
    }
    requests.push({
      method,
      path: url.pathname,
      url,
      authorization: headers.get('authorization'),
      body,
    })

    if (url.pathname === '/xrpc/com.atproto.sync.getLatestCommit') {
      return Promise.resolve(jsonResponse({ cid: commitCid, rev: '3jrev' }))
    }
    if (url.pathname === '/xrpc/com.atproto.repo.listRecords') {
      return Promise.resolve(
        jsonResponse({
          records: [...state.entries()].map(([id, record]) => ({
            uri: `at://${PUBLISH_TARGET.did}/${PUBLISH_TARGET.collection}/${id}`,
            cid: record.cid,
            value: record.value,
          })),
        }),
      )
    }
    if (url.pathname === '/xrpc/com.atproto.server.createSession') {
      return Promise.resolve(jsonResponse({ accessJwt: 'jwt-token' }))
    }
    if (url.pathname === '/xrpc/com.atproto.repo.applyWrites') {
      if (body === undefined) throw new Error('Expected applyWrites body')
      const writes = body.writes
      if (!Array.isArray(writes)) {
        throw new Error('Expected writes array in applyWrites body')
      }
      if (!ignoreWrites) {
        for (const write of writes) {
          if (!isJsonObject(write)) {
            throw new Error('Expected write object in applyWrites body')
          }
          const rkey = write.rkey
          const record = write.value
          if (typeof rkey !== 'string' || !isJsonObject(record)) {
            throw new Error('Expected rkey and value in applyWrites entry')
          }
          state.set(rkey, { cid: 'bafypublished', value: record })
        }
        commitCid = 'bafynext'
      }
      return Promise.resolve(
        jsonResponse({
          commit: { cid: commitCid, rev: '3jnext' },
          results: [],
        }),
      )
    }
    if (url.pathname === '/xrpc/com.atproto.repo.getRecord') {
      const rkey = url.searchParams.get('rkey')
      const record = rkey === null ? undefined : state.get(rkey)
      if (rkey === null || record === undefined) {
        return Promise.resolve(
          jsonResponse(
            { error: 'RecordNotFound', message: 'Could not locate record' },
            404,
          ),
        )
      }
      return Promise.resolve(
        jsonResponse({
          uri: `at://${PUBLISH_TARGET.did}/${PUBLISH_TARGET.collection}/${rkey}`,
          cid: record.cid,
          value: record.value,
        }),
      )
    }
    throw new Error(`Unexpected XRPC request ${method} ${url.pathname}`)
  }

  return { state, requests, fetchImpl }
}

const validTxt = (): Promise<string[][]> =>
  Promise.resolve([[`did=${PUBLISH_TARGET.did}`]])

const networkRecord = (
  document: JsonObject,
  cid = 'bafyexisting',
): PublishedLexicon => ({
  cid,
  value: { $type: 'com.atproto.lexicon.schema', ...document },
})

describe('view Lexicon publisher', () => {
  it('collects only the six org.hypercerts.view.* Lexicons in this repo', async () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const owned = await collectOwnedLexicons(root)

    expect(owned.map((lexicon) => lexicon.id)).toEqual([
      'org.hypercerts.view.certifiedNetwork',
      'org.hypercerts.view.defs',
      'org.hypercerts.view.describeViews',
      'org.hypercerts.view.followingActivity',
      'org.hypercerts.view.getFeed',
      'org.hypercerts.view.getFeedSkeleton',
    ])
  })

  it('ignores feed Lexicons and vendored external Lexicons', async () => {
    await withFixture(async (root) => {
      const owned = await collectOwnedLexicons(root)
      expect(owned.map((lexicon) => lexicon.id)).toEqual([
        'org.hypercerts.view.certifiedNetwork',
        'org.hypercerts.view.defs',
      ])
    })
  })

  it('canonicalizes key order but preserves array order', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, 4] } })).toBe(
      '{"a":{"c":[3,4],"d":2},"b":1}',
    )
    expect(canonicalJson({ a: [3, 4] })).not.toBe(canonicalJson({ a: [4, 3] }))
  })

  it('orders distinct Unicode JSON keys by code unit, not locale', () => {
    const composed = canonicalJson({ '\u00e9': 1, 'e\u0301': 2 })
    const decomposed = canonicalJson({ 'e\u0301': 2, '\u00e9': 1 })
    expect(composed).toBe(decomposed)
  })

  it('plans creates, updates, unchanged records, and reports network-only records', () => {
    const owned = [
      {
        id: 'org.hypercerts.view.defs',
        path: 'lexicons/org/hypercerts/view/defs.json',
        document: viewLexicon('org.hypercerts.view.defs', 'Changed'),
      },
      {
        id: 'org.hypercerts.view.getFeed',
        path: 'lexicons/org/hypercerts/view/getFeed.json',
        document: viewLexicon('org.hypercerts.view.getFeed', 'Same'),
      },
      {
        id: 'org.hypercerts.view.describeViews',
        path: 'lexicons/org/hypercerts/view/describeViews.json',
        document: viewLexicon('org.hypercerts.view.describeViews', 'New'),
      },
    ]
    const published = new Map<string, PublishedLexicon>([
      [
        'org.hypercerts.view.defs',
        networkRecord(
          viewLexicon('org.hypercerts.view.defs', 'Old'),
          'bafyold',
        ),
      ],
      [
        'org.hypercerts.view.getFeed',
        networkRecord(viewLexicon('org.hypercerts.view.getFeed', 'Same')),
      ],
      [
        'org.hypercerts.view.stale',
        networkRecord(viewLexicon('org.hypercerts.view.stale', 'Stale')),
      ],
      [
        'org.hypercerts.feed.defs',
        networkRecord(viewLexicon('org.hypercerts.feed.defs', 'External')),
      ],
    ])

    const plan = diffLexicons(owned, published)

    expect(plan.create.map((change) => change.id)).toEqual([
      'org.hypercerts.view.describeViews',
    ])
    expect(plan.create[0]?.swapCid).toBeNull()
    expect(plan.update.map((change) => change.id)).toEqual([
      'org.hypercerts.view.defs',
    ])
    expect(plan.update[0]?.swapCid).toBe('bafyold')
    expect(plan.unchanged).toEqual(['org.hypercerts.view.getFeed'])
    expect(plan.networkOnly).toEqual([
      { id: 'org.hypercerts.view.stale', cid: 'bafyexisting' },
    ])
  })

  it('validates a single matching authoritative TXT answer', () => {
    expect(() => {
      validateAuthorityTxt([[`did=${PUBLISH_TARGET.did}`]])
    }).not.toThrow()
    expect(() => {
      validateAuthorityTxt([['did=did:plc:', 's4puetfspot742ai7y4otuel']])
    }).not.toThrow()
  })

  it('reports missing, ambiguous, and wrong authoritative TXT answers', () => {
    expect(() => {
      validateAuthorityTxt([])
    }).toThrow(
      /Lexicon DNS is not ready: no did= TXT answer for _lexicon\.view\.hypercerts\.org.*Add TXT record "_lexicon\.view\.hypercerts\.org" with value "did=did:plc:s4puetfspot742ai7y4otuel" in the Cloudflare hypercerts\.org zone/,
    )
    expect(() => {
      validateAuthorityTxt([
        [`did=${PUBLISH_TARGET.did}`],
        ['did=did:plc:other'],
      ])
    }).toThrow(
      /Lexicon DNS is ambiguous: _lexicon\.view\.hypercerts\.org has 2 did= TXT answers/,
    )
    expect(() => {
      validateAuthorityTxt([['did=did:plc:other']])
    }).toThrow(
      /Lexicon DNS points at the wrong authority: _lexicon\.view\.hypercerts\.org has did=did:plc:other, expected did=did:plc:s4puetfspot742ai7y4otuel/,
    )
  })

  it('skips DNS preflight and publishing when nothing changed', async () => {
    await withFixture(async (root, documents) => {
      const initial: Record<string, FakeRecord> = {}
      for (const [id, document] of documents) {
        initial[id] = { cid: `bafy${id}`, value: networkRecord(document).value }
      }
      const fake = createFakePds({ initial })
      const logLines: string[] = []
      let lookupCalls = 0

      const plan = await runPublisher({
        repositoryRoot: root,
        mode: 'publish',
        env: {},
        fetchImpl: fake.fetchImpl,
        lookupTxt: () => {
          lookupCalls += 1
          return validTxt()
        },
        log: (line) => logLines.push(line),
      })

      expect(plan.create).toEqual([])
      expect(plan.update).toEqual([])
      expect(lookupCalls).toBe(0)
      expect(fake.requests.map((request) => request.path)).toEqual([
        '/xrpc/com.atproto.sync.getLatestCommit',
        '/xrpc/com.atproto.repo.listRecords',
        '/xrpc/com.atproto.repo.getRecord',
        '/xrpc/com.atproto.repo.getRecord',
      ])
      expect(
        fake.requests.filter(
          (request) =>
            request.path === '/xrpc/com.atproto.server.createSession' ||
            request.path === '/xrpc/com.atproto.repo.applyWrites',
        ),
      ).toEqual([])
      expect(logLines.at(-1)).toContain(
        `No ${PUBLISH_TARGET.authorityPrefix}* Lexicon changes`,
      )
    })
  })

  it('verifies all owned records on a no-op publish rerun', async () => {
    await withFixture(async (root, documents) => {
      const initial: Record<string, FakeRecord> = {}
      for (const [id, document] of documents) {
        // Listing comparison strips $type, but getRecord verification must
        // still catch a missing type on a rerun.
        initial[id] = { cid: `bafy${id}`, value: document }
      }
      const fake = createFakePds({ initial })
      let lookupCalls = 0

      await expect(
        runPublisher({
          repositoryRoot: root,
          mode: 'publish',
          env: {},
          fetchImpl: fake.fetchImpl,
          lookupTxt: () => {
            lookupCalls += 1
            return validTxt()
          },
          log: () => undefined,
        }),
      ).rejects.toThrow(
        /Published org\.hypercerts\.view\.certifiedNetwork verification failed: record \$type is undefined/,
      )
      expect(lookupCalls).toBe(0)
    })
  })

  it('fails the DNS preflight before authenticating or writing', async () => {
    await withFixture(async (root) => {
      const fake = createFakePds()

      await expect(
        runPublisher({
          repositoryRoot: root,
          mode: 'publish',
          env: { [PUBLISH_TARGET.envName]: 'app-password' },
          fetchImpl: fake.fetchImpl,
          lookupTxt: () => Promise.resolve([]),
          log: () => undefined,
        }),
      ).rejects.toThrow(
        /Lexicon DNS is not ready: no did= TXT answer for _lexicon\.view\.hypercerts\.org/,
      )

      expect(fake.requests.map((request) => request.path)).toEqual([
        '/xrpc/com.atproto.sync.getLatestCommit',
        '/xrpc/com.atproto.repo.listRecords',
      ])
    })
  })

  it('requires the app-password secret before writing when there are changes', async () => {
    await withFixture(async (root) => {
      const fake = createFakePds()

      await expect(
        runPublisher({
          repositoryRoot: root,
          mode: 'publish',
          env: {},
          fetchImpl: fake.fetchImpl,
          lookupTxt: validTxt,
          log: () => undefined,
        }),
      ).rejects.toThrow(
        /Missing HYPERCERTS_VIEW_LEXICON_APP_PASSWORD; nothing was published/,
      )
      expect(fake.requests.map((request) => request.path)).toEqual([
        '/xrpc/com.atproto.sync.getLatestCommit',
        '/xrpc/com.atproto.repo.listRecords',
      ])
    })
  })

  it('creates, authenticates, publishes, and verifies changed Lexicons', async () => {
    await withFixture(async (root) => {
      const fake = createFakePds()
      const logLines: string[] = []

      const plan = await runPublisher({
        repositoryRoot: root,
        mode: 'publish',
        env: { [PUBLISH_TARGET.envName]: 'app-password' },
        fetchImpl: fake.fetchImpl,
        lookupTxt: validTxt,
        log: (line) => logLines.push(line),
      })

      expect(plan.create.map((change) => change.id)).toEqual([
        'org.hypercerts.view.certifiedNetwork',
        'org.hypercerts.view.defs',
      ])
      const sessionRequest = fake.requests.find(
        (request) => request.path === '/xrpc/com.atproto.server.createSession',
      )
      expect(sessionRequest?.body).toEqual({
        identifier: PUBLISH_TARGET.did,
        password: 'app-password',
      })
      const batches = fake.requests.filter(
        (request) => request.path === '/xrpc/com.atproto.repo.applyWrites',
      )
      expect(batches).toHaveLength(1)
      const batch = batches[0]
      expect(batch?.authorization).toBe('Bearer jwt-token')
      expect(batch?.body).toMatchObject({
        repo: PUBLISH_TARGET.did,
        swapCommit: 'bafycommit',
      })
      const writes = batch?.body?.writes
      if (!Array.isArray(writes)) throw new Error('Expected writes array')
      const writeObjects = writes.map((write) => asJsonObject(write))
      expect(writeObjects).toHaveLength(2)
      for (const write of writeObjects) {
        expect(write).toMatchObject({
          $type: 'com.atproto.repo.applyWrites#create',
          collection: 'com.atproto.lexicon.schema',
        })
        expect(write).not.toHaveProperty('swapRecord')
        expect(write.value).toMatchObject({
          $type: 'com.atproto.lexicon.schema',
          lexicon: 1,
        })
      }
      expect(writeObjects.map((write) => write.rkey)).toEqual([
        'org.hypercerts.view.certifiedNetwork',
        'org.hypercerts.view.defs',
      ])
      expect(
        fake.requests.filter(
          (request) => request.path === '/xrpc/com.atproto.repo.getRecord',
        ),
      ).toHaveLength(2)
      expect(logLines.at(-1)).toBe(
        `Published and verified 2 ${PUBLISH_TARGET.authorityPrefix}* Lexicon record(s) to ${PUBLISH_TARGET.did}.`,
      )
    })
  })

  it('updates changed Lexicons in one swapCommit batch and verifies all records', async () => {
    await withFixture(async (root, documents) => {
      const sharedDocument = documents.get('org.hypercerts.view.defs')
      if (sharedDocument === undefined) throw new Error('Missing fixture')
      const feedId = 'org.hypercerts.view.certifiedNetwork'
      const feedDocument = documents.get(feedId)
      if (feedDocument === undefined) throw new Error('Missing fixture')
      const fake = createFakePds({
        initial: {
          [feedId]: {
            cid: 'bafyfeed',
            value: networkRecord(feedDocument).value,
          },
          'org.hypercerts.view.defs': {
            cid: 'bafyold',
            value: networkRecord(
              viewLexicon('org.hypercerts.view.defs', 'Outdated'),
            ).value,
          },
        },
      })

      await runPublisher({
        repositoryRoot: root,
        mode: 'publish',
        env: { [PUBLISH_TARGET.envName]: 'app-password' },
        fetchImpl: fake.fetchImpl,
        lookupTxt: validTxt,
        log: () => undefined,
      })

      const batches = fake.requests.filter(
        (request) => request.path === '/xrpc/com.atproto.repo.applyWrites',
      )
      expect(batches).toHaveLength(1)
      expect(batches[0]?.body?.swapCommit).toBe('bafycommit')
      const writes = batches[0]?.body?.writes
      if (!Array.isArray(writes)) throw new Error('Expected writes array')
      const writeObjects = writes.map((write) => asJsonObject(write))
      expect(writeObjects).toHaveLength(1)
      expect(writeObjects[0]).toMatchObject({
        $type: 'com.atproto.repo.applyWrites#update',
        collection: 'com.atproto.lexicon.schema',
        rkey: 'org.hypercerts.view.defs',
        value: {
          $type: 'com.atproto.lexicon.schema',
          description: 'Shared view defs.',
        },
      })
      expect(
        fake.requests.filter(
          (request) => request.path === '/xrpc/com.atproto.repo.getRecord',
        ),
      ).toHaveLength(2)
    })
  })

  it('fails verification when the read-back record differs', async () => {
    await withFixture(async (root, documents) => {
      const initial: Record<string, FakeRecord> = {}
      for (const [id, document] of documents) {
        initial[id] = {
          cid: `bafy${id}`,
          value: networkRecord({ ...document, description: 'Outdated' }).value,
        }
      }
      const fake = createFakePds({ initial, ignoreWrites: true })

      await expect(
        runPublisher({
          repositoryRoot: root,
          mode: 'publish',
          env: { [PUBLISH_TARGET.envName]: 'app-password' },
          fetchImpl: fake.fetchImpl,
          lookupTxt: validTxt,
          log: () => undefined,
        }),
      ).rejects.toThrow(
        /Published org\.hypercerts\.view\.certifiedNetwork verification failed/,
      )
    })
  })

  it('plans without writing when run in plan mode', async () => {
    await withFixture(async (root) => {
      const fake = createFakePds()

      const plan = await runPublisher({
        repositoryRoot: root,
        mode: 'plan',
        env: {},
        fetchImpl: fake.fetchImpl,
        lookupTxt: validTxt,
        log: () => undefined,
      })

      expect(plan.create).toHaveLength(2)
      expect(
        fake.requests.filter((request) => request.method !== 'GET'),
      ).toEqual([])
    })
  })
})
