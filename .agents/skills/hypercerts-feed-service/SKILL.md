---
name: hypercerts-feed-service
description: Call the Hypercerts Feed Service (feed.hypercerts.dev, dev.feed.hypercerts.dev, test.feed.hypercerts.dev). Covers the org.hypercerts.view.getFeed, getFeedSkeleton, and describeViews procedures (certified-network and following-activity feeds, top-level viewerDid, feed-owned params, itemView/groupView, typed record views including shared engagementView counts, and describeViews recordTypes) and the legacy org.hypercerts.feed.getFeed and getFeedSkeleton procedures (hypercertsFeed and maearthFeed feed IDs, params.viewerDid, MaEarth Following feed). Also covers service auth, cursor paging, UnsupportedFeed and InvalidRequest errors, and the sandbox smoke command.
license: MIT OR Apache-2.0
---

# Hypercerts Feed Service

Use this skill to build a client for, test, or debug the Hypercerts Feed Service HTTP API. To change the service itself, read the repository's `AGENTS.md` instead. This skill does not cover Hyperindex or the Hypercerts API's Lua endpoints.

## Hosts

| Environment | Base URL                           |
| ----------- | ---------------------------------- |
| Production  | `https://feed.hypercerts.dev`      |
| Staging     | `https://dev.feed.hypercerts.dev`  |
| Test        | `https://test.feed.hypercerts.dev` |

`GET /health` only shows the process is alive. The legacy MaEarth feed (`org.hypercerts.feed.defs#maearthFeed`) is experimental and must be enabled per deployment with `MAEARTH_FEED_ENABLED=true`. If a host returns `UnsupportedFeed` for that legacy feed, it is off there or the change has not been redeployed. The `certified-network` and `following-activity` view feeds are registered by default and are not gated by that flag. The shared `org.hypercerts.view.*` Lexicons are published by the Release workflow (see `docs/RELEASING.md`), with no beta namespace.

## View procedures (`org.hypercerts.view.*`)

The shared `org.hypercerts.view.*` Lexicons are published by the Release workflow (see `docs/RELEASING.md`), with no beta namespace.

```text
POST /xrpc/org.hypercerts.view.getFeed           # itemView/groupView rows + actors + records
POST /xrpc/org.hypercerts.view.getFeedSkeleton   # same rows and cursor, no display hydration
GET  /xrpc/org.hypercerts.view.describeViews     # public metadata, no auth, no feed data query
Content-Type: application/json
```

The view request wrapper is top-level:

```ts
{ feedId, viewerDid?, params?, limit?, cursor? }
```

- Registered feed ids are exactly `certified-network` and `following-activity`. Any other or retired id (including `hypercerts`, `maearth`, `certified.network`, and `maearth.following`) returns `400 UnsupportedFeed`. Legacy `org.hypercerts.feed.*` ids are unrelated.
- `viewerDid` is top-level and may be omitted only with valid service auth. Anonymous viewer-scoped requests must send a valid DID; both registered view feeds currently require a viewer. Malformed, missing, or mismatched `viewerDid` values return `400 InvalidRequest`.
- `params` is required and must carry the selected feed's feed-owned `$type` plus only that feed's accepted fields:

```ts
// certified-network
feedId: 'certified-network'
params: {
  $type: 'org.hypercerts.view.certifiedNetwork#networkParams'
  kinds?: (
    | 'cert'
    | 'collection'
    | 'project-with-cert'
    | 'evaluation'
    | 'measurement'
    | 'endorsement'
    | 'update'
  )[] // omitted or empty = all; deduped before 16-kind cap
  trustedEvaluators?: string[] // DIDs; deduped before 64-DID cap
  organizationQuality?: {
    allowed: ('high-quality' | 'standard' | 'draft' | 'likely-test')[]
    includeUnrated: boolean
  }
}

// following-activity
feedId: 'following-activity'
params: {
  $type: 'org.hypercerts.view.followingActivity#followingParams'
  kinds?: ('update' | 'repost' | 'project-follow' | 'account-follow')[] // omitted or empty = all; deduped before 16-kind cap
  actorDid?: string // narrows the viewer's Following scope; not a public profile feed
}
```

