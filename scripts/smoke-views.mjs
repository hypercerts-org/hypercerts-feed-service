import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { jsonToLex } from '@atproto/lex'
import { Pool } from 'pg'

const databaseUrl = process.env.SMOKE_DATABASE_URL
if (databaseUrl === undefined || databaseUrl === '') {
  throw new Error(
    'SMOKE_DATABASE_URL is required and must point at an empty disposable PostgreSQL 16+ database. DATABASE_URL is intentionally not used: this smoke test creates tables and inserts synthetic rows, so it never writes to a live database implicitly.',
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
const compareText = (left, right) => {
  const leftText = String(left)
  const rightText = String(right)
  if (leftText < rightText) return -1
  return leftText > rightText ? 1 : 0
}
const sameSet = (actual, expected) =>
  JSON.stringify([...actual].sort(compareText)) ===
  JSON.stringify([...expected].sort(compareText))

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

const seedDatabase = async (pool, seededUris) => {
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

const assertCertifiedSkeletonPage1 = (body) => {
  assert(
    Array.isArray(body.feed) && body.feed.length === 2,
    'skeleton page 1 must return two grouped rows for limit 2',
  )
  assert(
    !('actors' in body) && !('records' in body),
    'skeleton response must not include actors or records',
  )
  assert(
    body.feed.every(
      (row) => row.$type === 'org.hypercerts.view.defs#groupView',
    ),
    'certified skeleton page 1 must contain group rows',
  )
  const certifiedGroupHour11 = body.feed[0]
  const certifiedGroupHour10 = body.feed[1]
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
    typeof body.cursor === 'string',
    'skeleton grouped page 1 must return a cursor',
  )
}

const assertCertifiedSkeletonPage2 = (body, seeded) => {
  assert(
    body.feed.length === 2 &&
      body.feed.every(
        (row) => row.$type === 'org.hypercerts.view.defs#itemView',
      ) &&
      body.feed[0].kind === 'cert' &&
      body.feed[0].uri === seeded.activity &&
      body.feed[1].kind === 'collection' &&
      body.feed[1].uri === seeded.collection,
    'skeleton page 2 must return the activity and collection item rows',
  )
  assert(
    typeof body.cursor === 'string',
    'skeleton page 2 must return a cursor for the remaining row',
  )
}

const assertCertifiedSkeletonPage3 = (body, seeded) => {
  assert(
    body.feed.length === 1 &&
      body.feed[0].$type === 'org.hypercerts.view.defs#itemView' &&
      body.feed[0].kind === 'update' &&
      body.feed[0].uri === seeded.update &&
      body.cursor === undefined,
    'skeleton page 3 must return the final update row without a cursor',
  )
}

const assertSkeletonPages = async (
  baseUrl,
  skeletonSchema,
  request,
  seeded,
) => {
  const skeletonPage1 = await callHttp(
    baseUrl,
    'getFeedSkeleton certified grouped page 1',
    'POST',
    '/xrpc/org.hypercerts.view.getFeedSkeleton',
    request,
  )
  assert(skeletonPage1.status === 200, 'skeleton page 1 must return 200')
  validateBody(skeletonSchema, 'getFeedSkeleton page 1', skeletonPage1.body)
  assertCertifiedSkeletonPage1(skeletonPage1.body)
  const skeletonPage2 = await callHttp(
    baseUrl,
    'getFeedSkeleton certified page 2',
    'POST',
    '/xrpc/org.hypercerts.view.getFeedSkeleton',
    { ...request, cursor: skeletonPage1.body.cursor },
  )
  assert(skeletonPage2.status === 200, 'skeleton page 2 must return 200')
  validateBody(skeletonSchema, 'getFeedSkeleton page 2', skeletonPage2.body)
  assertCertifiedSkeletonPage2(skeletonPage2.body, seeded)
  const skeletonPage3 = await callHttp(
    baseUrl,
    'getFeedSkeleton certified page 3',
    'POST',
    '/xrpc/org.hypercerts.view.getFeedSkeleton',
    { ...request, cursor: skeletonPage2.body.cursor },
  )
  assert(skeletonPage3.status === 200, 'skeleton page 3 must return 200')
  validateBody(skeletonSchema, 'getFeedSkeleton page 3', skeletonPage3.body)
  assertCertifiedSkeletonPage3(skeletonPage3.body, seeded)
  return { skeletonPage1, skeletonPage2, skeletonPage3 }
}

const assertCertifiedHydratedPage1 = (body, skeletonBody) => {
  assert(
    sameMembers(body.feed, skeletonBody.feed) &&
      body.cursor === skeletonBody.cursor,
    'hydrated page 1 feed rows and cursor must match the skeleton',
  )
  assert(
    Array.isArray(body.records) && body.records.length === 0,
    'certified endorsement groups must not hydrate records',
  )
  const page1ActorDids = body.actors.map((actor) => actor.did)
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
}

const assertHydratedFeedPage1 = async (
  baseUrl,
  feedSchema,
  skeletonPage1,
  request,
) => {
  const feedPage1 = await callHttp(
    baseUrl,
    'getFeed certified grouped page 1',
    'POST',
    '/xrpc/org.hypercerts.view.getFeed',
    request,
  )
  assert(feedPage1.status === 200, 'hydrated page 1 must return 200')
  validateBody(feedSchema, 'getFeed page 1', feedPage1.body)
  assertCertifiedHydratedPage1(feedPage1.body, skeletonPage1.body)
  return feedPage1
}

const assertHydratedPage2Actor = (actors) => {
  const certPageActor = actors.find((actor) => actor.did === author)
  assert(
    certPageActor?.displayName === 'Smoke Author' &&
      certPageActor?.avatar?.$type === 'org.hypercerts.defs#uri' &&
      certPageActor?.avatar?.uri === 'https://example.com/avatar.png' &&
      certPageActor?.avatarUrl === 'https://example.com/avatar.png' &&
      certPageActor?.isOrganization === true,
    'hydrated page 2 must include the author actor view',
  )
}

const assertHydratedPage2Records = (records) => {
  const page2Types = new Set(records.map((record) => record.$type))
  assert(
    page2Types.has('org.hypercerts.view.defs#activityRecordView') &&
      page2Types.has('org.hypercerts.view.defs#collectionRecordView'),
    'hydrated page 2 must include activityRecordView and collectionRecordView',
  )
  const activityRecordView = records.find(
    (record) => record.$type === 'org.hypercerts.view.defs#activityRecordView',
  )
  assert(
    activityRecordView?.title === 'Smoke activity' &&
      activityRecordView?.locationCount === 2 &&
      activityRecordView?.image?.$type === 'org.hypercerts.defs#smallImage' &&
      typeof activityRecordView?.imageUrl === 'string' &&
      activityRecordView.imageUrl.includes(author) &&
      activityRecordView.imageUrl.includes(blobCid),
    'activityRecordView must include title, locationCount, smallImage, and imageUrl',
  )
  const collectionRecordView = records.find(
    (record) =>
      record.$type === 'org.hypercerts.view.defs#collectionRecordView',
  )
  assert(
    collectionRecordView?.title === 'Smoke project collection' &&
      collectionRecordView?.collectionType === 'project' &&
      collectionRecordView?.itemCount === 2 &&
      collectionRecordView?.imageUrl === 'https://example.com/collection.png',
    'collectionRecordView must include title, collectionType, itemCount, and imageUrl',
  )
}

const assertCertifiedHydratedPage2 = (body, skeletonBody) => {
  assert(
    sameMembers(body.feed, skeletonBody.feed) &&
      body.cursor === skeletonBody.cursor,
    'hydrated page 2 feed rows and cursor must match the skeleton',
  )
  assert(
    Array.isArray(body.actors) && body.actors.length >= 1,
    'hydrated page 2 must include actors',
  )
  assert(
    Array.isArray(body.records) && body.records.length === 2,
    'hydrated page 2 must include activity and collection records',
  )
  assertHydratedPage2Actor(body.actors)
  assertHydratedPage2Records(body.records)
}

const assertHydratedFeedPage2 = async (
  baseUrl,
  feedSchema,
  request,
  feedPage1,
  skeletonPage2,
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
  assertCertifiedHydratedPage2(feedPage2.body, skeletonPage2.body)
  return feedPage2
}

const assertCertifiedHydratedPage3 = (body, seeded) => {
  assert(
    body.feed.length === 1 &&
      body.feed[0].kind === 'update' &&
      body.feed[0].uri === seeded.update &&
      body.cursor === undefined,
    'hydrated page 3 must return the update row',
  )
  const updateRecordView = body.records.find(
    (record) => record.$type === 'org.hypercerts.view.defs#updateRecordView',
  )
  assert(
    updateRecordView?.title === 'Smoke update' &&
      updateRecordView?.target?.uri === seeded.activity,
    'updateRecordView must include title and target strongRef',
  )
}

const assertHydratedFeedPage3 = async (
  baseUrl,
  feedSchema,
  request,
  feedPage2,
  seeded,
) => {
  const feedPage3 = await callHttp(
    baseUrl,
    'getFeed certified page 3',
    'POST',
    '/xrpc/org.hypercerts.view.getFeed',
    { ...request, cursor: feedPage2.body.cursor },
  )
  assert(feedPage3.status === 200, 'hydrated page 3 must return 200')
  validateBody(feedSchema, 'getFeed page 3', feedPage3.body)
  assertCertifiedHydratedPage3(feedPage3.body, seeded)
  return feedPage3
}

const assertNoRawRecordLeak = (pages) => {
  const serialized = JSON.stringify(pages)
  assert(
    !serialized.includes('secretField') &&
      !serialized.includes('must-not-leak'),
    'hydrated response must not expose raw record JSON',
  )
}

const assertFollowingActivityFeed = async (
  baseUrl,
  feedSchema,
  followingParams,
  seeded,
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
  const updateRecord = following.body.records.find(
    (record) => record.uri === seeded.update,
  )
  assert(
    updateRecord?.$type === 'org.hypercerts.view.defs#engagementView' &&
      updateRecord.cid === cid &&
      updateRecord.likeCount === 2 &&
      updateRecord.repostCount === 2 &&
      updateRecord.replyCount === 2,
    'following-activity must emit engagementView counts for the update record',
  )
  const collectionRecord = following.body.records.find(
    (record) => record.uri === seeded.collection,
  )
  assert(
    collectionRecord?.$type === 'org.hypercerts.view.defs#engagementView' &&
      collectionRecord.likeCount === 0 &&
      collectionRecord.repostCount === 0 &&
      collectionRecord.replyCount === 0,
    'engagementView must ignore unrelated via refs and report zero counts',
  )
  assert(
    following.body.records.every(
      (record) => record.$type === 'org.hypercerts.view.defs#engagementView',
    ),
    'following-activity records must use engagementView when counts are available',
  )
  assert(
    !JSON.stringify(following.body.feed).includes('likeCount') &&
      !JSON.stringify(following.body.feed).includes('replyCount'),
    'feed rows must not carry engagement counts',
  )
}

const assertFollowingRepostEngagement = async (baseUrl, feedSchema, seeded) => {
  const repostRequest = {
    feedId: 'following-activity',
    viewerDid: viewer,
    params: { $type: followingParamsType, kinds: ['repost'] },
  }
  const repostFeed = await callHttp(
    baseUrl,
    'getFeed following-activity repost engagementView',
    'POST',
    '/xrpc/org.hypercerts.view.getFeed',
    repostRequest,
  )
  assert(
    repostFeed.status === 200,
    'following-activity repost getFeed must return 200',
  )
  validateBody(feedSchema, 'getFeed following-activity repost', repostFeed.body)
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
    reuseUpdate?.$type === 'org.hypercerts.view.defs#engagementView' &&
      reuseUpdate.likeCount === 2 &&
      reuseUpdate.repostCount === 2 &&
      reuseUpdate.replyCount === 2,
    'repost subject must reuse the original update engagement counts',
  )
  const repostOwn = repostRecords.get(seeded.repostAuthor)
  assert(
    repostOwn?.$type === 'org.hypercerts.view.defs#engagementView' &&
      repostOwn.likeCount === 0 &&
      repostOwn.repostCount === 0 &&
      repostOwn.replyCount === 0,
    'repost record view must report zero counts when no refs match',
  )
  const missingRecord = repostRecords.get(missingAttachment)
  assert(
    missingRecord?.$type === 'org.hypercerts.view.defs#engagementView' &&
      missingRecord.cid === cid &&
      missingRecord.likeCount === 0 &&
      missingRecord.repostCount === 1 &&
      missingRecord.replyCount === 0,
    'missing record row must emit engagementView with current counts and fallback cid',
  )
}

const assertProjectFollowPage1 = (body, seeded) => {
  assert(
    body.feed.length === 1 &&
      body.feed[0].$type === 'org.hypercerts.view.defs#groupView' &&
      body.feed[0].kind === 'project-follow' &&
      body.feed[0].anchor === 'subject' &&
      body.feed[0].count === 12,
    'project-follow group must be subject-anchored with exact count 12',
  )
  const projectGroup = body.feed[0]
  assert(
    sameMembers(projectGroup.subjects, [{ ref: recordRef(seeded.collection) }]),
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
    typeof body.cursor === 'string',
    'project-follow page 1 must return a cursor',
  )
  assert(
    sameSet(
      body.actors.map((actor) => actor.did),
      strangerActors.slice(0, 10),
    ),
    'project-follow page 1 must hydrate only the capped group actor refs',
  )
  assert(
    body.records.length === 1 &&
      body.records[0].$type === 'org.hypercerts.view.defs#engagementView' &&
      body.records[0].uri === seeded.collection &&
      body.records[0].cid === cid &&
      body.records[0].likeCount === 0 &&
      body.records[0].repostCount === 0 &&
      body.records[0].replyCount === 0,
    'project-follow page 1 must hydrate only the emitted project record with zero engagement counts',
  )
}

const assertProjectFollowPage2 = (body, seeded) => {
  assert(
    body.feed.length === 1 &&
      body.feed[0].kind === 'project-follow' &&
      body.feed[0].anchor === 'subject' &&
      body.feed[0].count === 1 &&
      sameMembers(body.feed[0].actors, [{ ref: accountRef(viewer) }]) &&
      sameMembers(body.feed[0].subjects, [
        { ref: recordRef(seeded.collection) },
      ]) &&
      body.cursor === undefined,
    'project-follow page 2 must resume after the group and finish the stream',
  )
  assert(
    sameSet(
      body.actors.map((actor) => actor.did),
      [viewer],
    ),
    'project-follow page 2 must hydrate the singleton actor',
  )
}

const assertFollowingProjectFollow = async (
  baseUrl,
  feedSchema,
  skeletonSchema,
  seeded,
) => {
  const projectFollowRequest = {
    feedId: 'following-activity',
    viewerDid: viewer,
    params: { $type: followingParamsType, kinds: ['project-follow'] },
    limit: 1,
  }
  const projectPage1 = await callHttp(
    baseUrl,
    'getFeed following-activity grouped project-follow page 1',
    'POST',
    '/xrpc/org.hypercerts.view.getFeed',
    projectFollowRequest,
  )
  assert(
    projectPage1.status === 200,
    'following-activity project-follow page 1 must return 200',
  )
  validateBody(
    feedSchema,
    'getFeed following-activity project-follow page 1',
    projectPage1.body,
  )
  assertProjectFollowPage1(projectPage1.body, seeded)
  const projectSkeleton1 = await callHttp(
    baseUrl,
    'getFeedSkeleton following-activity grouped project-follow page 1',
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
    'getFeedSkeleton following-activity project-follow page 1',
    projectSkeleton1.body,
  )
  assert(
    sameMembers(projectSkeleton1.body.feed, projectPage1.body.feed) &&
      projectSkeleton1.body.cursor === projectPage1.body.cursor,
    'project-follow skeleton and hydrated grouped rows must match',
  )
  const projectPage2 = await callHttp(
    baseUrl,
    'getFeed following-activity grouped project-follow page 2',
    'POST',
    '/xrpc/org.hypercerts.view.getFeed',
    { ...projectFollowRequest, cursor: projectPage1.body.cursor },
  )
  assert(projectPage2.status === 200, 'project-follow page 2 must return 200')
  validateBody(
    feedSchema,
    'getFeed following-activity project-follow page 2',
    projectPage2.body,
  )
  assertProjectFollowPage2(projectPage2.body, seeded)
}

const assertAccountFollowGroups = (body) => {
  const feed = body.feed
  assert(
    feed.length === 3 &&
      feed.every(
        (row) =>
          row.$type === 'org.hypercerts.view.defs#groupView' &&
          row.kind === 'account-follow' &&
          row.anchor === 'subject',
      ),
    'account-follow output must be three subject-anchored groups',
  )
  const accountGroup = feed[0]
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
    feed[1].count === 1 &&
      sameMembers(feed[1].actors, [{ ref: accountRef(viewer) }]) &&
      sameMembers(feed[1].subjects, [{ ref: accountRef(author) }]),
    'account-follow hour 10 singleton group must name viewer and author',
  )
  assert(
    feed[2].count === 1 &&
      sameMembers(feed[2].actors, [{ ref: accountRef(viewer) }]) &&
      sameMembers(feed[2].subjects, [{ ref: accountRef(targetDid) }]) &&
      body.cursor === undefined,
    'account-follow hour 7 singleton group must finish the stream',
  )
}

