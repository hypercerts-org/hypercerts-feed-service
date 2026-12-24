import { Resolver, resolve4, resolveNs } from 'node:dns/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { discoverViewLexicons } from './view-lexicon-discovery.mjs'

/** Authority and PDS configuration for org.hypercerts.view.* publication. */
export const PUBLISH_TARGET = Object.freeze({
  authorityPrefix: 'org.hypercerts.view.',
  did: 'did:plc:s4puetfspot742ai7y4otuel',
  pds: 'https://lionsmane.us-east.host.bsky.network',
  collection: 'com.atproto.lexicon.schema',
  dnsName: '_lexicon.view.hypercerts.org',
  dnsZone: 'hypercerts.org',
  envName: 'HYPERCERTS_VIEW_LEXICON_APP_PASSWORD',
})

const REQUEST_TIMEOUT_MS = 30_000

const authorityFix = (target = PUBLISH_TARGET) =>
  `Add TXT record "${target.dnsName}" with value "did=${target.did}" in the Cloudflare ${target.dnsZone} zone, then verify with: dig +short TXT ${target.dnsName} @albert.ns.cloudflare.com`

const isPlainObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const compareJsonKeys = (left, right) => {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

const sortJsonValue = (value) => {
  if (Array.isArray(value)) {
    return value.map(sortJsonValue)
  }
  if (!isPlainObject(value)) {
    return value
  }
  return Object.fromEntries(
    Object.keys(value)
      .sort(compareJsonKeys)
      .map((key) => [key, sortJsonValue(value[key])]),
  )
}

/** Stable JSON used to compare Lexicon documents independent of key order. */
export const canonicalJson = (value) => JSON.stringify(sortJsonValue(value))

/** Collect the repo-owned org.hypercerts.view.* Lexicons to publish. */
export const collectOwnedLexicons = async (repositoryRoot) => {
  const { sharedViewLexicons, feedLexicons } =
    await discoverViewLexicons(repositoryRoot)
  const owned = [...sharedViewLexicons, ...feedLexicons]
    .map(({ id, path, document }) => ({ id, path, document }))
    .sort((left, right) => left.id.localeCompare(right.id))

  for (const lexicon of owned) {
    if (!lexicon.id.startsWith(PUBLISH_TARGET.authorityPrefix)) {
      throw new Error(
        `Lexicon ${lexicon.path} declares id ${JSON.stringify(lexicon.id)}, which is outside the publishable ${PUBLISH_TARGET.authorityPrefix}* namespace. Only org.hypercerts.view.* Lexicons belong to the views service publisher; remove the file or fix its id.`,
      )
    }
  }

  if (owned.length === 0) {
    throw new Error(
      `No ${PUBLISH_TARGET.authorityPrefix}* Lexicons were found under lexicons/org/hypercerts/view or views/*/lexicon.json; add the view Lexicons before publishing.`,
    )
  }

  return owned
}

const withoutType = (value) => {
  const copy = { ...value }
  delete copy.$type
  return copy
}

/** Compare local owned Lexicons with records already published on the PDS. */
export const diffLexicons = (owned, published) => {
  const create = []
  const update = []
  const unchanged = []
  const ownedIds = new Set()

  for (const lexicon of owned) {
    ownedIds.add(lexicon.id)
    const publishedLexicon = published.get(lexicon.id)
    if (publishedLexicon === undefined) {
      create.push({ ...lexicon, action: 'create', swapCid: null })
      continue
    }
    if (publishedLexicon.cid.length === 0) {
      throw new Error(
        `Published Lexicon record ${lexicon.id} has an empty CID; listRecords returned an invalid record. Re-run after the PDS returns a valid CID.`,
      )
    }
    const networkDocument = withoutType(publishedLexicon.value)
    if (canonicalJson(lexicon.document) === canonicalJson(networkDocument)) {
      unchanged.push(lexicon.id)
    } else {
      update.push({
        ...lexicon,
        action: 'update',
        swapCid: publishedLexicon.cid,
      })
    }
  }

  const networkOnly = [...published.entries()]
    .filter(
      ([id]) =>
        id.startsWith(PUBLISH_TARGET.authorityPrefix) && !ownedIds.has(id),
    )
    .map(([id, record]) => ({ id, cid: record.cid }))
    .sort((left, right) => left.id.localeCompare(right.id))

  return { create, update, unchanged, networkOnly }
}

/** Validate TXT answers returned by the zone's authoritative nameservers. */
export const validateAuthorityTxt = (records, target = PUBLISH_TARGET) => {
  const dids = records
    .map((chunks) => chunks.join('').trim())
    .filter((value) => value.startsWith('did='))

  if (dids.length === 0) {
    throw new Error(
      `Lexicon DNS is not ready: no did= TXT answer for ${target.dnsName} on the authoritative ${target.dnsZone} nameservers. ${authorityFix(target)}`,
    )
  }
  if (dids.length > 1) {
    throw new Error(
      `Lexicon DNS is ambiguous: ${target.dnsName} has ${dids.length} did= TXT answers (${dids.join(', ')}), expected exactly one did=${target.did}. Remove the extra TXT answers. ${authorityFix(target)}`,
    )
  }
  const actual = dids[0].slice('did='.length)
  if (actual !== target.did) {
    throw new Error(
      `Lexicon DNS points at the wrong authority: ${target.dnsName} has did=${actual}, expected did=${target.did}. ${authorityFix(target)}`,
    )
  }
}

/**
 * Resolve the zone's own nameservers and query them directly, avoiding the
 * negative cache that public resolvers keep for missing _lexicon TXT answers.
 */
export const lookupAuthoritativeTxt = async (name, zone) => {
  const nameservers = await resolveNs(zone)
  if (nameservers.length === 0) {
    throw new Error(
      `No authoritative nameservers were returned for ${zone}; cannot verify ${name}.`,
    )
  }
  const addresses = []
  for (const nameserver of nameservers) {
    try {
      addresses.push(...(await resolve4(nameserver)))
    } catch {
      // Ignore IPv6-only or currently unresolvable nameservers.
    }
  }
  if (addresses.length === 0) {
    throw new Error(
      `Unable to resolve an IPv4 address for any authoritative nameserver of ${zone} (${nameservers.join(', ')}); cannot verify ${name}.`,
    )
  }

  const resolver = new Resolver()
  resolver.setServers(addresses)
  try {
    return await resolver.resolveTxt(name)
  } catch (error) {
    if (error?.code === 'ENOTFOUND' || error?.code === 'ENODATA') {
      return []
    }
    throw new Error(
      `Unable to query TXT ${name} on the authoritative nameservers for ${zone}: ${error.message}`,
      { cause: error },
    )
  }
}

const assertAuthorityTxt = async ({ lookupTxt, target }) => {
  let records
  try {
    records = await lookupTxt(target.dnsName)
  } catch (error) {
    throw new Error(
      `Lexicon DNS preflight failed for ${target.dnsName}: ${error.message}. ${authorityFix(target)}`,
      { cause: error },
    )
  }
  validateAuthorityTxt(records, target)
}

const requestJson = async (fetchImpl, url, init, description) => {
  let response
  try {
    response = await fetchImpl(url, {
      ...init,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    throw new Error(
      `${description} could not reach ${url.origin}: ${error.message}`,
      {
        cause: error,
      },
    )
  }
  let body
  try {
    body = await response.json()
  } catch {
    body = undefined
  }
  if (!response.ok) {
    throw new Error(`${description} failed with HTTP ${response.status}.`)
  }
  if (!isPlainObject(body)) {
    throw new Error(`${description} returned a non-object JSON response.`)
  }
  return body
}

const xrpcUrl = (target, method, params) => {
  const url = new URL(`/xrpc/${method}`, target.pds)
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      url.searchParams.set(key, value)
    }
  }
  return url
}

/** Read the currently published com.atproto.lexicon.schema records. */
export const listPublishedLexicons = async ({
  target = PUBLISH_TARGET,
  fetchImpl = fetch,
} = {}) => {
  const published = new Map()
  let cursor
  do {
    const url = xrpcUrl(target, 'com.atproto.repo.listRecords', {
      repo: target.did,
      collection: target.collection,
      limit: '100',
      cursor,
    })
    const body = await requestJson(
      fetchImpl,
      url,
      { headers: { accept: 'application/json' } },
      `Listing published Lexicons from ${target.pds}`,
    )
    if (!Array.isArray(body.records)) {
      throw new TypeError(
        `Listing published Lexicons from ${target.pds} returned no records array.`,
      )
    }
    for (const record of body.records) {
      if (
        !isPlainObject(record) ||
        typeof record.uri !== 'string' ||
        typeof record.cid !== 'string' ||
        !isPlainObject(record.value)
      ) {
        throw new Error(
          `Published Lexicon listing from ${target.pds} contains a malformed record; retry when the PDS returns valid records.`,
        )
      }
      const marker = `/${target.collection}/`
      const index = record.uri.lastIndexOf(marker)
      if (index === -1) {
        throw new Error(
          `Published Lexicon record ${record.uri} is not in collection ${target.collection}.`,
        )
      }
      const id = record.uri.slice(index + marker.length)
      published.set(id, { cid: record.cid, value: record.value })
    }
    cursor =
      typeof body.cursor === 'string' && body.cursor.length > 0
        ? body.cursor
        : undefined
  } while (cursor !== undefined)

  return published
}

const createSession = async ({ target, fetchImpl, password }) => {
  const url = new URL('/xrpc/com.atproto.server.createSession', target.pds)
  const body = await requestJson(
    fetchImpl,
    url,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: target.did, password }),
    },
    `Creating an AT Protocol session for ${target.did}`,
  )
  if (typeof body.accessJwt !== 'string' || body.accessJwt.length === 0) {
    throw new Error(
      `Creating an AT Protocol session for ${target.did} returned no access token; check the ${target.envName} secret.`,
    )
  }
  return body.accessJwt
}