- `limit` defaults to 20 and must be 1–50. Values 51–100 return `422 InvalidRequest` from the feed limit resolver; values above 100, below 1, or non-integer fail generated input validation with `400 InvalidRequest`. `cursor` goes at the top level, never inside `params`, and only works with the `feedId` that issued it. Cursors are feed-scoped unpadded base64url JSON version 1.
- `params` without the selected feed's exact `$type`, unknown fields, missing required nested fields, or a non-object `organizationQuality` return `400 InvalidRequest`. When a registered feed's `params` object omits `$type`, the message names the selected `feedId`, its expected `params.$type`, and accepted params fields. Accepted-field parser failures—including wrong-typed accepted fields (for example `kinds: "cert"`, `trustedEvaluators: "did:..."`, `organizationQuality.allowed: "high-quality"`, or `organizationQuality.includeUnrated: "yes"`), unsupported values, invalid `actorDid`, and exceeded caps—return `422 InvalidRequest`, because feed param parsers run before the generated lexicon check. Rely on `InvalidRequest` plus the message rather than the exact 400/422 split.

### View responses

`itemView` is flat and carries refs only: required `uri`, `kind`, `actor`, `sortAt`; optional `cid`, `subject`, `context`, `createdAt`. `actor`/`subject`/`context` are `accountRef` or `recordRef` only.

`groupView` is flat and one level deep: required `kind`, exact `count`, `actors`, `sortAt`; optional `anchor` (`actor` or `subject`), `subjects`, `from` (oldest member `sortAt`). `actors`/`subjects` are arrays of `{ ref }` members, distinct and newest first, capped at 10 refs by the service; `count` stays exact. The group's `sortAt` is its newest member's `sortAt`.

- Default grouping: `certified-network` groups `endorsement` by actor + UTC hour; `following-activity` groups `project-follow` and `account-follow` by subject + UTC hour. A group counts as one row toward `limit`.
- Service caps each group at 200 items and scans at most 2000 raw rows per page. A group is never split across pages: the last group is proven complete by a key change, group-size cap, or end-of-stream; an unfinished trailing group is dropped for the next page at the scan budget.
- `getFeedSkeleton` returns the same `feed` rows and cursor as `getFeed`, with no `actors` or `records` keys and no hydration.
- `getFeed` adds page-level `actors` (one `actorViewBasic` per DID) and `records` (one view per named URI). Hydration resolves only refs actually emitted in rows and capped group arrays. Empty pages skip hydration; a non-empty page whose record rows are missing or invalid still returns fallback views.
- `records` uses the configured shared views and feed-owned custom views, validated against their generated Lexicons and falling back to the shared typed view then `recordViewBasic` with any valid requested/ref CID. `certified-network` emits `recordViewBasic`, `activityRecordView`, `collectionRecordView`, and `updateRecordView`; `activityRecordView` and `collectionRecordView` require a usable title. `following-activity` emits the shared `org.hypercerts.view.defs#engagementView` from its combined record-and-count batch, with optional `cid`, `likeCount`, `repostCount`, and `replyCount`; counts appear only in this shared view, never on `itemView`/refs/other record views. A missing target record row still gets an `engagementView` when the batch succeeds: counts come from current `happyview_record_refs` and can be non-zero (a successful batch uses `0` only when no current refs match and omits an individual count only when unavailable). If the combined batch rejects, the service falls back to the generic record reader for the page without custom views and returns shared typed views when valid or `recordViewBasic`.
- `describeViews` returns `{ views: [...] }` in registration order. Each `viewInfo` has required `id`, `requiresViewer`, `kinds`, `params` (`[{ name, description }]`, with `name` excluding `$type`), and `recordTypes` (full `$type` strings of every shared and feed-owned custom view the feed can return, including `org.hypercerts.view.defs#recordViewBasic`), optional `description`, and optional `paramsType` carrying the full `$type` string (for example `org.hypercerts.view.certifiedNetwork#networkParams`; omitted when a feed accepts no params). Current `recordTypes` are `recordViewBasic`, `activityRecordView`, `collectionRecordView`, `updateRecordView` for `certified-network`, and `recordViewBasic`, `updateRecordView`, `engagementView` for `following-activity`.

```bash
curl -sS https://feed.hypercerts.dev/xrpc/org.hypercerts.view.getFeed \
  -H 'content-type: application/json' \
  --data '{
    "feedId": "certified-network",
    "viewerDid": "did:plc:<viewer>",
    "params": { "$type": "org.hypercerts.view.certifiedNetwork#networkParams" },
    "limit": 50
  }' | jq '.feed[] | { $type, kind, count, uri }'
```

## Legacy feed procedures (`org.hypercerts.feed.*`)

```text
POST /xrpc/org.hypercerts.feed.getFeed           # items with views
POST /xrpc/org.hypercerts.feed.getFeedSkeleton   # items with URIs only
Content-Type: application/json

{ feedId, params, limit?, cursor? }
```