const assertAccountFollowHydration = (body) => {
  const accountActorDids = body.actors.map((actor) => actor.did)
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
      body.records.length === 0,
    'account-follow hydration must exclude capped actors and have no records',
  )
}

const assertFollowingAccountFollow = async (
  baseUrl,
  feedSchema,
  skeletonSchema,
) => {
  const accountFollowRequest = {
    feedId: 'following-activity',
    viewerDid: viewer,
    params: { $type: followingParamsType, kinds: ['account-follow'] },
  }
  const accountFeed = await callHttp(
    baseUrl,
    'getFeed following-activity grouped account-follow',
    'POST',
    '/xrpc/org.hypercerts.view.getFeed',
    accountFollowRequest,
  )
  assert(
    accountFeed.status === 200,
    'following-activity account-follow getFeed must return 200',
  )
  validateBody(
    feedSchema,
    'getFeed following-activity account-follow',
    accountFeed.body,
  )
  assertAccountFollowGroups(accountFeed.body)
  assertAccountFollowHydration(accountFeed.body)
  const accountSkeleton = await callHttp(
    baseUrl,
    'getFeedSkeleton following-activity grouped account-follow',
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
    'getFeedSkeleton following-activity account-follow',
    accountSkeleton.body,
  )
  assert(
    sameMembers(accountSkeleton.body.feed, accountFeed.body.feed) &&
      accountSkeleton.body.cursor === undefined,
    'account-follow skeleton and hydrated grouped rows must match',
  )
}

