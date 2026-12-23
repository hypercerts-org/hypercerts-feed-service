import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { jsonToLex } from '@atproto/lex'
import { Pool } from 'pg'

const databaseUrl = process.env.SMOKE_DATABASE_URL ?? process.env.DATABASE_URL
if (databaseUrl === undefined || databaseUrl === '') {
  throw new Error(
    'SMOKE_DATABASE_URL or DATABASE_URL is required; point it at an empty disposable PostgreSQL 16+ database.',
  )
}

const repositoryRoot = fileURLToPath(new URL('..', import.meta.url))
const suffix = randomBytes(4).toString('hex')
const viewer = `did:web:smoke-viewer-${suffix}.example`
const author = `did:web:smoke-author-${suffix}.example`
const cid = 'bafyreia3tbsfxe3cc75xrxyyn6qc42oupi73fxiox76prlyi5bpx7hr72u'
const blobCid = 'bafkreiehxpuhtr5f6v4eu4byjo2j7kkrhjvd7psmfu4imnpdzb3bdqb7vy'
const certifiedParamsType = 'org.hypercerts.view.certifiedNetwork#networkParams'
const followingParamsType =
  'org.hypercerts.view.followingActivity#followingParams'

const log = (line = '') => {
  process.stdout.write(`${line}\n`)
}

const redactedDatabaseUrl = (() => {
  try {
    const parsed = new URL(databaseUrl)
    if (parsed.password !== '') parsed.password = '***'
    return parsed.toString()
  } catch {
    return '<unparseable database URL>'
  }
})()

const fail = (message) => {
  throw new Error(`Smoke check failed: ${message}`)
}

const assert = (condition, message) => {
  if (!condition) fail(message)
}

const seedRecord = async (
  pool,
  seededUris,
  actor,
  collection,
  rkey,
  body,
  createdAt = '2024-07-21T10:00:00Z',
) => {
  const uri = `at://${actor}/${collection}/${rkey}`
  const record = JSON.stringify({
    $type: collection,
    createdAt,
    ...body,
  })
  await pool.query(
    `INSERT INTO happyview_records (
       uri, did, collection, rkey, record, cid, indexed_at, created_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      uri,
      actor,
      collection,
      rkey,
      record,
      cid,
      createdAt,
      '2024-07-21 10:00:00+00',
    ],
  )
  seededUris.push(uri)
  return uri
}

const seedDatabase = async (pool) => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS happyview_records (
      uri text PRIMARY KEY NOT NULL,
      did text NOT NULL,
      collection text NOT NULL,
      rkey text NOT NULL,
      record text NOT NULL,
      cid text NOT NULL,
      indexed_at text,
      created_at text NOT NULL
    );
    CREATE TABLE IF NOT EXISTS happyview_labels (
      src text NOT NULL,
      uri text NOT NULL,
      val text NOT NULL,
      cts text NOT NULL,
      exp text,
      PRIMARY KEY (src, uri, val)
    );
  `)

  const seededUris = []
  await seedRecord(
    pool,
    seededUris,
    viewer,
    'app.certified.graph.follow',
    `follow-${suffix}`,
    { subject: author },
  )
  await seedRecord(
    pool,
    seededUris,
    author,
    'app.certified.actor.profile',
    'self',
    {
      displayName: 'Smoke Author',
      avatar: {
        $type: 'org.hypercerts.defs#uri',
        uri: 'https://example.com/avatar.png',
      },
    },
  )
  await seedRecord(
    pool,
    seededUris,
    author,
    'app.certified.actor.organization',
    'self',
    { legalName: 'Smoke Org' },
  )
  const activity = await seedRecord(
    pool,
    seededUris,
    author,
    'org.hypercerts.claim.activity',
    `activity-${suffix}`,
    {
      title: 'Smoke activity',
      shortDescription: 'Smoke activity description',
      image: {
        $type: 'org.hypercerts.defs#smallImage',
        image: {
          $type: 'blob',
          ref: { $link: blobCid },
          mimeType: 'image/png',
          size: 128,
        },
      },
      startDate: '2024-07-01T00:00:00Z',
      endDate: '2024-07-31T00:00:00Z',
      locations: [
        { uri: `at://${author}/app.certified.location/1`, cid },
        { uri: `at://${author}/app.certified.location/2`, cid },
      ],
    },
    '2024-07-21T10:00:00Z',
  )
  const collection = await seedRecord(
    pool,
    seededUris,
    author,
    'org.hypercerts.collection',
    `collection-${suffix}`,
    {
      type: 'project',
      title: 'Smoke project collection',
      shortDescription: 'Smoke collection description',
      avatar: {
        $type: 'org.hypercerts.defs#uri',
        uri: 'https://example.com/collection.png',
      },
      items: [
        { itemIdentifier: { uri: activity, cid } },
        { itemIdentifier: { uri: activity, cid } },
      ],
    },
    '2024-07-21T09:00:00Z',
  )
  await seedRecord(
    pool,
    seededUris,
    author,
    'org.hypercerts.context.attachment',
    `update-${suffix}`,
    {
      contentType: 'update',
      title: 'Smoke update',
      shortDescription: 'Smoke update description',
      content: [
        {
          $type: 'org.hypercerts.defs#uri',
          uri: 'https://example.com/report.png',
        },
      ],
      subjects: [{ uri: activity, cid }],
      secretField: 'must-not-leak',
    },
    '2024-07-21T08:00:00Z',
  )
  return { activity, collection, seededUris }
}