const getLatestCommit = async ({ target, fetchImpl }) => {
  const url = xrpcUrl(target, 'com.atproto.sync.getLatestCommit', {
    did: target.did,
  })
  const body = await requestJson(
    fetchImpl,
    url,
    { headers: { accept: 'application/json' } },
    `Reading the latest repo commit for ${target.did}`,
  )
  if (typeof body.cid !== 'string' || body.cid.length === 0) {
    throw new TypeError(
      `Reading the latest repo commit for ${target.did} returned no commit CID; retry when the PDS returns a valid commit.`,
    )
  }
  return body.cid
}

const applyLexiconWrites = async ({
  target,
  fetchImpl,
  accessJwt,
  changes,
  swapCommit,
}) => {
  const writes = changes.map((change) => ({
    $type:
      change.action === 'create'
        ? 'com.atproto.repo.applyWrites#create'
        : 'com.atproto.repo.applyWrites#update',
    collection: target.collection,
    rkey: change.id,
    value: { $type: target.collection, ...change.document },
  }))
  const url = new URL('/xrpc/com.atproto.repo.applyWrites', target.pds)
  await requestJson(
    fetchImpl,
    url,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessJwt}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        repo: target.did,
        writes,
        swapCommit,
      }),
    },
    `Publishing ${changes.length} ${target.authorityPrefix}* Lexicon record(s) to ${target.pds}`,
  )
}