const scanFeedTotal = (feed) => feed.reduce((sum, row) => sum + row.count, 0)

const assertScanHour12Group = (group) => {
  assert(
    group.$type === 'org.hypercerts.view.defs#groupView' &&
      group.kind === 'endorsement' &&
      group.anchor === 'actor' &&
      group.count === 1 &&
      sameMembers(group.actors, [{ ref: accountRef(scanAuthor) }]) &&
      sameMembers(group.subjects, [{ ref: accountRef(scanHour12Subject) }]) &&
      group.from === '2024-07-21T12:00:00.000000Z' &&
      group.sortAt === '2024-07-21T12:00:00.000000Z',
    'scan-cap page 1 must start with the complete hour-12 group',
  )
}

const assertScanHour11Group = (
  group,
  newestIndex,
  oldestIndex,
  count,
  message,
) => {
  assert(
    group.$type === 'org.hypercerts.view.defs#groupView' &&
      group.kind === 'endorsement' &&
      group.anchor === 'actor' &&
      group.count === count &&
      sameMembers(group.actors, [{ ref: accountRef(scanAuthor) }]) &&
      sameMembers(
        group.subjects.map((member) => member.ref),
        scanSubjects.slice(newestIndex, newestIndex + 10).map(accountRef),
      ) &&
      group.sortAt === scanSortAt(newestIndex) &&
      group.from === scanSortAt(oldestIndex),
    message,
  )
}