const reservePort = async () => {
  const server = createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  await new Promise((resolve, reject) => {
    server.close((error) => {
      if (error !== undefined) reject(error)
      else resolve()
    })
  })
  if (address === null || typeof address === 'string') {
    throw new Error('Could not reserve a local TCP port for the smoke server.')
  }
  return address.port
}

const startServer = async (port) => {
  const child = spawn(
    process.execPath,
    [join(repositoryRoot, 'dist/src/server.js')],
    {
      cwd: repositoryRoot,
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl,
        SERVICE_DID: 'did:web:feed.example',
        HOST: '127.0.0.1',
        PORT: String(port),
        LOG_LEVEL: 'warn',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  let output = ''
  child.stdout.on('data', (chunk) => {
    output += String(chunk)
  })
  child.stderr.on('data', (chunk) => {
    output += String(chunk)
  })
  const baseUrl = `http://127.0.0.1:${String(port)}`
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `View smoke server exited with code ${String(child.exitCode)} before becoming healthy:\n${output}`,
      )
    }
    try {
      const response = await fetch(`${baseUrl}/health`)
      if (response.status === 200)
        return { child, baseUrl, output: () => output }
    } catch {
      // Server is still starting; retry until the deadline.
    }
    await delay(100)
  }
  child.kill('SIGKILL')
  throw new Error(`View smoke server did not become healthy:\n${output}`)
}

const stopServer = async (child) => {
  if (child.exitCode !== null) return
  const exited = new Promise((resolve) => {
    child.once('exit', resolve)
  })
  child.kill('SIGTERM')
  const timeout = delay(5_000).then(() => 'timeout')
  if ((await Promise.race([exited, timeout])) === 'timeout') {
    child.kill('SIGKILL')
    await exited
  }
}

const callHttp = async (baseUrl, label, method, path, body, headers = {}) => {
  log(`--- ${label}`)
  log(`${method} ${path}`)
  if (body !== undefined) {
    log(`request: ${JSON.stringify(body)}`)
  }
  if (Object.keys(headers).length > 0) {
    log(`headers: ${JSON.stringify(Object.keys(headers))}`)
  }
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await response.text()
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = text
  }
  log(`status: ${String(response.status)}`)
  log(`response: ${JSON.stringify(parsed, null, 2)}`)
  return { status: response.status, body: parsed }
}

const loadSchema = async (relativePath) => {
  const module = await import(
    pathToFileURL(join(repositoryRoot, relativePath)).href
  )
  return module.$output.schema
}

const validateBody = (schema, label, body) => {
  try {
    schema.parse(jsonToLex(body))
    log(`validated ${label} against generated output schema`)
  } catch (cause) {
    fail(`${label} failed generated output validation: ${String(cause)}`)
  }
}