const verifyPublishedLexicon = async ({ target, fetchImpl, change }) => {
  const url = xrpcUrl(target, 'com.atproto.repo.getRecord', {
    repo: target.did,
    collection: target.collection,
    rkey: change.id,
  })
  const body = await requestJson(
    fetchImpl,
    url,
    { headers: { accept: 'application/json' } },
    `Verifying ${change.id} on ${target.pds}`,
  )
  if (!isPlainObject(body.value)) {
    throw new Error(
      `Published ${change.id} verification failed: getRecord returned no value.`,
    )
  }
  if (body.value.$type !== target.collection) {
    throw new Error(
      `Published ${change.id} verification failed: record $type is ${JSON.stringify(body.value.$type)}, expected ${JSON.stringify(target.collection)}.`,
    )
  }
  if (
    canonicalJson(change.document) !== canonicalJson(withoutType(body.value))
  ) {
    throw new Error(
      `Published ${change.id} verification failed: the PDS record differs from ${change.path}. Re-run the publisher after checking for concurrent edits to ${change.id}.`,
    )
  }
}

const verifyOwnedLexicons = async ({ target, fetchImpl, owned }) => {
  for (const lexicon of owned) {
    await verifyPublishedLexicon({
      target,
      fetchImpl,
      change: lexicon,
    })
  }
}