const assertScanPage1 = (body) => {
  assert(
    Array.isArray(body.feed) && body.feed.length === 10,
    'scan-cap page 1 must return the hour-12 group plus nine complete hour-11 groups',
  )
  const [scanHour12Group, ...scanPage1Hour11Groups] = body.feed
  assertScanHour12Group(scanHour12Group)
  assert(
    scanPage1Hour11Groups.length === 9,
    'scan-cap page 1 must contain nine complete hour-11 groups',
  )
  for (const [groupIndex, group] of scanPage1Hour11Groups.entries()) {
    const newestIndex = groupIndex * 200
    const oldestIndex = newestIndex + 199
    assertScanHour11Group(
      group,
      newestIndex,
      oldestIndex,
      200,
      `scan-cap page 1 group ${String(groupIndex + 1)} must cover hour-11 rows ${String(newestIndex)} through ${String(oldestIndex)}`,
    )
  }
}

const assertScanPage1Cursor = (body) => {
  assert(
    typeof body.cursor === 'string',
    'scan-cap page 1 must return a cursor on the last complete underlying row',
  )
  const cursor = JSON.parse(
    Buffer.from(body.cursor, 'base64url').toString('utf8'),
  )
  const lastCompleteIndex = 9 * 200 - 1
  assert(
    cursor.version === 1 &&
      cursor.feedId === 'certified-network' &&
      cursor.value?.value === scanSortAt(lastCompleteIndex) &&
      cursor.value?.uri === scanAwardUri(lastCompleteIndex),
    'scan-cap page 1 cursor must sit on the last row of the ninth complete hour-11 group',
  )
}