const assertDescribeViews = async (baseUrl, describeSchema) => {
  const describe = await callHttp(
    baseUrl,
    'describeViews public',
    'GET',
    '/xrpc/org.hypercerts.view.describeViews',
  )
  assert(describe.status === 200, 'describeViews must return 200')
  validateBody(describeSchema, 'describeViews', describe.body)
  assert(
    Array.isArray(describe.body.views) &&
      describe.body.views.map((view) => view.id).join(',') ===
        'certified-network,following-activity',
    'describeViews must list certified-network then following-activity',
  )
  const certifiedInfo = describe.body.views[0]
  const followingInfo = describe.body.views[1]
  assert(
    certifiedInfo.paramsType === certifiedParamsType,
    'certified-network paramsType must match',
  )
  assert(
    JSON.stringify(certifiedInfo.params.map((param) => param.name)) ===
      JSON.stringify(['kinds', 'trustedEvaluators', 'organizationQuality']),
    'certified-network params must match the expected declarations',
  )
  assert(
    JSON.stringify(certifiedInfo.recordTypes) ===
      JSON.stringify([
        'org.hypercerts.view.defs#recordViewBasic',
        'org.hypercerts.view.defs#activityRecordView',
        'org.hypercerts.view.defs#collectionRecordView',
        'org.hypercerts.view.defs#updateRecordView',
      ]),
    'certified-network recordTypes must match the configured stored record views',
  )
  assert(
    followingInfo.paramsType === followingParamsType,
    'following-activity paramsType must match',
  )
  assert(
    JSON.stringify(followingInfo.params.map((param) => param.name)) ===
      JSON.stringify(['kinds', 'actorDid']),
    'following-activity params must match the expected declarations',
  )
  assert(
    JSON.stringify(followingInfo.recordTypes) ===
      JSON.stringify([
        'org.hypercerts.view.defs#recordViewBasic',
        'org.hypercerts.view.defs#updateRecordView',
        'org.hypercerts.view.defs#engagementView',
      ]),
    'following-activity recordTypes must match its configured shared and custom record views',
  )
  assert(
    certifiedInfo.requiresViewer === true &&
      followingInfo.requiresViewer === true,
    'both registered feeds must require a viewer',
  )
}

const assertSkeletonPages = async (baseUrl, skeletonSchema, request) => {
  const skeletonPage1 = await callHttp(
    baseUrl,
    'getFeedSkeleton certified page 1',
    'POST',
    '/xrpc/org.hypercerts.view.getFeedSkeleton',
    request,
  )
  assert(skeletonPage1.status === 200, 'skeleton page 1 must return 200')
  validateBody(skeletonSchema, 'getFeedSkeleton page 1', skeletonPage1.body)
  assert(
    Array.isArray(skeletonPage1.body.feed) &&
      skeletonPage1.body.feed.length === 2,
    'skeleton page 1 must return two rows for limit 2',
  )
  assert(
    !('actors' in skeletonPage1.body) && !('records' in skeletonPage1.body),
    'skeleton response must not include actors or records',
  )
  assert(
    skeletonPage1.body.feed.every(
      (row) =>
        row.$type === 'org.hypercerts.view.defs#itemView' &&
        typeof row.uri === 'string' &&
        typeof row.sortAt === 'string' &&
        row.actor?.$type === 'org.hypercerts.view.defs#accountRef',
    ),
    'skeleton rows must be itemView refs with actor accountRef',
  )
  assert(
    typeof skeletonPage1.body.cursor === 'string',
    'skeleton page 1 must return a cursor',
  )
  const skeletonPage2 = await callHttp(
    baseUrl,
    'getFeedSkeleton certified page 2',
    'POST',
    '/xrpc/org.hypercerts.view.getFeedSkeleton',
    { ...request, cursor: skeletonPage1.body.cursor },
  )
  assert(skeletonPage2.status === 200, 'skeleton page 2 must return 200')
  validateBody(skeletonSchema, 'getFeedSkeleton page 2', skeletonPage2.body)
  assert(
    Array.isArray(skeletonPage2.body.feed) &&
      skeletonPage2.body.feed.length === 1,
    'skeleton page 2 must return the remaining row',
  )
  assert(
    skeletonPage2.body.cursor === undefined,
    'skeleton page 2 must omit the cursor at end of stream',
  )
  return skeletonPage1
}

