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
const certifiedParamsType = 'org.hypercerts.view.certified#networkParams'
const maearthParamsType = 'org.hypercerts.view.maearth#followingParams'
const subjectDids = Array.from(
  { length: 14 },
  (_, index) => `did:web:smoke-subject-${suffix}-${String(index)}.example`,
)
const strangerActors = Array.from(
  { length: 12 },
  (_, index) => `did:web:smoke-stranger-${suffix}-${String(index)}.example`,
)
const targetDid = `did:web:smoke-target-${suffix}.example`
const scanViewer = `did:web:smoke-scan-viewer-${suffix}.example`
const scanAuthor = `did:web:smoke-scan-author-${suffix}.example`
const SCAN_HOUR_11_COUNT = 2100
const scanHour12Subject = `did:web:smoke-scan-hour12-${suffix}.example`
const scanSubjects = Array.from(
  { length: SCAN_HOUR_11_COUNT },
  (_, index) => `did:web:smoke-scan-subject-${suffix}-${String(index)}.example`,
)
const scanAwardRkey = (index) =>
  `scan-award-${suffix}-${String(index).padStart(4, '0')}`
const scanAwardUri = (index) =>
  `at://${scanAuthor}/app.certified.badge.award/${scanAwardRkey(index)}`
const scanHour11CreatedAt = (index) =>
  new Date(Date.UTC(2024, 6, 21, 11, 59, 59, 999) - index).toISOString()
const scanSortAt = (index) => scanHour11CreatedAt(index).replace(/Z$/, '000Z')
const likerA = `did:web:smoke-liker-a-${suffix}.example`
const likerB = `did:web:smoke-liker-b-${suffix}.example`
const commenter = `did:web:smoke-commenter-${suffix}.example`
const reposterA = `did:web:smoke-reposter-a-${suffix}.example`
const missingAttachment = `at://${author}/org.hypercerts.context.attachment/missing-${suffix}`
const accountRef = (did) => ({
  $type: 'org.hypercerts.view.defs#accountRef',
  did,
})
const recordRef = (uri, recordCid) => ({
  $type: 'org.hypercerts.view.defs#recordRef',
  uri,
  ...(recordCid === undefined ? {} : { cid: recordCid }),
})
const sameMembers = (actual, expected) =>
  JSON.stringify(actual) === JSON.stringify(expected)
const sameSet = (actual, expected) =>
  JSON.stringify([...actual].sort()) === JSON.stringify([...expected].sort())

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

const seedRef = async (pool, sourceUri, targetUri, collection) => {
  await pool.query(
    'INSERT INTO happyview_record_refs (source_uri, target_uri, collection) VALUES ($1, $2, $3)',
    [sourceUri, targetUri, collection],
  )
}