const assertScanPage2 = (body) => {
  assert(
    Array.isArray(body.feed) && body.feed.length === 2,
    'scan-cap page 2 must return the remaining complete hour-11 groups',
  )
  const [scanPage2FirstGroup, scanPage2LastGroup] = body.feed
  assertScanHour11Group(
    scanPage2FirstGroup,
    1800,
    1999,
    200,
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
      body.cursor === undefined,
    'scan-cap page 2 tail must close the remaining 100 hour-11 rows and finish the stream',
  )
}

const assertScanCapFallback = async (
  baseUrl,
  skeletonSchema,
  certifiedParams,
) => {
  const scanCapRequest = {
    feedId: 'certified-network',
    viewerDid: scanViewer,
    params: certifiedParams,
  }
  const scanPage1 = await callHttp(
    baseUrl,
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
  assertScanPage1(scanPage1.body)
  const scanPage1Total = scanFeedTotal(scanPage1.body.feed)
  assert(
    scanPage1Total === 1801,
    'scan-cap page 1 must drop the incomplete 199-item trailing group from its counts',
  )
  assertScanPage1Cursor(scanPage1.body)
  const scanPage2 = await callHttp(
    baseUrl,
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
  assertScanPage2(scanPage2.body)
  const scanPage2Total = scanFeedTotal(scanPage2.body.feed)
  assert(
    scanPage1Total + scanPage2Total === SCAN_HOUR_11_COUNT + 1,
    'scan-cap pages must partition every seeded item exactly once with exact group counts',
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
  const seededUris = []
  try {
    const seeded = await seedDatabase(pool, seededUris)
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
    const skeletonPages = await assertSkeletonPages(
      server.baseUrl,
      skeletonSchema,
      skeletonRequest,
      seeded,
    )
    const feedPage1 = await assertHydratedFeedPage1(
      server.baseUrl,
      feedSchema,
      skeletonPages.skeletonPage1,
      skeletonRequest,
    )
    const feedPage2 = await assertHydratedFeedPage2(
      server.baseUrl,
      feedSchema,
      skeletonRequest,
      feedPage1,
      skeletonPages.skeletonPage2,
    )
    const feedPage3 = await assertHydratedFeedPage3(
      server.baseUrl,
      feedSchema,
      skeletonRequest,
      feedPage2,
      seeded,
    )
    assertNoRawRecordLeak([feedPage1.body, feedPage2.body, feedPage3.body])
    const followingParams = { $type: followingParamsType, kinds: ['update'] }
    await assertFollowingActivityFeed(
      server.baseUrl,
      feedSchema,
      followingParams,
      seeded,
    )
    await assertFollowingRepostEngagement(server.baseUrl, feedSchema, seeded)
    await assertFollowingProjectFollow(
      server.baseUrl,
      feedSchema,
      skeletonSchema,
      seeded,
    )
    await assertFollowingAccountFollow(
      server.baseUrl,
      feedSchema,
      skeletonSchema,
    )
    await assertScanCapFallback(server.baseUrl, skeletonSchema, certifiedParams)
    await assertErrorResponses(
      server.baseUrl,
      skeletonRequest,
      certifiedParams,
      followingParams,
      skeletonPages.skeletonPage1,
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