const formatPlan = (plan) => {
  const lines = [`Lexicon publish plan (${PUBLISH_TARGET.authorityPrefix}*):`]
  for (const change of plan.create) {
    lines.push(`  create  ${change.id} (${change.path})`)
  }
  for (const change of plan.update) {
    lines.push(
      `  update  ${change.id} (${change.path}, swap ${change.swapCid})`,
    )
  }
  for (const id of plan.unchanged) {
    lines.push(`  unchanged ${id}`)
  }
  for (const stale of plan.networkOnly) {
    lines.push(
      `  network-only ${stale.id} (cid ${stale.cid}; never deleted automatically)`,
    )
  }
  return lines.join('\n')
}

/**
 * Plan (read-only) or publish the org.hypercerts.view.* Lexicons.
 *
 * publish exits without writing when nothing changed after verifying every
 * owned record with getRecord. When there are changes, it verifies the
 * authoritative DNS answer before authenticating, writes creates/updates in one
 * atomic applyWrites commit guarded by swapCommit, and verifies every owned
 * record with getRecord.
 */
export const runPublisher = async ({
  repositoryRoot,
  mode = 'publish',
  env = process.env,
  fetchImpl = fetch,
  lookupTxt,
  log = console.log,
}) => {
  if (mode !== 'plan' && mode !== 'publish') {
    throw new Error(
      `Unsupported publish mode ${JSON.stringify(mode)}; use "plan" or "publish".`,
    )
  }
  if (typeof lookupTxt !== 'function') {
    throw new TypeError(
      'Publisher requires a TXT lookup function; pass lookupAuthoritativeTxt bound to the zone.',
    )
  }

  const owned = await collectOwnedLexicons(repositoryRoot)
  const expectedCommit =
    mode === 'publish'
      ? await getLatestCommit({ target: PUBLISH_TARGET, fetchImpl })
      : undefined
  const published = await listPublishedLexicons({
    target: PUBLISH_TARGET,
    fetchImpl,
  })
  const plan = diffLexicons(owned, published)
  log(formatPlan(plan))

  const changes = [...plan.create, ...plan.update].sort((left, right) =>
    left.id.localeCompare(right.id),
  )
  if (changes.length === 0) {
    if (mode === 'publish') {
      await verifyOwnedLexicons({
        target: PUBLISH_TARGET,
        fetchImpl,
        owned,
      })
    }
    log(
      `No ${PUBLISH_TARGET.authorityPrefix}* Lexicon changes on the network; skipping DNS preflight and publish.`,
    )
    return plan
  }

  await assertAuthorityTxt({ lookupTxt, target: PUBLISH_TARGET })
  if (mode === 'plan') {
    log(
      `Plan only: ${changes.length} record(s) would be published to ${PUBLISH_TARGET.did}. Re-run with mode "publish" to write them.`,
    )
    return plan
  }

  const password = env[PUBLISH_TARGET.envName]
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error(
      `Missing ${PUBLISH_TARGET.envName}; nothing was published. Add the app password for ${PUBLISH_TARGET.did} as the ${PUBLISH_TARGET.envName} secret in the Release environment and re-run.`,
    )
  }

  const accessJwt = await createSession({
    target: PUBLISH_TARGET,
    fetchImpl,
    password,
  })
  if (expectedCommit === undefined) {
    throw new Error('Internal error: missing expected commit for publication.')
  }
  await applyLexiconWrites({
    target: PUBLISH_TARGET,
    fetchImpl,
    accessJwt,
    changes,
    swapCommit: expectedCommit,
  })
  await verifyOwnedLexicons({
    target: PUBLISH_TARGET,
    fetchImpl,
    owned,
  })
  log(
    `Published and verified ${changes.length} ${PUBLISH_TARGET.authorityPrefix}* Lexicon record(s) to ${PUBLISH_TARGET.did}.`,
  )
  return plan
}

const isEntrypoint = () => {
  const entry = process.argv[1]
  if (entry === undefined) return false
  return import.meta.url === pathToFileURL(entry).href
}

if (isEntrypoint()) {
  const mode = process.argv[2] ?? 'publish'
  const repositoryRoot = fileURLToPath(new URL('..', import.meta.url))
  try {
    await runPublisher({
      repositoryRoot,
      mode,
      env: process.env,
      fetchImpl: fetch,
      lookupTxt: (name) => lookupAuthoritativeTxt(name, PUBLISH_TARGET.dnsZone),
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const safeMessage = Array.from(message, (character) => {
      const code = character.codePointAt(0) ?? 0
      return code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029
        ? ' '
        : character
    }).join('')
    console.error(safeMessage)
    process.exitCode = 1
  }
}