- These are not Bluesky's `app.bsky.feed.getFeedSkeleton`.
- Legacy viewer identity is inside `params.viewerDid`; legacy pagination `limit` defaults to 20 and must be 1–50, and `cursor` goes at the top level, never inside `params`.
- A legacy cursor works only with the `feedId` that issued it.

### Legacy Hypercerts feed

```ts
feedId: 'org.hypercerts.feed.defs#hypercertsFeed'
params: {
  $type: 'org.hypercerts.feed.defs#hypercertsFeedParams'
  viewerDid: string // required unless using service auth
  trustedEvaluators?: string[] // DIDs whose endorsed accounts join the scope
  organizationQuality?: {
    allowed: ('high-quality' | 'standard' | 'draft' | 'likely-test')[]
    includeUnrated: boolean
  }
  kinds?: (
    | 'cert.create'
    | 'collection.create'
    | 'project.created_with_cert'
    | 'evaluation.create'
    | 'measurement.create'
    | 'update.create'
    | 'endorsement.award'
  )[] // omitted or empty = all
}
```

The feed covers accounts the viewer follows (`app.certified.graph.follow`) plus accounts endorsed by `trustedEvaluators`, minus the viewer. `getFeed` items look like:

```ts
{ subject: 'at://…', view: { $type: 'org.hypercerts.feed.defs#hypercertsFeedView', kind, actor: { did, displayName?, avatar? }, content } }
```

### Legacy MaEarth feed (experimental)

```ts
feedId: 'org.hypercerts.feed.defs#maearthFeed'
params: {
  $type: 'org.hypercerts.feed.defs#maearthFeedParams'
  viewerDid: string // required unless using service auth
  kinds?: ('post' | 'projectFollow' | 'accountFollow' | 'repost')[] // omitted or empty = all
  actorDid?: string // narrows the viewer's Following feed to one author
}
```

`getFeed` items carry metadata only. There is no hydrated actor profile or content, because MaEarth hydrates items itself:

```ts
{
  subject: 'at://…',
  view: {
    $type: 'org.hypercerts.feed.defs#maearthFeedView',
    kind,
    createdAt,
    cid, // the item record's CID (optional)
    actorDid, // the item record's author (optional)
    repostedPostUri?, // repost only
    followedProjectUri?, // projectFollow only
    followedDid?, // accountFollow only
  },
}
```

- Posts are `org.hypercerts.context.attachment` records.
- Projects are `org.hypercerts.collection` records of type `project`.
- A repost appears only if the reposter is someone the viewer follows. The viewer's own reposts never appear.
- The service does not apply MaEarth's privacy or hidden-post rules. MaEarth must filter items before showing them.

### Legacy example

```bash
curl -s -X POST https://feed.hypercerts.dev/xrpc/org.hypercerts.feed.getFeed \
  -H 'content-type: application/json' \
  -d '{"feedId":"org.hypercerts.feed.defs#maearthFeed","params":{"$type":"org.hypercerts.feed.defs#maearthFeedParams","viewerDid":"did:plc:<viewer>"},"limit":50}' \
  | jq '.feed[] | {subject, kind: .view.kind}'
```

## Service auth (optional)

Both legacy and view procedures share the same AT Protocol service-auth verifier and process-local `jti` replay protection. Send `Authorization: Bearer <AT Protocol service JWT>`:

- `aud` is the feed service's DID.
- `lxm` is the exact endpoint NSID (`org.hypercerts.view.getFeed` and `getFeedSkeleton` for view feeds; the legacy NSIDs for legacy feeds).
- `jti` is unique for each request, because each token works only once.

With a valid token the verified issuer is the viewer: legacy callers may omit `params.viewerDid`, and view callers may omit top-level `viewerDid`. If you do send one, it must exactly match the token's issuer or the request returns `400 InvalidRequest`. A present malformed, expired, wrong-audience, wrong-endpoint, unresolved-issuer, or replayed token returns `401 AuthenticationRequired` and is never treated as anonymous.

## Errors