const assertHydratedFeedPage1 = async (
  baseUrl,
  feedSchema,
  skeletonPage1,
  request,
) => {
  const feedPage1 = await callHttp(
    baseUrl,
    'getFeed certified page 1',
    'POST',
    '/xrpc/org.hypercerts.view.getFeed',
    request,
  )
  assert(feedPage1.status === 200, 'hydrated page 1 must return 200')
  validateBody(feedSchema, 'getFeed page 1', feedPage1.body)
  assert(
    feedPage1.body.feed.map((row) => row.uri).join(',') ===
      skeletonPage1.body.feed.map((row) => row.uri).join(','),
    'hydrated page 1 rows must match skeleton rows',
  )
  assert(
    Array.isArray(feedPage1.body.actors) && feedPage1.body.actors.length >= 1,
    'hydrated page 1 must include actors',
  )
  assert(
    Array.isArray(feedPage1.body.records) && feedPage1.body.records.length >= 2,
    'hydrated page 1 must include records',
  )
  assert(
    typeof feedPage1.body.cursor === 'string',
    'hydrated page 1 must return a cursor',
  )
  const feedActor = feedPage1.body.actors.find((actor) => actor.did === author)
  assert(
    feedActor?.displayName === 'Smoke Author' &&
      feedActor?.avatar === 'https://example.com/avatar.png' &&
      feedActor?.isOrganization === true,
    'hydrated page 1 must include the author actor view',
  )
  const page1Types = new Set(
    feedPage1.body.records.map((record) => record.$type),
  )
  assert(
    page1Types.has('org.hypercerts.view.defs#activityRecordView') &&
      page1Types.has('org.hypercerts.view.defs#collectionRecordView'),
    'hydrated page 1 must include activityRecordView and collectionRecordView',
  )
  const activityRecordView = feedPage1.body.records.find(
    (record) => record.$type === 'org.hypercerts.view.defs#activityRecordView',
  )
  assert(
    activityRecordView?.title === 'Smoke activity' &&
      activityRecordView?.locationCount === 2 &&
      activityRecordView?.image?.$type === 'org.hypercerts.defs#smallImage',
    'activityRecordView must include title, locationCount, and smallImage',
  )
  const collectionRecordView = feedPage1.body.records.find(
    (record) =>
      record.$type === 'org.hypercerts.view.defs#collectionRecordView',
  )
  assert(
    collectionRecordView?.title === 'Smoke project collection' &&
      collectionRecordView?.collectionType === 'project' &&
      collectionRecordView?.itemCount === 2,
    'collectionRecordView must include title, collectionType, and itemCount',
  )
  assert(
    !JSON.stringify(feedPage1.body).includes('secretField') &&
      !JSON.stringify(feedPage1.body).includes('must-not-leak'),
    'hydrated response must not expose raw record JSON',
  )
  return feedPage1
}

const assertHydratedFeedPage2 = async (
  baseUrl,
  feedSchema,
  request,
  feedPage1,
) => {
  const feedPage2 = await callHttp(
    baseUrl,
    'getFeed certified page 2',
    'POST',
    '/xrpc/org.hypercerts.view.getFeed',
    { ...request, cursor: feedPage1.body.cursor },
  )
  assert(feedPage2.status === 200, 'hydrated page 2 must return 200')
  validateBody(feedSchema, 'getFeed page 2', feedPage2.body)
  assert(
    feedPage2.body.feed.length === 1 &&
      feedPage2.body.feed[0].kind === 'update',
    'hydrated page 2 must return the update row',
  )
  const updateRecordView = feedPage2.body.records.find(
    (record) => record.$type === 'org.hypercerts.view.defs#updateRecordView',
  )
  assert(
    updateRecordView?.title === 'Smoke update' &&
      updateRecordView?.target?.uri ===
        `at://${author}/org.hypercerts.claim.activity/activity-${suffix}`,
    'updateRecordView must include title and target strongRef',
  )
}

const assertFollowingActivityFeed = async (
  baseUrl,
  feedSchema,
  followingParams,
) => {
  const following = await callHttp(
    baseUrl,
    'getFeed following-activity basic',
    'POST',
    '/xrpc/org.hypercerts.view.getFeed',
    {
      feedId: 'following-activity',
      viewerDid: viewer,
      params: followingParams,
    },
  )
  assert(following.status === 200, 'following-activity getFeed must return 200')
  validateBody(feedSchema, 'getFeed following-activity', following.body)
  assert(
    following.body.feed.length === 1 &&
      following.body.feed[0].kind === 'update',
    'following-activity must return the seeded update row',
  )
  assert(
    following.body.records.some(
      (record) =>
        record.$type === 'org.hypercerts.view.defs#updateRecordView' &&
        record.title === 'Smoke update',
    ),
    'following-activity must hydrate the updateRecordView',
  )
}