const seedRecordBatch = async (pool, seededUris, entries) => {
  const chunkSize = 500
  for (let offset = 0; offset < entries.length; offset += chunkSize) {
    const chunk = entries.slice(offset, offset + chunkSize)
    const uris = []
    const dids = []
    const collections = []
    const rkeys = []
    const records = []
    const cids = []
    const indexedAt = []
    const createdAt = []
    for (const entry of chunk) {
      uris.push(`at://${entry.actor}/${entry.collection}/${entry.rkey}`)
      dids.push(entry.actor)
      collections.push(entry.collection)
      rkeys.push(entry.rkey)
      records.push(
        JSON.stringify({
          $type: entry.collection,
          createdAt: entry.createdAt,
          ...entry.body,
        }),
      )
      cids.push(cid)
      indexedAt.push(entry.createdAt)
      createdAt.push('2024-07-21 10:00:00+00')
    }
    await pool.query(
      `INSERT INTO happyview_records (
         uri, did, collection, rkey, record, cid, indexed_at, created_at
       )
       SELECT * FROM UNNEST(
         $1::text[], $2::text[], $3::text[], $4::text[], $5::text[],
         $6::text[], $7::text[], $8::text[]
       )`,
      [uris, dids, collections, rkeys, records, cids, indexedAt, createdAt],
    )
    seededUris.push(...uris)
  }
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
    CREATE TABLE IF NOT EXISTS happyview_record_refs (
      source_uri text NOT NULL,
      target_uri text NOT NULL,
      collection text NOT NULL,
      PRIMARY KEY (source_uri, target_uri)
    );
    CREATE INDEX IF NOT EXISTS happyview_record_refs_target_idx
      ON happyview_record_refs (target_uri, collection);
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
  const update = await seedRecord(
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
  const definition = await seedRecord(
    pool,
    seededUris,
    author,
    'app.certified.badge.definition',
    `definition-${suffix}`,
    { badgeType: 'endorsement' },
    '2024-07-20T00:00:00Z',
  )
  for (let index = 0; index < 12; index += 1) {
    const minute = String(50 - index).padStart(2, '0')
    await seedRecord(
      pool,
      seededUris,
      author,
      'app.certified.badge.award',
      `award-11-${suffix}-${String(index)}`,
      {
        badge: { uri: definition, cid },
        subject: {
          $type: 'app.certified.defs#did',
          did: subjectDids[index],
        },
      },
      `2024-07-21T11:${minute}:00Z`,
    )
  }
  for (const [offset, index] of [12, 13].entries()) {
    const minute = offset === 0 ? '30' : '20'
    await seedRecord(
      pool,
      seededUris,
      author,
      'app.certified.badge.award',
      `award-10-${suffix}-${String(index)}`,
      {
        badge: { uri: definition, cid },
        subject: {
          $type: 'app.certified.defs#did',
          did: subjectDids[index],
        },
      },
      `2024-07-21T10:${minute}:00Z`,
    )
  }
  for (let index = 0; index < 12; index += 1) {
    const minute = String(50 - index).padStart(2, '0')
    await seedRecord(
      pool,
      seededUris,
      strangerActors[index],
      'app.certified.graph.entityFollow',
      `project-follow-${suffix}-${String(index)}`,
      {
        subject: {
          $type: 'app.certified.defs#recordSubject',
          uri: collection,
        },
      },
      `2024-07-21T11:${minute}:00Z`,
    )
  }
  await seedRecord(
    pool,
    seededUris,
    viewer,
    'app.certified.graph.entityFollow',
    `viewer-project-follow-${suffix}`,
    {
      subject: {
        $type: 'app.certified.defs#recordSubject',
        uri: collection,
      },
    },
    '2024-07-21T06:00:00Z',
  )
  for (let index = 0; index < 12; index += 1) {
    const minute = String(50 - index).padStart(2, '0')
    await seedRecord(
      pool,
      seededUris,
      strangerActors[index],
      'app.certified.graph.follow',
      `account-follow-${suffix}-${String(index)}`,
      { subject: targetDid },
      `2024-07-21T12:${minute}:00Z`,
    )
  }
  await seedRecord(
    pool,
    seededUris,
    viewer,
    'app.certified.graph.follow',
    `viewer-target-follow-${suffix}`,
    { subject: targetDid },
    '2024-07-21T07:00:00Z',
  )

  const like1 = await seedRecord(
    pool,
    seededUris,
    likerA,
    'app.certified.feed.like',
    `like-1-${suffix}`,
    {
      subject: { uri: update, cid },
      via: { uri: collection, cid },
    },
  )
  await seedRef(pool, like1, update, 'app.certified.feed.like')
  await seedRef(pool, like1, collection, 'app.certified.feed.like')
  const like2 = await seedRecord(
    pool,
    seededUris,
    likerA,
    'app.certified.feed.like',
    `like-2-${suffix}`,
    { subject: { uri: update, cid } },
  )
  await seedRef(pool, like2, update, 'app.certified.feed.like')
  const like3 = await seedRecord(
    pool,
    seededUris,
    likerB,
    'app.certified.feed.like',
    `like-3-${suffix}`,
    { subject: { uri: update, cid } },
  )
  await seedRef(pool, like3, update, 'app.certified.feed.like')
  const repostA = await seedRecord(
    pool,
    seededUris,
    reposterA,
    'app.certified.feed.repost',
    `repost-a-${suffix}`,
    { subject: { uri: update, cid } },
  )
  await seedRef(pool, repostA, update, 'app.certified.feed.repost')
  const repostA2 = await seedRecord(
    pool,
    seededUris,
    reposterA,
    'app.certified.feed.repost',
    `repost-a2-${suffix}`,
    { subject: { uri: update, cid } },
  )
  await seedRef(pool, repostA2, update, 'app.certified.feed.repost')
  const repostAuthor = await seedRecord(
    pool,
    seededUris,
    author,
    'app.certified.feed.repost',
    `repost-author-${suffix}`,
    { subject: { uri: update, cid } },
  )
  await seedRef(pool, repostAuthor, update, 'app.certified.feed.repost')
  const repostMissing = await seedRecord(
    pool,
    seededUris,
    author,
    'app.certified.feed.repost',
    `repost-missing-${suffix}`,
    { subject: { uri: missingAttachment, cid } },
  )
  await seedRef(
    pool,
    repostMissing,
    missingAttachment,
    'app.certified.feed.repost',
  )
  const comment1 = await seedRecord(
    pool,
    seededUris,
    commenter,
    'org.hypercerts.context.attachment',
    `comment-1-${suffix}`,
    {
      contentType: 'comment',
      subjects: [
        { uri: update, cid },
        { uri: update, cid },
      ],
    },
  )
  await seedRef(pool, comment1, update, 'org.hypercerts.context.attachment')
  const comment2 = await seedRecord(
    pool,
    seededUris,
    commenter,
    'org.hypercerts.context.attachment',
    `comment-2-${suffix}`,
    {
      contentType: 'comment',
      subjects: [{ uri: update, cid }],
    },
  )
  await seedRef(pool, comment2, update, 'org.hypercerts.context.attachment')
  const reply = await seedRecord(
    pool,
    seededUris,
    commenter,
    'org.hypercerts.context.attachment',
    `reply-${suffix}`,
    {
      contentType: 'comment',
      subjects: [{ uri: comment1, cid }],
    },
  )
  await seedRef(pool, reply, comment1, 'org.hypercerts.context.attachment')

  await seedRecord(
    pool,
    seededUris,
    scanViewer,
    'app.certified.graph.follow',
    `scan-viewer-follow-${suffix}`,
    { subject: scanAuthor },
    '2024-07-21T00:00:00Z',
  )
  const scanDefinition = await seedRecord(
    pool,
    seededUris,
    scanAuthor,
    'app.certified.badge.definition',
    `scan-definition-${suffix}`,
    { badgeType: 'endorsement' },
    '2024-07-21T00:00:00Z',
  )
  await seedRecord(
    pool,
    seededUris,
    scanAuthor,
    'app.certified.badge.award',
    `scan-hour12-${suffix}`,
    {
      badge: { uri: scanDefinition, cid },
      subject: {
        $type: 'app.certified.defs#did',
        did: scanHour12Subject,
      },
    },
    '2024-07-21T12:00:00Z',
  )
  await seedRecordBatch(
    pool,
    seededUris,
    Array.from({ length: SCAN_HOUR_11_COUNT }, (_, index) => ({
      actor: scanAuthor,
      collection: 'app.certified.badge.award',
      rkey: scanAwardRkey(index),
      body: {
        badge: { uri: scanDefinition, cid },
        subject: {
          $type: 'app.certified.defs#did',
          did: scanSubjects[index],
        },
      },
      createdAt: scanHour11CreatedAt(index),
    })),
  )

  return {
    activity,
    collection,
    update,
    repostAuthor,
    repostMissing,
    seededUris,
  }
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

const main = async () => {
  log('Views sandbox smoke')
  log(`database: ${redactedDatabaseUrl}`)
  log(`viewer: ${viewer}`)
  log(`author: ${author}`)

  const pool = new Pool({ connectionString: databaseUrl, max: 1 })
  let server
  let seededUris = []
  try {
    const seeded = await seedDatabase(pool)
    seededUris = seeded.seededUris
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

    const describe = await callHttp(
      server.baseUrl,
      'describeViews public',
      'GET',
      '/xrpc/org.hypercerts.view.describeViews',
    )
    assert(describe.status === 200, 'describeViews must return 200')
    validateBody(describeSchema, 'describeViews', describe.body)
    assert(
      Array.isArray(describe.body.views) &&
        describe.body.views.map((view) => view.id).join(',') ===
          'certified.network,maearth.following',
      'describeViews must list certified.network then maearth.following',
    )
    const certifiedInfo = describe.body.views[0]
    const maearthInfo = describe.body.views[1]
    assert(
      certifiedInfo.paramsType === certifiedParamsType,
      'certified.network paramsType must match',
    )
    assert(
      JSON.stringify(certifiedInfo.params.map((param) => param.name)) ===
        JSON.stringify(['kinds', 'trustedEvaluators', 'organizationQuality']),
      'certified.network params must match the expected declarations',
    )
    assert(
      maearthInfo.paramsType === maearthParamsType,
      'maearth.following paramsType must match',
    )
    assert(
      JSON.stringify(maearthInfo.params.map((param) => param.name)) ===
        JSON.stringify(['kinds', 'actorDid']),
      'maearth.following params must match the expected declarations',
    )
    assert(
      certifiedInfo.requiresViewer === true &&
        maearthInfo.requiresViewer === true,
      'both registered feeds must require a viewer',
    )

    const certifiedParams = { $type: certifiedParamsType }
    const skeletonRequest = {
      feedId: 'certified.network',
      viewerDid: viewer,
      params: certifiedParams,
      limit: 2,
    }
    const skeletonPage1 = await callHttp(
      server.baseUrl,
      'getFeedSkeleton certified grouped page 1',
      'POST',
      '/xrpc/org.hypercerts.view.getFeedSkeleton',
      skeletonRequest,
    )
    assert(skeletonPage1.status === 200, 'skeleton page 1 must return 200')
    validateBody(skeletonSchema, 'getFeedSkeleton page 1', skeletonPage1.body)
    assert(
      Array.isArray(skeletonPage1.body.feed) &&
        skeletonPage1.body.feed.length === 2,
      'skeleton page 1 must return two grouped rows for limit 2',
    )
    assert(
      !('actors' in skeletonPage1.body) && !('records' in skeletonPage1.body),
      'skeleton response must not include actors or records',
    )
    assert(
      skeletonPage1.body.feed.every(
        (row) => row.$type === 'org.hypercerts.view.defs#groupView',
      ),
      'certified skeleton page 1 must contain group rows',
    )
    const certifiedGroupHour11 = skeletonPage1.body.feed[0]
    const certifiedGroupHour10 = skeletonPage1.body.feed[1]
    assert(
      certifiedGroupHour11.kind === 'endorsement' &&
        certifiedGroupHour11.anchor === 'actor' &&
        certifiedGroupHour11.count === 12,
      'certified hour 11 group must be actor-anchored with exact count 12',
    )
    assert(
      sameMembers(certifiedGroupHour11.actors, [{ ref: accountRef(author) }]),
      'actor-anchored group actors must contain the one shared actor ref',
    )
    assert(
      sameMembers(
        certifiedGroupHour11.subjects.map((member) => member.ref),
        subjectDids.slice(0, 10).map(accountRef),
      ),
      'actor-anchored group subjects must be capped at 10 newest distinct refs',
    )
    assert(
      certifiedGroupHour11.from === '2024-07-21T11:39:00.000000Z' &&
        certifiedGroupHour11.sortAt === '2024-07-21T11:50:00.000000Z',
      'certified hour 11 group must carry oldest from and newest sortAt',
    )
    assert(
      certifiedGroupHour10.kind === 'endorsement' &&
        certifiedGroupHour10.anchor === 'actor' &&
        certifiedGroupHour10.count === 2 &&
        sameMembers(
          certifiedGroupHour10.subjects.map((member) => member.ref),
          subjectDids.slice(12, 14).map(accountRef),
        ) &&
        certifiedGroupHour10.from === '2024-07-21T10:20:00.000000Z' &&
        certifiedGroupHour10.sortAt === '2024-07-21T10:30:00.000000Z',
      'certified hour 10 group must split by UTC hour bucket',
    )
    assert(
      typeof skeletonPage1.body.cursor === 'string',
      'skeleton grouped page 1 must return a cursor',
    )
    const skeletonPage2 = await callHttp(
      server.baseUrl,
      'getFeedSkeleton certified page 2',
      'POST',
      '/xrpc/org.hypercerts.view.getFeedSkeleton',
      { ...skeletonRequest, cursor: skeletonPage1.body.cursor },
    )
    assert(skeletonPage2.status === 200, 'skeleton page 2 must return 200')
    validateBody(skeletonSchema, 'getFeedSkeleton page 2', skeletonPage2.body)
    assert(
      skeletonPage2.body.feed.length === 2 &&
        skeletonPage2.body.feed.every(
          (row) => row.$type === 'org.hypercerts.view.defs#itemView',
        ) &&
        skeletonPage2.body.feed[0].kind === 'cert' &&
        skeletonPage2.body.feed[0].uri === seeded.activity &&
        skeletonPage2.body.feed[1].kind === 'collection' &&
        skeletonPage2.body.feed[1].uri === seeded.collection,
      'skeleton page 2 must return the activity and collection item rows',
    )
    assert(
      typeof skeletonPage2.body.cursor === 'string',
      'skeleton page 2 must return a cursor for the remaining row',
    )
    const skeletonPage3 = await callHttp(
      server.baseUrl,
      'getFeedSkeleton certified page 3',
      'POST',
      '/xrpc/org.hypercerts.view.getFeedSkeleton',
      { ...skeletonRequest, cursor: skeletonPage2.body.cursor },
    )
    assert(skeletonPage3.status === 200, 'skeleton page 3 must return 200')
    validateBody(skeletonSchema, 'getFeedSkeleton page 3', skeletonPage3.body)
    assert(
      skeletonPage3.body.feed.length === 1 &&
        skeletonPage3.body.feed[0].$type ===
          'org.hypercerts.view.defs#itemView' &&
        skeletonPage3.body.feed[0].kind === 'update' &&
        skeletonPage3.body.feed[0].uri === seeded.update &&
        skeletonPage3.body.cursor === undefined,
      'skeleton page 3 must return the final update row without a cursor',
    )

    const feedPage1 = await callHttp(
      server.baseUrl,
      'getFeed certified grouped page 1',
      'POST',
      '/xrpc/org.hypercerts.view.getFeed',
      skeletonRequest,
    )
    assert(feedPage1.status === 200, 'hydrated page 1 must return 200')
    validateBody(feedSchema, 'getFeed page 1', feedPage1.body)
    assert(
      sameMembers(feedPage1.body.feed, skeletonPage1.body.feed) &&
        feedPage1.body.cursor === skeletonPage1.body.cursor,
      'hydrated page 1 feed rows and cursor must match the skeleton',
    )
    assert(
      Array.isArray(feedPage1.body.records) &&
        feedPage1.body.records.length === 0,
      'certified endorsement groups must not hydrate records',
    )
    const page1ActorDids = feedPage1.body.actors.map((actor) => actor.did)
    assert(
      sameSet(page1ActorDids, [
        author,
        ...subjectDids.slice(0, 10),
        ...subjectDids.slice(12, 14),
      ]),
      'certified page 1 must hydrate only the capped group subject refs',
    )
    assert(
      !page1ActorDids.includes(subjectDids[10]) &&
        !page1ActorDids.includes(subjectDids[11]),
      'certified page 1 must not hydrate subjects beyond the cap',
    )

    const feedPage2 = await callHttp(
      server.baseUrl,
      'getFeed certified page 2',
      'POST',
      '/xrpc/org.hypercerts.view.getFeed',
      { ...skeletonRequest, cursor: feedPage1.body.cursor },
    )
    assert(feedPage2.status === 200, 'hydrated page 2 must return 200')
    validateBody(feedSchema, 'getFeed page 2', feedPage2.body)
    assert(
      sameMembers(feedPage2.body.feed, skeletonPage2.body.feed) &&
        feedPage2.body.cursor === skeletonPage2.body.cursor,
      'hydrated page 2 feed rows and cursor must match the skeleton',
    )
    assert(
      Array.isArray(feedPage2.body.actors) && feedPage2.body.actors.length >= 1,
      'hydrated page 2 must include actors',
    )
    assert(
      Array.isArray(feedPage2.body.records) &&
        feedPage2.body.records.length === 2,
      'hydrated page 2 must include activity and collection records',
    )
    const certPageActor = feedPage2.body.actors.find(
      (actor) => actor.did === author,
    )
    assert(
      certPageActor?.displayName === 'Smoke Author' &&
        certPageActor?.avatar === 'https://example.com/avatar.png' &&
        certPageActor?.isOrganization === true,
      'hydrated page 2 must include the author actor view',
    )
    const page2Types = new Set(
      feedPage2.body.records.map((record) => record.$type),
    )
    assert(
      page2Types.has('org.hypercerts.view.defs#activityView') &&
        page2Types.has('org.hypercerts.view.defs#collectionView'),
      'hydrated page 2 must include activityView and collectionView',
    )
    const activityView = feedPage2.body.records.find(
      (record) => record.$type === 'org.hypercerts.view.defs#activityView',
    )
    assert(
      activityView?.title === 'Smoke activity' &&
        activityView?.locationCount === 2 &&
        activityView?.image?.$type === 'org.hypercerts.defs#smallImage',
      'activityView must include title, locationCount, and smallImage',
    )
    const collectionView = feedPage2.body.records.find(
      (record) => record.$type === 'org.hypercerts.view.defs#collectionView',
    )
    assert(
      collectionView?.title === 'Smoke project collection' &&
        collectionView?.collectionType === 'project' &&
        collectionView?.itemCount === 2,
      'collectionView must include title, collectionType, and itemCount',
    )

    const feedPage3 = await callHttp(
      server.baseUrl,
      'getFeed certified page 3',
      'POST',
      '/xrpc/org.hypercerts.view.getFeed',
      { ...skeletonRequest, cursor: feedPage2.body.cursor },
    )
    assert(feedPage3.status === 200, 'hydrated page 3 must return 200')
    validateBody(feedSchema, 'getFeed page 3', feedPage3.body)
    assert(
      feedPage3.body.feed.length === 1 &&
        feedPage3.body.feed[0].kind === 'update' &&
        feedPage3.body.feed[0].uri === seeded.update &&
        feedPage3.body.cursor === undefined,
      'hydrated page 3 must return the update row',
    )
    const updateView = feedPage3.body.records.find(
      (record) => record.$type === 'org.hypercerts.view.defs#updateView',
    )
    assert(
      updateView?.title === 'Smoke update' &&
        updateView?.target?.uri === seeded.activity,
      'updateView must include title and target strongRef',
    )
    assert(
      !JSON.stringify([
        feedPage1.body,
        feedPage2.body,
        feedPage3.body,
      ]).includes('secretField') &&
        !JSON.stringify([
          feedPage1.body,
          feedPage2.body,
          feedPage3.body,
        ]).includes('must-not-leak'),
      'hydrated response must not expose raw record JSON',
    )

    const maearthParams = { $type: maearthParamsType, kinds: ['update'] }
    const maearth = await callHttp(
      server.baseUrl,
      'getFeed maearth.following basic',
      'POST',
      '/xrpc/org.hypercerts.view.getFeed',
      {
        feedId: 'maearth.following',
        viewerDid: viewer,
        params: maearthParams,
      },
    )
    assert(maearth.status === 200, 'maearth.following getFeed must return 200')
    validateBody(feedSchema, 'getFeed maearth.following', maearth.body)
    assert(
      maearth.body.feed.length === 1 && maearth.body.feed[0].kind === 'update',
      'maearth.following must return the seeded update row',
    )
    const maearthUpdateRecord = maearth.body.records.find(
      (record) => record.uri === seeded.update,
    )
    assert(
      maearthUpdateRecord?.$type ===
        'org.hypercerts.view.maearth#engagementView' &&
        maearthUpdateRecord.cid === cid &&
        maearthUpdateRecord.likeCount === 2 &&
        maearthUpdateRecord.repostCount === 2 &&
        maearthUpdateRecord.replyCount === 2,
      'maearth.following must emit engagementView counts for the update record',
    )
    const maearthCollectionRecord = maearth.body.records.find(
      (record) => record.uri === seeded.collection,
    )
    assert(
      maearthCollectionRecord?.$type ===
        'org.hypercerts.view.maearth#engagementView' &&
        maearthCollectionRecord.likeCount === 0 &&
        maearthCollectionRecord.repostCount === 0 &&
        maearthCollectionRecord.replyCount === 0,
      'maearth engagementView must ignore unrelated via refs and report zero counts',
    )
    assert(
      maearth.body.records.every(
        (record) =>
          record.$type === 'org.hypercerts.view.maearth#engagementView',
      ),
      'maearth.following records must use engagementView when counts are available',
    )
    assert(
      !JSON.stringify(maearth.body.feed).includes('likeCount') &&
        !JSON.stringify(maearth.body.feed).includes('replyCount'),
      'feed rows must not carry engagement counts',
    )

    const repostRequest = {
      feedId: 'maearth.following',
      viewerDid: viewer,
      params: { $type: maearthParamsType, kinds: ['repost'] },
    }
    const repostFeed = await callHttp(
      server.baseUrl,
      'getFeed maearth.following repost engagementView',
      'POST',
      '/xrpc/org.hypercerts.view.getFeed',
      repostRequest,
    )
    assert(
      repostFeed.status === 200,
      'maearth.following repost getFeed must return 200',
    )
    validateBody(feedSchema, 'getFeed maearth repost', repostFeed.body)
    const repostItem = repostFeed.body.feed.find(
      (row) => row.uri === seeded.repostAuthor,
    )
    assert(
      repostItem?.$type === 'org.hypercerts.view.defs#itemView' &&
        repostItem.kind === 'repost' &&
        sameMembers(repostItem.subject, recordRef(seeded.update, cid)),
      'repost item must carry the subject recordRef to the original update',
    )
    assert(
      repostFeed.body.feed.some((row) => row.uri === seeded.repostMissing),
      'repost feed must include the missing-target repost item',
    )
    const repostRecords = new Map(
      repostFeed.body.records.map((record) => [record.uri, record]),
    )
    assert(
      repostRecords.size === repostFeed.body.records.length,
      'engagement records must contain one view per URI',
    )
    const reuseUpdate = repostRecords.get(seeded.update)
    assert(
      reuseUpdate?.$type === 'org.hypercerts.view.maearth#engagementView' &&
        reuseUpdate.likeCount === 2 &&
        reuseUpdate.repostCount === 2 &&
        reuseUpdate.replyCount === 2,
      'repost subject must reuse the original update engagement counts',
    )
    const repostOwn = repostRecords.get(seeded.repostAuthor)
    assert(
      repostOwn?.$type === 'org.hypercerts.view.maearth#engagementView' &&
        repostOwn.likeCount === 0 &&
        repostOwn.repostCount === 0 &&
        repostOwn.replyCount === 0,
      'repost record view must report zero counts when no refs match',
    )
    const missingRecord = repostRecords.get(missingAttachment)
    assert(
      missingRecord?.$type === 'org.hypercerts.view.maearth#engagementView' &&
        missingRecord.cid === cid &&
        missingRecord.likeCount === 0 &&
        missingRecord.repostCount === 1 &&
        missingRecord.replyCount === 0,
      'missing record row must emit engagementView with current counts and fallback cid',
    )

    const projectFollowRequest = {
      feedId: 'maearth.following',
      viewerDid: viewer,
      params: { $type: maearthParamsType, kinds: ['project-follow'] },
      limit: 1,
    }
    const projectPage1 = await callHttp(
      server.baseUrl,
      'getFeed maearth.following grouped project-follow page 1',
      'POST',
      '/xrpc/org.hypercerts.view.getFeed',
      projectFollowRequest,
    )
    assert(
      projectPage1.status === 200,
      'maearth.following project-follow page 1 must return 200',
    )
    validateBody(
      feedSchema,
      'getFeed maearth project-follow page 1',
      projectPage1.body,
    )
    assert(
      projectPage1.body.feed.length === 1 &&
        projectPage1.body.feed[0].$type ===
          'org.hypercerts.view.defs#groupView' &&
        projectPage1.body.feed[0].kind === 'project-follow' &&
        projectPage1.body.feed[0].anchor === 'subject' &&
        projectPage1.body.feed[0].count === 12,
      'project-follow group must be subject-anchored with exact count 12',
    )
    const projectGroup = projectPage1.body.feed[0]
    assert(
      sameMembers(projectGroup.subjects, [
        { ref: recordRef(seeded.collection) },
      ]),
      'subject-anchored group subjects must contain the one shared record ref',
    )
    assert(
      sameMembers(
        projectGroup.actors.map((member) => member.ref),
        strangerActors.slice(0, 10).map(accountRef),
      ),
      'subject-anchored group actors must be capped at 10 newest distinct refs',
    )
    assert(
      projectGroup.from === '2024-07-21T11:39:00.000000Z' &&
        projectGroup.sortAt === '2024-07-21T11:50:00.000000Z',
      'project-follow group must carry oldest from and newest sortAt',
    )
    assert(
      typeof projectPage1.body.cursor === 'string',
      'project-follow page 1 must return a cursor',
    )
    assert(
      sameSet(
        projectPage1.body.actors.map((actor) => actor.did),
        strangerActors.slice(0, 10),
      ),
      'project-follow page 1 must hydrate only the capped group actor refs',
    )
    assert(
      projectPage1.body.records.length === 1 &&
        projectPage1.body.records[0].$type ===
          'org.hypercerts.view.maearth#engagementView' &&
        projectPage1.body.records[0].uri === seeded.collection &&
        projectPage1.body.records[0].cid === cid &&
        projectPage1.body.records[0].likeCount === 0 &&
        projectPage1.body.records[0].repostCount === 0 &&
        projectPage1.body.records[0].replyCount === 0,
      'project-follow page 1 must hydrate only the emitted project record with zero engagement counts',
    )
    const projectSkeleton1 = await callHttp(
      server.baseUrl,
      'getFeedSkeleton maearth grouped project-follow page 1',
      'POST',
      '/xrpc/org.hypercerts.view.getFeedSkeleton',
      projectFollowRequest,
    )
    assert(
      projectSkeleton1.status === 200,
      'project-follow skeleton page 1 must return 200',
    )
    validateBody(
      skeletonSchema,
      'getFeedSkeleton maearth project-follow page 1',
      projectSkeleton1.body,
    )
    assert(
      sameMembers(projectSkeleton1.body.feed, projectPage1.body.feed) &&
        projectSkeleton1.body.cursor === projectPage1.body.cursor,
      'project-follow skeleton and hydrated grouped rows must match',
    )

    const projectPage2 = await callHttp(
      server.baseUrl,
      'getFeed maearth.following grouped project-follow page 2',
      'POST',
      '/xrpc/org.hypercerts.view.getFeed',
      { ...projectFollowRequest, cursor: projectPage1.body.cursor },
    )
    assert(projectPage2.status === 200, 'project-follow page 2 must return 200')
    validateBody(
      feedSchema,
      'getFeed maearth project-follow page 2',
      projectPage2.body,
    )
    assert(
      projectPage2.body.feed.length === 1 &&
        projectPage2.body.feed[0].kind === 'project-follow' &&
        projectPage2.body.feed[0].anchor === 'subject' &&
        projectPage2.body.feed[0].count === 1 &&
        sameMembers(projectPage2.body.feed[0].actors, [
          { ref: accountRef(viewer) },
        ]) &&
        sameMembers(projectPage2.body.feed[0].subjects, [
          { ref: recordRef(seeded.collection) },
        ]) &&
        projectPage2.body.cursor === undefined,
      'project-follow page 2 must resume after the group and finish the stream',
    )
    assert(
      sameSet(
        projectPage2.body.actors.map((actor) => actor.did),
        [viewer],
      ),
      'project-follow page 2 must hydrate the singleton actor',
    )

    const accountFollowRequest = {
      feedId: 'maearth.following',
      viewerDid: viewer,
      params: { $type: maearthParamsType, kinds: ['account-follow'] },
    }
    const accountFeed = await callHttp(
      server.baseUrl,
      'getFeed maearth.following grouped account-follow',
      'POST',
      '/xrpc/org.hypercerts.view.getFeed',
      accountFollowRequest,
    )
    assert(
      accountFeed.status === 200,
      'maearth.following account-follow getFeed must return 200',
    )
    validateBody(feedSchema, 'getFeed maearth account-follow', accountFeed.body)
    assert(
      accountFeed.body.feed.length === 3 &&
        accountFeed.body.feed.every(
          (row) =>
            row.$type === 'org.hypercerts.view.defs#groupView' &&
            row.kind === 'account-follow' &&
            row.anchor === 'subject',
        ),
      'account-follow output must be three subject-anchored groups',
    )
    const accountGroup = accountFeed.body.feed[0]
    assert(
      accountGroup.count === 12 &&
        sameMembers(accountGroup.subjects, [{ ref: accountRef(targetDid) }]) &&
        sameMembers(
          accountGroup.actors.map((member) => member.ref),
          strangerActors.slice(0, 10).map(accountRef),
        ) &&
        accountGroup.from === '2024-07-21T12:39:00.000000Z' &&
        accountGroup.sortAt === '2024-07-21T12:50:00.000000Z',
      'account-follow hour 12 group must cap actors and keep exact count',
    )
    assert(
      accountFeed.body.feed[1].count === 1 &&
        sameMembers(accountFeed.body.feed[1].actors, [
          { ref: accountRef(viewer) },
        ]) &&
        sameMembers(accountFeed.body.feed[1].subjects, [
          { ref: accountRef(author) },
        ]),
      'account-follow hour 10 singleton group must name viewer and author',
    )
    assert(
      accountFeed.body.feed[2].count === 1 &&
        sameMembers(accountFeed.body.feed[2].actors, [
          { ref: accountRef(viewer) },
        ]) &&
        sameMembers(accountFeed.body.feed[2].subjects, [
          { ref: accountRef(targetDid) },
        ]) &&
        accountFeed.body.cursor === undefined,
      'account-follow hour 7 singleton group must finish the stream',
    )
    const accountActorDids = accountFeed.body.actors.map((actor) => actor.did)
    assert(
      sameSet(accountActorDids, [
        viewer,
        author,
        targetDid,
        ...strangerActors.slice(0, 10),
      ]),
      'account-follow hydration must include only emitted refs',
    )
    assert(
      !accountActorDids.includes(strangerActors[10]) &&
        !accountActorDids.includes(strangerActors[11]) &&
        accountFeed.body.records.length === 0,
      'account-follow hydration must exclude capped actors and have no records',
    )
    const accountSkeleton = await callHttp(
      server.baseUrl,
      'getFeedSkeleton maearth grouped account-follow',
      'POST',
      '/xrpc/org.hypercerts.view.getFeedSkeleton',
      accountFollowRequest,
    )
    assert(
      accountSkeleton.status === 200,
      'account-follow skeleton must return 200',
    )
    validateBody(
      skeletonSchema,
      'getFeedSkeleton maearth account-follow',
      accountSkeleton.body,
    )
    assert(
      sameMembers(accountSkeleton.body.feed, accountFeed.body.feed) &&
        accountSkeleton.body.cursor === undefined,
      'account-follow skeleton and hydrated grouped rows must match',
    )

    const scanCapRequest = {
      feedId: 'certified.network',
      viewerDid: scanViewer,
      params: certifiedParams,
    }
    const scanPage1 = await callHttp(
      server.baseUrl,
      'getFeedSkeleton certified scan-cap fallback page 1',
      'POST',
      '/xrpc/org.hypercerts.view.getFeedSkeleton',
      scanCapRequest,
    )
    assert(scanPage1.status === 200, 'scan-cap page 1 must return 200')
    validateBody(
      skeletonSchema,
      'getFeedSkeleton scan-cap page 1',
      scanPage1.body,
    )
    assert(
      Array.isArray(scanPage1.body.feed) && scanPage1.body.feed.length === 10,
      'scan-cap page 1 must return the hour-12 group plus nine complete hour-11 groups',
    )
    const [scanHour12Group, ...scanPage1Hour11Groups] = scanPage1.body.feed
    assert(
      scanHour12Group.$type === 'org.hypercerts.view.defs#groupView' &&
        scanHour12Group.kind === 'endorsement' &&
        scanHour12Group.anchor === 'actor' &&
        scanHour12Group.count === 1 &&
        sameMembers(scanHour12Group.actors, [
          { ref: accountRef(scanAuthor) },
        ]) &&
        sameMembers(scanHour12Group.subjects, [
          { ref: accountRef(scanHour12Subject) },
        ]) &&
        scanHour12Group.from === '2024-07-21T12:00:00.000000Z' &&
        scanHour12Group.sortAt === '2024-07-21T12:00:00.000000Z',
      'scan-cap page 1 must start with the complete hour-12 group',
    )
    assert(
      scanPage1Hour11Groups.length === 9,
      'scan-cap page 1 must contain nine complete hour-11 groups',
    )
    for (const [groupIndex, group] of scanPage1Hour11Groups.entries()) {
      const newestIndex = groupIndex * 200
      const oldestIndex = newestIndex + 199
      assert(
        group.$type === 'org.hypercerts.view.defs#groupView' &&
          group.kind === 'endorsement' &&
          group.anchor === 'actor' &&
          group.count === 200 &&
          sameMembers(group.actors, [{ ref: accountRef(scanAuthor) }]) &&
          sameMembers(
            group.subjects.map((member) => member.ref),
            scanSubjects.slice(newestIndex, newestIndex + 10).map(accountRef),
          ) &&
          group.sortAt === scanSortAt(newestIndex) &&
          group.from === scanSortAt(oldestIndex),
        `scan-cap page 1 group ${String(groupIndex + 1)} must cover hour-11 rows ${String(newestIndex)} through ${String(oldestIndex)}`,
      )
    }
    const scanPage1Total = scanPage1.body.feed.reduce(
      (sum, row) => sum + row.count,
      0,
    )
    assert(
      scanPage1Total === 1801,
      'scan-cap page 1 must drop the incomplete 199-item trailing group from its counts',
    )
    assert(
      typeof scanPage1.body.cursor === 'string',
      'scan-cap page 1 must return a cursor on the last complete underlying row',
    )
    const scanPage1Cursor = JSON.parse(
      Buffer.from(scanPage1.body.cursor, 'base64url').toString('utf8'),
    )
    const scanPage1LastCompleteIndex = 9 * 200 - 1
    assert(
      scanPage1Cursor.version === 1 &&
        scanPage1Cursor.feedId === 'certified.network' &&
        scanPage1Cursor.value?.value ===
          scanSortAt(scanPage1LastCompleteIndex) &&
        scanPage1Cursor.value?.uri === scanAwardUri(scanPage1LastCompleteIndex),
      'scan-cap page 1 cursor must sit on the last row of the ninth complete hour-11 group',
    )

    const scanPage2 = await callHttp(
      server.baseUrl,
      'getFeedSkeleton certified scan-cap fallback page 2',
      'POST',
      '/xrpc/org.hypercerts.view.getFeedSkeleton',
      { ...scanCapRequest, cursor: scanPage1.body.cursor },
    )
    assert(scanPage2.status === 200, 'scan-cap page 2 must return 200')
    validateBody(
      skeletonSchema,
      'getFeedSkeleton scan-cap page 2',
      scanPage2.body,
    )
    assert(
      Array.isArray(scanPage2.body.feed) && scanPage2.body.feed.length === 2,
      'scan-cap page 2 must return the remaining complete hour-11 groups',
    )
    const [scanPage2FirstGroup, scanPage2LastGroup] = scanPage2.body.feed
    assert(
      scanPage2FirstGroup.$type === 'org.hypercerts.view.defs#groupView' &&
        scanPage2FirstGroup.kind === 'endorsement' &&
        scanPage2FirstGroup.anchor === 'actor' &&
        scanPage2FirstGroup.count === 200 &&
        sameMembers(scanPage2FirstGroup.actors, [
          { ref: accountRef(scanAuthor) },
        ]) &&
        sameMembers(
          scanPage2FirstGroup.subjects.map((member) => member.ref),
          scanSubjects.slice(1800, 1810).map(accountRef),
        ) &&
        scanPage2FirstGroup.sortAt === scanSortAt(1800) &&
        scanPage2FirstGroup.from === scanSortAt(1999),
      'scan-cap page 2 first group must resume the dropped hour-11 run without splitting it',
    )
    assert(
      scanPage2LastGroup.$type === 'org.hypercerts.view.defs#groupView' &&
        scanPage2LastGroup.kind === 'endorsement' &&
        scanPage2LastGroup.anchor === 'actor' &&
        scanPage2LastGroup.count === 100 &&
        sameMembers(scanPage2LastGroup.actors, [
          { ref: accountRef(scanAuthor) },
        ]) &&
        sameMembers(
          scanPage2LastGroup.subjects.map((member) => member.ref),
          scanSubjects.slice(2000, 2010).map(accountRef),
        ) &&
        scanPage2LastGroup.sortAt === scanSortAt(2000) &&
        scanPage2LastGroup.from === scanSortAt(2099) &&
        scanPage2.body.cursor === undefined,
      'scan-cap page 2 tail must close the remaining 100 hour-11 rows and finish the stream',
    )
    const scanPage2Total = scanPage2.body.feed.reduce(
      (sum, row) => sum + row.count,
      0,
    )
    assert(
      scanPage1Total + scanPage2Total === SCAN_HOUR_11_COUNT + 1,
      'scan-cap pages must partition every seeded item exactly once with exact group counts',
    )

    const oldId = await callHttp(
      server.baseUrl,
      'error old feedId hypercerts',
      'POST',
      '/xrpc/org.hypercerts.view.getFeedSkeleton',
      {
        feedId: 'hypercerts',
        viewerDid: viewer,
        params: certifiedParams,
      },
    )
    assert(
      oldId.status === 400 && oldId.body.error === 'UnsupportedFeed',
      'old feedId hypercerts must return 400 UnsupportedFeed',
    )

    const missingViewer = await callHttp(
      server.baseUrl,
      'error missing viewerDid',
      'POST',
      '/xrpc/org.hypercerts.view.getFeedSkeleton',
      { feedId: 'certified.network', params: certifiedParams },
    )
    assert(
      missingViewer.status === 400 &&
        missingViewer.body.error === 'InvalidRequest' &&
        String(missingViewer.body.message).includes('viewerDid'),
      'missing viewerDid must return 400 InvalidRequest naming viewerDid',
    )

    const wrongParams = await callHttp(
      server.baseUrl,
      'error wrong params $type',
      'POST',
      '/xrpc/org.hypercerts.view.getFeedSkeleton',
      {
        feedId: 'certified.network',
        viewerDid: viewer,
        params: { $type: maearthParamsType },
      },
    )
    assert(
      wrongParams.status === 400 &&
        wrongParams.body.error === 'InvalidRequest' &&
        String(wrongParams.body.message).includes('$type'),
      'wrong params $type must return 400 InvalidRequest',
    )

    const malformedBearer = await callHttp(
      server.baseUrl,
      'error malformed bearer',
      'POST',
      '/xrpc/org.hypercerts.view.getFeed',
      skeletonRequest,
      { authorization: 'Bearer not-a-jwt' },
    )
    assert(
      malformedBearer.status === 401 &&
        malformedBearer.body.error === 'AuthenticationRequired',
      'malformed bearer must return 401 AuthenticationRequired',
    )

    const malformedCursor = await callHttp(
      server.baseUrl,
      'error malformed cursor',
      'POST',
      '/xrpc/org.hypercerts.view.getFeedSkeleton',
      {
        ...skeletonRequest,
        cursor: 'not base64url!',
      },
    )
    assert(
      malformedCursor.status === 400 &&
        malformedCursor.body.error === 'InvalidCursor',
      'malformed cursor must return 400 InvalidCursor',
    )

    const otherFeedCursor = await callHttp(
      server.baseUrl,
      'error other-feed cursor',
      'POST',
      '/xrpc/org.hypercerts.view.getFeedSkeleton',
      {
        feedId: 'maearth.following',
        viewerDid: viewer,
        params: maearthParams,
        cursor: skeletonPage1.body.cursor,
      },
    )
    assert(
      otherFeedCursor.status === 400 &&
        otherFeedCursor.body.error === 'InvalidCursor',
      'other-feed cursor must return 400 InvalidCursor',
    )

    log('SMOKE PASS')
  } finally {
    if (server !== undefined) {
      await stopServer(server.child)
    }
    if (seededUris.length > 0) {
      try {
        await pool.query(
          'DELETE FROM happyview_record_refs WHERE source_uri = ANY($1::text[])',
          [seededUris],
        )
      } catch {
        // Best-effort cleanup on the disposable smoke database.
      }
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