| Status | Error                    | Cause                                                                                                                                                                                                           |
| ------ | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | `InvalidRequest`         | Malformed body, missing/mismatched `$type`, missing/malformed/mismatched `viewerDid`, unknown fields, missing required nested fields, non-object nested params, or `limit` outside schema (non-integer/<1/>100) |
| 422    | `InvalidRequest`         | Wrong-typed accepted param fields, unknown `kinds`/quality value, invalid `actorDid`, exceeded deduped caps, or `limit` 51–100                                                                                  |
| 400    | `UnsupportedFeed`        | `feedId` is unknown, disabled, or retired                                                                                                                                                                       |
| 400    | `InvalidCursor`          | Malformed cursor, or one from another feed. Discard it and request the first page again                                                                                                                         |
| 401    | `AuthenticationRequired` | Invalid, expired, mismatched, or reused service JWT; never falls back to anonymous                                                                                                                              |
| 413    | `InvalidRequest`         | Request body over 64 KiB                                                                                                                                                                                        |
| 405    | `InvalidRequest`         | Wrong HTTP method; response carries `Allow`                                                                                                                                                                     |
| 503    | `InternalError`          | Service-auth replay store is at capacity; retry later with a fresh token                                                                                                                                        |
| 500    | `InternalError`          | Internal or output-validation failure; no internal details exposed                                                                                                                                              |

## Pitfalls

- Legacy `getFeed` items use `subject` as a plain AT-URI string. Use `.feed[].subject`, not `.subject.uri`. View rows use refs (`itemView.actor`, `itemView.subject`, `recordRef`/`accountRef`), never raw record JSON or counts.
- View feeds use top-level `viewerDid` and feed-owned `params.$type`; legacy feeds use `params.viewerDid` and `org.hypercerts.feed.defs#*Params`. Do not mix the wrappers.
- Treat `InvalidRequest` plus the message as the client contract: request/schema shape failures return 400, while accepted-field parser failures (including wrong-typed param values) return 422.
- A view `getFeed` page with a `groupView` has `count` exact even when `actors`/`subjects` are capped at 10; expand via another query or fetch named actors/records from the page-level lists.
- A `following-activity` `engagementView` count can be non-zero even when the target URI has no current `happyview_records` row, because counts come from current refs; a missing record only removes record context/CID, not ref counts.
- A legacy `getFeed` page can be shorter than `limit`, or empty, and still return a cursor. Invalid source records are dropped without being replaced, so keep paging. View rows are not dropped for missing record hydration; they return fallback views.
- Results reflect the current state, not history. Deleted records leave the feed within seconds, and pages fetched at different times may shift.
- On the legacy MaEarth feed, items dated more than 5 minutes in the future are hidden. A record without `createdAt` is dated by when the indexer stored it.
- Only the legacy MaEarth feed returns the timestamp items are sorted by in its view. View `itemView` always exposes `sortAt` (UTC sort value) and optional `createdAt` (record's own value). Legacy Hypercerts views can still include the record's own `content.createdAt`.
- Neither legacy feed has a kind for likes.

## Checking a feed works

1. Send the same body to `getFeedSkeleton` and `getFeed`. For view feeds, the `feed` arrays and cursors must match exactly; `getFeedSkeleton` has no `actors`/`records` keys. For legacy feeds, the `getFeed` subjects should be the skeleton's subjects in the same order, minus any invalid records it dropped (the legacy MaEarth feed drops nothing, so its lists should match exactly). Data can change between requests, so retry before treating a difference as a bug.
2. Page to the end. For legacy MaEarth, `createdAt` values should never increase. For view feeds, `groupView` rows count once toward `limit` and no group is split across pages. Records can change while you page, so a duplicate subject is a bug only if it repeats when the data is not changing.
3. Call `GET /xrpc/org.hypercerts.view.describeViews` without auth; it must return `certified-network` and `following-activity` in registration order with `paramsType` and `recordTypes` values. Any unknown or retired view id should return `400 UnsupportedFeed`.
4. Filter by one kind. Only that kind should come back, and `kinds: ["bogus"]` should return `422`.
5. In the repository after `npm run build`, run the sandbox smoke against a disposable PostgreSQL 16+ database: `SMOKE_DATABASE_URL='postgresql://...' npm run smoke:views`. `SMOKE_DATABASE_URL` is required and `DATABASE_URL` is intentionally ignored because the smoke test creates tables and inserts synthetic rows. It creates minimal HappyView tables if absent, seeds synthetic records, boots the built service, exercises `describeViews`, both view `getFeed`/`getFeedSkeleton` endpoints, grouping including scan-budget fallback, typed/engagement views, cursors, and error statuses over HTTP, then cleans seeded rows. Never point it at a shared, staging, or production database.
6. To measure speed, note the time on your own machine when you write the record, from an account the viewer follows. Poll `getFeed` every 1–2 seconds and compare that time with when the record first appears. Don't rely on the record key, which doesn't always contain a timestamp. On 2026-11-10, new reposts appeared in about 2 seconds on dev and 3 seconds on production.