const assertErrorResponses = async (
  baseUrl,
  request,
  certifiedParams,
  followingParams,
  skeletonPage1,
) => {
  for (const feedId of [
    'hypercerts',
    'maearth',
    'certified.network',
    'maearth.following',
  ]) {
    const retiredId = await callHttp(
      baseUrl,
      `error retired feedId ${feedId}`,
      'POST',
      '/xrpc/org.hypercerts.view.getFeedSkeleton',
      {
        feedId,
        viewerDid: viewer,
        params: certifiedParams,
      },
    )
    assert(
      retiredId.status === 400 && retiredId.body.error === 'UnsupportedFeed',
      `retired feedId ${feedId} must return 400 UnsupportedFeed`,
    )
  }

  const missingViewer = await callHttp(
    baseUrl,
    'error missing viewerDid',
    'POST',
    '/xrpc/org.hypercerts.view.getFeedSkeleton',
    { feedId: 'certified-network', params: certifiedParams },
  )
  assert(
    missingViewer.status === 400 &&
      missingViewer.body.error === 'InvalidRequest' &&
      String(missingViewer.body.message).includes('viewerDid'),
    'missing viewerDid must return 400 InvalidRequest naming viewerDid',
  )

  const wrongParams = await callHttp(
    baseUrl,
    'error wrong params $type',
    'POST',
    '/xrpc/org.hypercerts.view.getFeedSkeleton',
    {
      feedId: 'certified-network',
      viewerDid: viewer,
      params: { $type: followingParamsType },
    },
  )
  assert(
    wrongParams.status === 400 &&
      wrongParams.body.error === 'InvalidRequest' &&
      String(wrongParams.body.message).includes('$type'),
    'wrong params $type must return 400 InvalidRequest',
  )

  const malformedBearer = await callHttp(
    baseUrl,
    'error malformed bearer',
    'POST',
    '/xrpc/org.hypercerts.view.getFeed',
    request,
    { authorization: 'Bearer not-a-jwt' },
  )
  assert(
    malformedBearer.status === 401 &&
      malformedBearer.body.error === 'AuthenticationRequired',
    'malformed bearer must return 401 AuthenticationRequired',
  )

  const malformedCursor = await callHttp(
    baseUrl,
    'error malformed cursor',
    'POST',
    '/xrpc/org.hypercerts.view.getFeedSkeleton',
    {
      ...request,
      cursor: 'not base64url!',
    },
  )
  assert(
    malformedCursor.status === 400 &&
      malformedCursor.body.error === 'InvalidCursor',
    'malformed cursor must return 400 InvalidCursor',
  )

  const otherFeedCursor = await callHttp(
    baseUrl,
    'error other-feed cursor',
    'POST',
    '/xrpc/org.hypercerts.view.getFeedSkeleton',
    {
      feedId: 'following-activity',
      viewerDid: viewer,
      params: followingParams,
      cursor: skeletonPage1.body.cursor,
    },
  )
  assert(
    otherFeedCursor.status === 400 &&
      otherFeedCursor.body.error === 'InvalidCursor',
    'other-feed cursor must return 400 InvalidCursor',
  )
}

const main = async () => {
  log('Views sandbox smoke')
  log(`database: ${redactedDatabaseUrl}`)
  log(`viewer: ${viewer}`)
  log(`author: ${author}`)

  const pool = new Pool({ connectionString: databaseUrl, max: 1 })
  let server
  let seededUris = []
  try {
    seededUris = (await seedDatabase(pool)).seededUris
    log('seeded disposable HappyView schema and synthetic records')

    const port = await reservePort()
    server = await startServer(port)
    log(`server healthy at ${server.baseUrl}`)

    const skeletonSchema = await loadSchema(
      './dist/src/lexicons/org/hypercerts/view/getFeedSkeleton.js',
    )
    const feedSchema = await loadSchema(
      './dist/src/lexicons/org/hypercerts/view/getFeed.js',
    )
    const describeSchema = await loadSchema(
      './dist/src/lexicons/org/hypercerts/view/describeViews.js',
    )

    await assertDescribeViews(server.baseUrl, describeSchema)

    const certifiedParams = { $type: certifiedParamsType }
    const skeletonRequest = {
      feedId: 'certified-network',
      viewerDid: viewer,
      params: certifiedParams,
      limit: 2,
    }
    const skeletonPage1 = await assertSkeletonPages(
      server.baseUrl,
      skeletonSchema,
      skeletonRequest,
    )
    const feedPage1 = await assertHydratedFeedPage1(
      server.baseUrl,
      feedSchema,
      skeletonPage1,
      skeletonRequest,
    )
    await assertHydratedFeedPage2(
      server.baseUrl,
      feedSchema,
      skeletonRequest,
      feedPage1,
    )
    const followingParams = { $type: followingParamsType, kinds: ['update'] }
    await assertFollowingActivityFeed(
      server.baseUrl,
      feedSchema,
      followingParams,
    )
    await assertErrorResponses(
      server.baseUrl,
      skeletonRequest,
      certifiedParams,
      followingParams,
      skeletonPage1,
    )

    log('SMOKE PASS')
  } finally {
    if (server !== undefined) {
      await stopServer(server.child)
    }
    if (seededUris.length > 0) {
      try {
        await pool.query(
          'DELETE FROM happyview_records WHERE uri = ANY($1::text[])',
          [seededUris],
        )
      } catch {
        // Best-effort cleanup on the disposable smoke database.
      }
    }
    await pool.end()
  }
}

try {
  await main()
} catch (error) {
  log(`SMOKE FAIL: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
