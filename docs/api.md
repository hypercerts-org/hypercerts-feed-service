# API reference

Both feed procedures are POST endpoints with an optional AT Protocol service-auth `Authorization` header:

```text
POST /xrpc/org.hypercerts.feed.getFeedSkeleton
POST /xrpc/org.hypercerts.feed.getFeed
Content-Type: application/json
```

These are app-specific XRPC procedures. They are not Bluesky's `app.bsky.feed.getFeedSkeleton` query.

The procedure and JSON-body design is intentional. A Lexicon query cannot have an input body, and Lexicon's HTTP query-parameter `params` type cannot contain references, nested objects, or the open union needed for different feed algorithms to define different parameter shapes. Procedures can have both URL parameters and a body, but splitting `feedId`, `limit`, and `cursor` into the URL while putting algorithm-specific values in the body would make one feed request harder to construct and understand. Keeping the complete request in one JSON body conforms to the Lexicon specification and gives generated clients one coherent input object. It differs only from the style guide's usual `limit` and `cursor` convention for query endpoints. This transport shape is part of the public contract and should be settled before clients adopt it, because moving fields between the body and URL later would be a breaking change.

## Request wrapper

Both feed endpoints are POST procedures with optional AT Protocol service authentication. They use the same `{ feedId, params?, limit?, cursor? }` request wrapper, feed-scoped cursor contract, and stable public errors. `params` contains only algorithm-specific values; pagination is generic and top-level. The registered Hypercerts feed requires the Hypercerts params object and discriminator. Anonymous requests must include `params.viewerDid`; authenticated callers may omit it, and the verified JWT issuer supplies the viewer. A supplied viewer DID must match the issuer.

Use the same body with `getFeedSkeleton` when another data system needs only ordered source AT-URIs. A service caller may add `-H 'authorization: Bearer <service-auth-jwt>'` and omit `viewerDid`; the token must target the bare DID configured as `SERVICE_DID`, carry the exact endpoint NSID in `lxm`, and be signed by the issuer's `#atproto` key. Invalid supplied authorization returns 401 and is never treated as anonymous. The public params union is open for future feed algorithms, including algorithms that accept no params. The Hypercerts feed requires `org.hypercerts.feed.defs#hypercertsFeedParams`; the experimental MaEarth feed, when enabled, requires `org.hypercerts.feed.defs#maearthFeedParams`; missing params or a mismatched `$type` returns `InvalidRequest`, while an unknown `feedId` returns `UnsupportedFeed`.

## Responses

### Skeleton

```json
{
  "feed": [
    {
      "subject": "at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/org.hypercerts.claim.activity/3kpn"
    }
  ],
  "cursor": "eyJ2ZXJzaW9uIjoxLCJmZWVkSWQiOiJvcmcuaHlwZXJjZXJ0cy5mZWVkLmRlZnMjaHlwZXJjZXJ0c0ZlZWQiLCJ2YWx1ZSI6eyJ2YWx1ZSI6IjIwMjYtMDctMjFUMTA6MDA6MDAuMDAwMDAwWiIsInVyaSI6ImF0Oi8vZGlkOnBsYzpld3ZpN254enlvdW42emh4cmhzNjRvaXovb3JnLmh5cGVyY2VydHMuY2xhaW0uYWN0aXZpdHkvM2twbiJ9fQ"
}
```

Each skeleton entry intentionally contains only the source record AT-URI. A downstream hydrator resolves the current indexed record version; the skeleton does not pin hydration to a CID or expose feed-specific classification metadata. Send a returned cursor back as the top-level request `cursor`, never inside algorithm-specific `params`.

### Hydrated (Hypercerts feed)

```json
{
  "feed": [
    {
      "subject": "at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/org.hypercerts.context.evaluation/3kpn",
      "view": {
        "$type": "org.hypercerts.feed.defs#hypercertsFeedView",
        "kind": "evaluation.create",
        "actor": {
          "did": "did:plc:ewvi7nxzyoun6zhxrhs64oiz",
          "displayName": "Evaluator"
        },
        "content": {
          "$type": "org.hypercerts.feed.defs#evaluationView",
          "summary": "Strong evidence",
          "createdAt": "2026-07-21T10:00:00.000Z",
          "target": {
            "uri": "at://did:plc:ar7c4by46qjdydhdevvrndac/org.hypercerts.claim.activity/target",
            "cid": "bafyreifxcn6ts5hr6oequ5w5jyrpwrdl6p5lq46jasnxmcw3h3sme6asru"
          }
        }
      }
    }
  ]
}
```

Every hydrated entry has a generic source `subject` and an open `view` union. The current `hypercertsFeedView` variant owns the Hypercerts event kind, actor, and kind-specific content. Clients must tolerate unknown future feed-view and content variants.

### What you get (Hypercerts feed)

These guarantees apply to the Hypercerts feed. MaEarth entries carry metadata only, with no `actor` or `content`, and skip source hydration; see the MaEarth section below.

Every hydrated feed entry comes from a valid source record. Each entry has a feed-specific view and kind-specific content.

The service uses a meaningful, valid Certified profile for an actor's display name and avatar. If no such profile is available, the actor is represented by their DID. It does not expose stored handles or fall back to Bluesky profiles.

An evaluation, measurement, or update may point to another record by its exact URI and CID. These targets remain strong references even though the entry's source `subject` is URI-only. The service checks that each target reference is valid.

Clients must accept image and feed formats they do not know. Known images keep their original Hypercerts and AT Protocol formats.

### What the service does not do (Hypercerts feed)

The service removes invalid feed items and does not replace them. A page may therefore have fewer items than requested, or no items. The cursor still advances past every record the service checked.

The response never contains the original source JSON. It also does not say where actor details came from.

The service does not fetch, preview, or expand linked records. It only checks that the link contains a valid URI and CID.

The service does not contact a PDS, AppView, or HappyView API. It does not download or proxy image files.

## Request behavior and errors

- Malformed JSON, missing required params, anonymous requests without `params.viewerDid`, an authenticated supplied viewer mismatch, an invalid nested `viewerDid`, params that do not match the selected feed, or structurally invalid top-level pagination return HTTP 400 with `InvalidRequest`. Semantically invalid selected-feed parameters or pagination beyond that feed's supported range return HTTP 422 with the same generic error name and an actionable message. An unregistered `feedId` returns `UnsupportedFeed`. These never become internal server errors.
- A present `Authorization` header is always verified. Malformed, expired, not-yet-valid, wrong-audience, wrong-endpoint, unresolved-issuer, or incorrectly signed service JWTs return HTTP 401; the request is never retried anonymously. DID documents are resolved over bounded HTTPS-only requests with direct public-address pinning; `did:web` redirects and private, loopback, link-local, reserved, and special-use destinations are rejected.
- Service-auth JWTs must include a signed, non-empty `jti` no larger than 256 UTF-8 bytes. After signature, audience, expiry, and exact endpoint checks succeed, the service accepts each issuer-and-`jti` pair once. A token is consumed before the downstream feed request runs, so retries require a fresh token even when feed generation fails. Replay state is bounded to 512 live entries per verified issuer and 4,096 live entries total, local to the running process, cleared on restart, and not shared between replicas; a full live issuer quota or global store returns HTTP 503 until entries expire. Anonymous requests remain unaffected because they do not use service-auth replay state.

**Accepted pre-launch risk:** Eight verified issuers can each consume 512 live entries and fill the 4,096-entry process-wide store. While it is full, fresh valid tokens from unrelated issuers receive HTTP 503 until entries expire. The per-issuer cap does not prevent this cross-issuer denial of authenticated requests. Keep one-use tokens and fail-closed behavior for now; revisit capacity and abuse controls before relying on authenticated feed availability.

Stable public feed errors:

```text
InvalidRequest
UnsupportedFeed
InvalidCursor
InternalError
```

Feed-specific parameter failures use `InvalidRequest`; their message identifies the invalid parameter and how to correct it.

Public errors never show SQL, database credentials, table contents, internal causes, or stack traces.

## Hypercerts feed selection

- The base scope always comes from the viewer's current `app.certified.graph.follow` records. The service ignores malformed follow subjects.
- `trustedEvaluators` adds the subjects of every current, active endorsement award from each evaluator.
- An endorsement definition with no `allowedIssuers` allows any issuer. When it is present, only its listed issuer DIDs qualify. An empty or malformed value allows no issuers.
- Endorsement awards, their definitions, and responses are matched by URI only. Strong references must still carry a URI and a present, non-empty CID string of at most 512 characters; the stored CID is not compared because HappyView stores only the current record at each URI, so an edited definition or award still applies and the current definition and award rows control the result.
- The service removes the viewer. It does not query actor status; only the current follow, award, and feed records present in HappyView affect selection.
- `params.organizationQuality` sets the quality policy: `{ "allowed": [...], "includeUnrated": true | false }`, both required. `allowed` takes up to 8 labels; known values are `high-quality`, `standard`, `draft` and `likely-test`. `includeUnrated` decides whether organizations with no active trusted label qualify. Omit the object to apply no quality filter.
- The organization-quality rules run against the final combined author list before event selection. Only exact `app.certified.actor.organization/self` records count as organizations.
- Trusted quality labelers come only from the service configuration. Quality labels are current positive `happyview_labels` rows matched to a bare organization DID. `cts` and `exp` are stored as TEXT and must be complete, finite RFC3339 or legacy PostgreSQL timestamp values; `cts` is validated but not used for ordering, and `exp` is validated before casting. Malformed, date-only, nonfinite, or elapsed values are inactive. HappyView removes a matching row when it receives a negation, and the table has no label CID or history. A row proves only that HappyView currently projects that label, not that every label was ingested. Callers cannot choose label sources.
- Leaving out `kinds`, or passing an empty list, includes every supported kind. Unknown kinds are rejected as `InvalidRequest`.

Supported event kinds:

```text
cert.create
collection.create
project.created_with_cert
evaluation.create
measurement.create
update.create
endorsement.award
```

Project and activity records are combined before kind filtering and pagination. After a collection is returned as `project.created_with_cert`, its paired activity cannot appear on a later page. A collection's `items[].itemIdentifier` must be a valid strong reference (URI plus a present, non-empty CID string of at most 512 characters), but it matches its activity by URI only: an activity edited after the item was written still pairs. Legacy `project.created_with_cert` responses stay URI-only and add no activity CID; the `certified-network` view feed's `project-with-cert` subject ref uses the current activity CID.

## Ordering and pagination

The order is:

```text
feed timestamp DESC, record URI DESC
```

Entries appear newest first using an internal feed timestamp. HappyView stores record JSON and `indexed_at` as TEXT; the query validates JSON and timestamp text before casting, falls back from an invalid or absent `createdAt` to a finite, complete `indexed_at` in RFC3339 or legacy PostgreSQL format, and compares timestamps chronologically rather than lexically. Date-only and nonfinite fallback values are rejected. HappyView's `created_at` is row-ingestion time and is not used for feed ordering. Invalid source JSON does not abort selection; hydration drops an invalid selected source without backfilling. The Hypercerts feed does not expose its effective timestamp in either response; the experimental MaEarth feed returns its effective sort timestamp as `createdAt` in its `getFeed` view only, bounded to years 0001 through 9999 UTC, and hides rows dated more than five minutes after the database's statement time; the Hypercerts feed applies no such cutoff. Pagination moves forward from the last source row chosen before hydration, so removing an invalid hydrated entry does not move the cursor.

### Pages and database reads

**Pages**

- The service checks one extra item to see whether another page exists.
- The cursor marks the last item selected and is valid only for the `feedId` that issued it.
- Both endpoints use the same top-level pagination, ordering, and feed-scoped cursor rules.
- Invalid hydrated entries are removed, not replaced.

**Database work**

- A skeleton page uses one database query.
- A Hypercerts `getFeed` page also loads actor and profile details when it has valid entries. MaEarth pages load no profiles.
- The service never makes extra queries to fill gaps left by invalid entries.

**Freshness**

Feed entries and their source records are read together. Actor and profile details are loaded afterward, so they may be newer.

Each page is a separate database read. Changes made between requests may appear on later pages.

**Record size**

A page query returns at most 51 source records (the limit plus one). This bounds the result, not the rows the database reads to produce it: MaEarth, for example, can scan and decode whole collections before pagination (see Query shape and performance). Returned record size is not limited, so unusually large records may take longer and use more memory.

Source JSON is never returned.

## MaEarth Following feed (experimental)

The feed is **off by default**. Set `MAEARTH_FEED_ENABLED=true` to register it. When it is `false`, unset or empty, the `feedId` is unregistered and a well-formed request returns `UnsupportedFeed` (a malformed one, such as an anonymous request without `viewerDid`, is still rejected earlier as `InvalidRequest`); a value other than `true` or `false` fails startup with an actionable error. HappyView must have the `org.hypercerts.context.attachment`, `app.certified.graph.follow`, `app.certified.graph.entityFollow`, `app.certified.feed.repost` and `org.hypercerts.collection` lexicons installed, subscribed and backfilled; otherwise those kinds silently return nothing and `GET /ready` will not say so (see [database-contract.md](database-contract.md#experimental-maearth-selection)).

### Contract

Both procedures accept `feedId: org.hypercerts.feed.defs#maearthFeed` and params with `$type: org.hypercerts.feed.defs#maearthFeedParams`:

- `viewerDid`: required anonymously; a verified service-auth issuer supplies it when authenticated. A conflicting body DID is rejected.
- `kinds`: optional array of `post`, `projectFollow`, `accountFollow`, `repost`. Omitted or empty means all four. Account follows deliberately do not distinguish organizations from people; MaEarth owns that mapping.
- `actorDid`: optional author restriction applied to the viewer's Following selection. The actor's own posts, follows and reposts appear when the actor is followed; a non-followed actor appears only through target-driven rows (their posts about a followed project, or their follows of a followed project or account). It is not an unrestricted profile feed.
- Top-level `limit`: default 20, maximum 50. `cursor` is opaque and scoped to this feed.
- Errors follow the Hypercerts feed: structurally invalid params (such as a malformed `viewerDid` or `actorDid`) and anonymous requests without `viewerDid` return HTTP 400; semantic errors (an unsupported `kinds` value or `limit` outside 1–50) return HTTP 422. Both use `InvalidRequest`.

`getFeedSkeleton` stays URI-only. `getFeed` returns merge metadata in a new open view variant:

```json
{
  "feed": [
    {
      "subject": "at://did:plc:dddddddddddddddddddddddd/app.certified.feed.repost/3jzfcijpj2zd",
      "view": {
        "$type": "org.hypercerts.feed.defs#maearthFeedView",
        "kind": "repost",
        "createdAt": "2026-10-14T12:00:00.123456Z",
        "cid": "bafyreia3tbsfxe3cc75xrxyyn6qc42oupi73fxiox76prlyi5bpx7hr72u",
        "actorDid": "did:plc:dddddddddddddddddddddddd",
        "repostedPostUri": "at://did:plc:eeeeeeeeeeeeeeeeeeeeeeee/org.hypercerts.context.attachment/original"
      }
    },
    {
      "subject": "at://did:plc:cccccccccccccccccccccccc/app.certified.graph.entityFollow/3jzfcijpj2ze",
      "view": {
        "$type": "org.hypercerts.feed.defs#maearthFeedView",
        "kind": "projectFollow",
        "createdAt": "2026-10-14T11:59:00.000000Z",
        "cid": "bafyreia3tbsfxe3cc75xrxyyn6qc42oupi73fxiox76prlyi5bpx7hr72u",
        "actorDid": "did:plc:cccccccccccccccccccccccc",
        "followedProjectUri": "at://did:plc:eeeeeeeeeeeeeeeeeeeeeeee/org.hypercerts.collection/project"
      }
    },
    {
      "subject": "at://did:plc:cccccccccccccccccccccccc/app.certified.graph.follow/3jzfcijpj2zf",
      "view": {
        "$type": "org.hypercerts.feed.defs#maearthFeedView",
        "kind": "accountFollow",
        "createdAt": "2026-10-14T11:58:00.000000Z",
        "cid": "bafyreia3tbsfxe3cc75xrxyyn6qc42oupi73fxiox76prlyi5bpx7hr72u",
        "actorDid": "did:plc:cccccccccccccccccccccccc",
        "followedDid": "did:plc:dddddddddddddddddddddddd"
      }
    }
  ]
}
```

`subject` identifies the item's own record, not its target. `createdAt` is the **effective sort timestamp** (validated source `createdAt`, otherwise valid HappyView `indexed_at`), normalized to UTC with microseconds. It is not necessarily the literal source field. Repost targets are not fetched, and their existence is not required. MaEarth can drop invisible entries, but must keep advancing the returned cursor, even for an empty visible page.

**Record identity.** Every item this service returns carries `cid`, the CID of its own record (the `subject`), and `actorDid`, the record's author: the poster, follower or reposter, which is always the authority of `subject`. Both are optional in the Lexicon, so clients must tolerate their absence. They come from the record row the statement already selected, so they add no query or read.

**Follow targets.** A `projectFollow` carries `followedProjectUri`, the followed `org.hypercerts.collection` URI that resolved to a `type` of `project`. An `accountFollow` carries `followedDid`, the DID in the follow record's subject. Each is absent for every other kind, and the follower is the item's `actorDid`, the authority of its `subject` URI. Both values come from the same statement and the same records already read to select the item, so they add no query or read. They are not cross-checked against the requester: a stranger's follow of a followed account names that followed account, and a followed account's follow names whomever it followed. The skeleton does not carry them. The fields are optional additions to the open view, so existing consumers are unaffected.

### Selection

The full current graph is resolved in SQL without the previous 500-account cap or per-DID calls:

| Kind            | Selection                                                                                                                                                                                                                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `post`          | Update attachments authored by a directly followed account, the viewer, or whose `subjects[].uri` matches a followed project (see below).                                                                                                                                                        |
| `projectFollow` | Direct entity follows with a `app.certified.defs#recordSubject` URI that resolves to a project, authored by a followed account or targeting a followed project.                                                                                                                                  |
| `accountFollow` | Direct Certified follows, authored by a followed account or targeting a followed account.                                                                                                                                                                                                        |
| `repost`        | Reposts by followed accounts targeting a valid attachment URI with a nonempty CID. Reposts of other collections, and targets that are not valid AT-URIs (a record key of `.`, `..` or over 512 characters, or an authority DID over 2048 characters), are excluded rather than failing the page. |

**Direct follows only.** `via` must be absent or JSON `null` on both `app.certified.graph.follow` and `app.certified.graph.entityFollow`, in the viewer's scope and in every returned follow item. A mediated follow (non-null `via`) neither widens the viewer's scope nor appears as an item. The same rule applies to account follows and entity follows.

**Projects.** A followed target counts only when, in the same statement, its URI resolves to a current `org.hypercerts.collection` row whose guarded-parsed JSON `type` is `'project'`. A favorites, portfolio or program collection, a collection with no `type`, an unparseable record, and a URI with no stored collection record are all excluded. The same check applies to the target of every `projectFollow` item, including those authored by followed accounts. The collection record's own `$type` is not checked.

**Posts about projects.** A post is about a followed project when any `subjects[].uri` equals either the followed project's collection URI, or an `org.hypercerts.claim.activity` URI listed in that collection's current `items[].itemIdentifier.uri`. Production update attachments can reference only the project's activity, so both are matched. Matching is by URI, never CID. Activities are read from the collection record itself in the same statement; activity records are not read, and items that are not `org.hypercerts.claim.activity` URIs (nested collections, features) are not matched. The set is derived once per request from the viewer's followed projects only; an unfollowed project's items and a followed non-project collection's items never match.

The viewer's own graph edges can appear because their targets are followed. The viewer's own reposts are not implicitly included. Project identity matches the URI, not a CID.

**Effective timestamp.** The validated source `createdAt`, otherwise valid `indexed_at`, normalized to UTC with microseconds. Every returned value lies within `0001-01-01T00:00:00Z` through `9999-12-31T23:59:59.999999Z`. A `createdAt` that is unparseable or malformed, or that falls before year 1 in UTC (for example `0001-01-01T00:00:00+05:00`), falls back to a valid `indexed_at` from year 1 onward; if `indexed_at` is also before year 1 or invalid, the row is excluded. A `createdAt` that parses as a real timestamp beyond year 9999 in UTC (for example `9999-12-31T23:59:59-01:00`) does not fall back: it is future-dated and hidden (next paragraph). The year-1 floor and the future cutoff keep every returned `createdAt` a valid atproto datetime and every cursor value round-trippable.

**Future-dated items are hidden.** A row whose effective timestamp is later than the database's statement time plus five minutes is dropped, whatever its kind, and whether it was author-driven or target-driven. The cutoff uses PostgreSQL's `statement_timestamp()` (one reading per statement) and a single named skew constant in `src/feed/maearth-query.sql`. Any `createdAt` that parses as a real future timestamp (2099, `9999-12-31T23:59:59Z`, or a value that lands beyond year 9999 after its offset) is excluded, **not** replaced by `indexed_at`; only an unparseable `createdAt`, or one before year 1, falls back, as above. An item whose only valid timestamp is a future `indexed_at` is also hidden. Hidden items are removed before the page limit is applied, so they never shorten a page or move the cursor. Because the cutoff moves with the clock, an item dated slightly in the future becomes visible once its time arrives, but only on a traversal that has not already paged past its position.

One parameterized statement handles scope, selection and pagination for either endpoint. Sort order is effective timestamp descending, URI descending. MaEarth views require no profile query, source-body hydration, repost-target or post-subject reads, API calls, or backfilling of dropped items. The only records read beyond the selected ones are `org.hypercerts.collection` records looked up by primary key in the same statement: the viewer's followed projects (to resolve scope) and the collections named by followed accounts' entity follows (to check they are projects). Hypercerts selection and its existing view remain unchanged.

### Query shape and performance

`src/feed/maearth-query.sql` resolves everything in one statement. Its shape is intended to avoid whole-collection JSON decoding where possible:

- The viewer's own follow and entity-follow records are read by `did` and decoded; the followed accounts and projects are `DISTINCT` and materialized with no cap. Followed projects resolve by exact-URI primary-key lookups.
- **Author-driven rows** (the viewer's and followed accounts' posts, follows, entity follows and reposts) are read with one `(did, collection)` probe per account and selected collection, and only those candidates are JSON-decoded, once. **That still means every selected-collection record of every followed account is read and decoded on every page:** the effective timestamp comes from the decoded JSON, so keyset pagination cannot skip rows before decoding. Per-page cost scales with the followed accounts' total history, not with the page size.
- **Target-driven rows** (other accounts' follows of followed accounts or projects, and other accounts' posts about followed projects) cannot be found by author. They are found by scanning the selected collection, decoding each record once behind a `MATERIALIZED` CTE, and keeping only rows that hit a followed target and are not already author-driven. **These branches still scan every record in their collections on every request.** Attachments can be large. They are skipped entirely when the corresponding target set is empty, and for any kind that the `kinds` filter excludes.
- The `kinds` filter is applied before any record is read: a single-kind request reads only that kind's collection (plus the viewer's graph and project lookups).
- Authored follow items must also resolve their project target, by one primary-key lookup per candidate.

The planner decides the physical plan. There is **no `EXPLAIN (ANALYZE, BUFFERS)` evidence on production-shaped data**, so no latency or capacity claim is made. Before any shared deployment, capture it against a copy with production-like row counts, large attachments, and the deployment's own `jit` setting. A local synthetic check suggests the estimated cost of this statement can exceed PostgreSQL's default `jit_above_cost`, in which case JIT compilation, not row processing, can dominate; confirm and, if needed, disable JIT for the feed's read-only role. The service never creates indexes: if the target-driven scans prove too costly, the follow-up is a HappyView-owned index or projection (for example by follow subject or by attachment subject), not a change here.

### Known limitations

- **Author-controlled timestamps within the skew.** Far-future items can no longer pin themselves to the top, but an item may still claim any time up to five minutes ahead of the database clock, and a backdated `createdAt` sorts wherever its author says. MaEarth merges by `createdAt`, so such an item can briefly float above its own gifts. Target-driven rows keep this open to any account that follows a followed account or project, or posts about a followed project. (Any account can likewise place a post about any project into its followers' feeds; MaEarth's own visibility filtering is the control.) Only the database clock is read. The five-minute skew assumes it is reasonably accurate; a database clock running more than that behind its writers would hide valid items.
- **The Hypercerts feed still has the far-future exposure.** `src/feed/feed-query.sql` accepts any valid in-range `createdAt`, including 2099, so a far-future item pins to the top of that feed until removed. Open question: decide whether the Hypercerts feed should adopt the same cutoff, which would change its public ordering semantics and its tests.
- `actorDid` only narrows the viewer's Following scope; it cannot serve a public profile page for someone the viewer does not follow.

### Not covered

- Gifts, donation rollups, For you discovery/fallback, funding rounds and unrestricted public profile feeds.
- MaEarth privacy, mutes, hidden posts, public-profile eligibility for reposts, announcements, organization/person distinctions, and attachment-to-project mapping. These require MaEarth's database; inclusion here does not imply visibility there.
- Reaction counts, viewer reactions, follower totals or Follow-button state.
- Production scale or latency guarantees. The 505-account check proves no truncation, not performance.
- Live PDS-issued JWTs and public DID resolution. Viewer binding is unit-tested only.
- Labels and moderation ingestion. MaEarth selection does not consume organization quality labels.
- A single cursor merging gifts with ATProto records: MaEarth still owns that merge and needs its own composite pagination strategy. Returning timestamps alone does not solve cross-source pagination.

## View feeds (`org.hypercerts.view.*`)

The view procedures serve the typed view contract over the same current HappyView state. They do not change the legacy `org.hypercerts.feed.*` procedures, which keep their existing request, response, and selection behavior. The shared `org.hypercerts.view.*` Lexicons are published by the Release workflow, with no beta namespace; see [docs/RELEASING.md](RELEASING.md#publishing-orghypercertsview-lexicons).

```text
POST /xrpc/org.hypercerts.view.getFeedSkeleton
POST /xrpc/org.hypercerts.view.getFeed
GET  /xrpc/org.hypercerts.view.describeViews
```

`getFeed` and `getFeedSkeleton` are POST procedures with optional AT Protocol service authentication. They share the legacy service-auth verifier, `lxm` endpoint binding, and process-local `jti` replay protection. `describeViews` is a public GET query with no authentication, no input, and no feed data query.

### Registered feeds

The registered feed ids are exact strings:

```text
certified-network
following-activity
```

The retired view ids `hypercerts`, `maearth`, `certified.network`, and `maearth.following`, and any unknown id, return `UnsupportedFeed`. Legacy `org.hypercerts.feed.*` ids are unrelated to these procedures.

### Request wrapper

Both POST procedures accept the same top-level wrapper:

```json
{
  "feedId": "certified-network",
  "viewerDid": "did:plc:...",
  "params": { "$type": "org.hypercerts.view.certifiedNetwork#networkParams" },
  "limit": 20,
  "cursor": "..."
}
```

- `feedId` selects a registered feed. Unknown and retired ids return `UnsupportedFeed`.
- `viewerDid` is top-level. Anonymous viewer-scoped requests must provide a syntactically valid DID; malformed or missing `viewerDid` values return `400 InvalidRequest`. A valid service-auth bearer token makes the verified issuer the viewer; `viewerDid` may then be omitted, but a supplied value must exactly match the issuer or the request returns `400 InvalidRequest`. Both registered feeds currently require a viewer.
- Present authorization is always verified. Malformed, expired, not-yet-valid, wrong-audience, wrong-endpoint, unresolved-issuer, incorrectly signed, or replayed tokens return `401 AuthenticationRequired` and never fall back to anonymous access. Replay state is the shared process-local `jti` map described above.
- Both registered feeds require `params` as a JSON object carrying the selected feed's feed-owned `$type` and only that feed's accepted fields. Missing or mismatched `$type`, unknown fields, missing required nested fields, non-object `organizationQuality`, and malformed request shapes return `400 InvalidRequest`. When the `params` object omits `$type`, the `400 InvalidRequest` message names the selected `feedId`, its expected `params.$type`, and its accepted params fields. Accepted-field parser failures—including wrong-typed accepted fields (for example `kinds: "cert"`, `trustedEvaluators: "did:..."`, `organizationQuality.allowed: "high-quality"`, or `organizationQuality.includeUnrated: "yes"`), unsupported values, invalid `actorDid`, and exceeded deduped caps—return `422 InvalidRequest`. Feed parameter parsers run before the generated lexicon check, so clients should rely on `InvalidRequest` plus the actionable message rather than the exact 400/422 split.
- `limit` defaults to 20. The generated input schema requires an integer from 1 through 100 (non-integer, below 1, or above 100 returns `400 InvalidRequest`), and the feed limit resolver rejects 51 through 100 with `422 InvalidRequest`. `cursor` is an opaque, feed-scoped string returned by a previous page.
- `org.hypercerts.view.certifiedNetwork#networkParams` accepts:
  - `kinds`: optional array of `cert`, `collection`, `project-with-cert`, `evaluation`, `measurement`, `endorsement`, or `update`. Omitted or empty means all supported kinds. Values are deduplicated before enforcing a maximum of 16 unique kinds (the current feed has seven).
  - `trustedEvaluators`: optional array of evaluator DIDs, deduplicated before enforcing a maximum of 64 unique DIDs.
  - `organizationQuality`: optional `{ allowed, includeUnrated }` object; both fields are required. `allowed` is an array of `high-quality`, `standard`, `draft`, and/or `likely-test` (known values only, deduplicated), and `includeUnrated` is a boolean.
- `org.hypercerts.view.followingActivity#followingParams` accepts:
  - `kinds`: optional array of `update`, `repost`, `project-follow`, or `account-follow`. Omitted or empty means all supported kinds. Values are deduplicated before enforcing the 16-kind cap (the current feed has four).
  - `actorDid`: optional syntactically valid DID that narrows activity within the viewer's Following scope; it does not turn the feed into a public profile feed.

`GET /xrpc/org.hypercerts.view.describeViews` returns every registered feed in registration order as `{ views: [...] }`. Each `viewInfo` carries required `id`, `requiresViewer`, `kinds`, `params` (an array of `{ name, description }` entries, with `name` excluding `$type`), and `recordTypes`, optional `description`, and optional `paramsType`, which is the full feed-owned params `$type` string (`org.hypercerts.view.certifiedNetwork#networkParams` for `certified-network` and `org.hypercerts.view.followingActivity#followingParams` for `following-activity`; omitted when a feed accepts no params). `recordTypes` lists the full `$type` strings of the shared and feed-owned custom record views the feed can return in `getFeed` `records[]`, sourced from the feed config's configured record views and including the `org.hypercerts.view.defs#recordViewBasic` fallback: `certified-network` reports `recordViewBasic`, `activityRecordView`, `collectionRecordView`, and `updateRecordView`; `following-activity` reports `recordViewBasic`, `updateRecordView`, and the shared `engagementView`.

### Responses

`getFeedSkeleton` returns ordered rows and an optional cursor:

```json
{
  "feed": [
    {
      "$type": "org.hypercerts.view.defs#itemView",
      "uri": "at://did:plc:.../org.hypercerts.claim.activity/3kpn",
      "cid": "bafyreia3tbsfxe3cc75xrxyyn6qc42oupi73fxiox76prlyi5bpx7hr72u",
      "kind": "cert",
      "actor": { "$type": "org.hypercerts.view.defs#accountRef", "did": "did:plc:..." },
      "sortAt": "2026-07-21T10:00:00.000000Z",
      "createdAt": "2026-07-21T10:00:00.000Z"
    }
  ],
  "cursor": "..."
}
```

`getFeed` returns the same `feed` rows plus page-level display views for the accounts and records those rows name:

```json
{
  "feed": [],
  "actors": [],
  "records": [],
  "cursor": "..."
}
```

- Rows are flat `itemView` or anchored `groupView` values with refs only (`accountRef`/`recordRef`). An `itemView` carries `uri`, `kind`, `actor` (`accountRef`), `sortAt`, and optional `cid`, `subject`, `context`, and `createdAt`. A `groupView` carries `kind`, exact `count`, an `anchor` (`actor` or `subject`), `actors` and optional `subjects` arrays of `{ ref }` members, `from` (oldest member `sortAt`), and `sortAt` (newest member `sortAt`, which is the group's position). The `feed` union is open; clients must tolerate unknown future variants.
- Grouping is service configuration per feed. Kinds not listed in the selected feed's grouping rules stay `itemView` rows. Grouped kinds collapse only consecutive runs of raw selected rows that share `kind`, the UTC hour bucket of `sortAt`, and the configured anchor ref. Splitting runs by key preserves stream order and cursor semantics. Both registered feeds group today: `certified-network` groups `endorsement` by actor + hour; `following-activity` groups `project-follow` and `account-follow` by subject + hour.
- `anchor: "actor"` means `actors` holds exactly the one shared actor ref and `subjects` holds the distinct varying item subject refs (omitted when no items have a subject). `anchor: "subject"` means `subjects` holds exactly the one shared subject ref and `actors` holds the distinct varying actor refs. A subject-anchored item with no usable subject stays an ungrouped `itemView`. When both arrays hold a single ref, `anchor` still names the configured shared anchor. Each array is deduplicated by ref kind plus DID/URI, ordered newest first, and capped at 10 refs by the service; `count` remains the exact number of collapsed items. The group's `from` is emitted even for one-item groups, where it equals `sortAt`.
- A group counts as one row toward `limit`, and the service caps each group at 200 items (default; configurable in feed config). Reaching the cap closes the group immediately, and a later row with the same key starts a new group. Each request reads at most 2000 raw rows (default; configurable). At a page boundary the service keeps scanning until the last returned group is proven complete by a different key, the group-size cap, or end-of-stream. If the scan budget is reached while a trailing group is still open, that incomplete group is dropped and returned on the next page; a page never splits a group.
- `getFeedSkeleton` performs one selection query and no actor or record hydration. `getFeed` performs the same one selection query plus at most two hydration batches regardless of page size: one actor batch and one record batch. For `following-activity`, the record batch is one combined record-and-engagement-count query; for `certified-network` it is one record query. A feed may supply its own single-batch record hydrator (`hydrateRecords`) that replaces the generic record batch and reads the records plus the extra data its custom record views need. If that feed hydrator rejects, the service falls back to the generic record reader for the page without custom record views. Empty selected pages skip both hydration batches; a non-empty page with missing or invalid record rows still runs them and returns fallback views. Hydration resolves only refs actually emitted in the final rows: item refs and URIs, plus the capped `actors` and `subjects` members a `groupView` actually emits; underlying grouped item URIs and refs beyond the cap are never requested. No gap-fill queries are issued. `getFeed` and `getFeedSkeleton` return identical `feed` rows and cursors.
- `actors` contains one `actorViewBasic` per named account DID, with optional `displayName` from a meaningful valid Certified profile within lexicon limits, optional `avatar` (a valid `org.hypercerts.defs#uri` or `org.hypercerts.defs#smallImage` source ref), optional `avatarUrl` (the ready-to-load display URL), and `isOrganization` from current `app.certified.actor.organization/self` presence. Handles are not exposed because this service has no handle source.
- `records` contains one view per named record URI, keyed by URI and appearing once. A feed-owned custom view is built first and validated against its generated Lexicon schema (it must match its configured `$type` and the requested `uri`); if it is missing, throwing, or invalid, the service falls back to the feed's configured shared typed view (`activityRecordView`, `collectionRecordView`, or `updateRecordView`), then to `recordViewBasic` with the requested ref/item CID when valid. `activityRecordView` and `collectionRecordView` require a usable title; `updateRecordView` carries optional title, description, image, and target fields. `recordViewBasic.image` accepts the union of the typed-view image variants: `#uri`, `#smallImage`, `#largeImage`, and `#smallBlob`. Feed-owned custom views are configured per feed with no shared feed-specific branches; for `following-activity`, the combined record-and-count batch emits the shared `org.hypercerts.view.defs#engagementView` when counts are available; see [engagement view](#engagement-view-following-activity). Invalid optional fields are omitted rather than failing the page. Shared record views never carry counts.
- Records and actors are keyed by URI and DID and appear once each. Ordering follows the raw stream (`sortAt` descending, then URI descending), with each group positioned at its newest member's `sortAt`. The cursor is unpadded base64url JSON version 1 scoped to the selected `feedId` and sits on the last consumed underlying item of the last emitted row (for a group, its oldest member). Malformed, legacy-format, or other-feed cursors return `InvalidCursor`. No raw source record JSON is returned, and no target-record previews or recursive hydration are performed.
- Both POST procedures validate their request and response against the generated `org.hypercerts.view.*` Lexicons. Output validation failures return `500 InternalError` without exposing internal details.

### Image and avatar URLs

View image fields are split into a source ref and a display URL:

- `actorViewBasic.avatar` and every view's `image` (`recordViewBasic`, `activityRecordView`, `collectionRecordView`, `updateRecordView`) are the source ref, kept as an escape hatch for a client that wants its own host or fallback. The source-ref unions are documented in the shared view Lexicons; only the typed-view image unions (`activityRecordView`, `collectionRecordView`, `updateRecordView`) are unchanged by this contract.
- Optional `avatarUrl` and `imageUrl` are ready-to-load display URLs. They are opaque: clients must not parse, rewrite, or assume their shape.
- A blob source gets a URL only when it already passes the service's image MIME and size checks: `{did}` is the blob owner (the actor DID for avatars, the record's AT-URI authority DID for record images) and `{cid}` is the blob ref CID. External `#uri` sources are kept as the ref; `…Url` is set only for an `https:` URI. `http:`, `data:`, other schemes, missing images, non-image or oversized blobs, and malformed refs produce no URL (invalid refs are omitted too).
- URLs are built from configured templates, not fetched, proxied, or resolved against a PDS. A display URL therefore depends on the configured external image host having the blob; the service never downloads or proxies image files.

`VIEW_IMAGE_URLS` configures both templates as one JSON object:

```json
{
  "avatar": "https://cdn.bsky.app/img/avatar_thumbnail/plain/{did}/{cid}@jpeg",
  "image": "https://cdn.bsky.app/img/feed_thumbnail/plain/{did}/{cid}@jpeg"
}
```

When the variable is unset or empty these defaults apply. When set, it must be valid JSON containing exactly both `avatar` and `image` non-empty URL templates; only `{did}` and `{cid}` placeholders are allowed and both are required. URLs must be `https:`, except `http:` is allowed only for loopback hosts (`localhost`, `127.0.0.1`, `[::1]`) for local development. Invalid values fail startup with an actionable error.

### Engagement view (`following-activity`)

`records[]` for `following-activity` still contains one view per named record URI, keyed by URI and appearing once; a repost item and its subject are separate named URIs, and each gets its own view. When the combined record-and-count batch succeeds, each named URI gets the shared `org.hypercerts.view.defs#engagementView`:

```json
{
  "$type": "org.hypercerts.view.defs#engagementView",
  "uri": "at://did:plc:.../org.hypercerts.context.attachment/3kpn",
  "cid": "bafyreia3tbsfxe3cc75xrxyyn6qc42oupi73fxiox76prlyi5bpx7hr72u",
  "likeCount": 2,
  "repostCount": 1,
  "replyCount": 3
}
```

- `uri` is required; `cid` is an optional CID string (format `cid`) and `likeCount`, `repostCount`, and `replyCount` are optional non-negative integers. A successful count batch returns an explicit count for every requested URI, using `0` only when no current refs match, and omits an individual count only when that count is unavailable (for example an invalid count value). Counts appear only in this shared view when a feed configures it; `itemView`, `recordRef`, and the other shared record views never carry counts, and there is no request flag to toggle counts.
- Counts are current HappyView state at response time, not a snapshot or history. They are only as complete as HappyView's `happyview_record_refs` projection: a source record whose refs were not written is not counted, and the service performs no ingestion or backfill.
- `likeCount` is the number of distinct source accounts with a current `app.certified.feed.like` record whose JSON `subject.uri` equals the target URI. `repostCount` is the number of distinct source accounts with a current `app.certified.feed.repost` record whose JSON `subject.uri` equals the target URI. Unrelated refs such as `via` targets do not count.
- `replyCount` is the number of current direct comment records: `org.hypercerts.context.attachment` records whose JSON `contentType` is `"comment"` and whose `subjects` array contains an object whose `uri` equals the target URI. Every matching comment record counts, not distinct authors, so two comments from the same author count twice; a comment listing the target twice counts once. Replies to replies list the parent comment URI in `subjects`, not the original URI, so they do not inflate the original's count.
- Malformed source JSON is ignored, a missing source row contributes no count, and a requested target record URI with no current `happyview_records` row still gets an `engagementView` whose counts come from current refs (a count is zero only when no matching ref exists); only `cid` falls back to the requested/ref CID.
- If an individual count is unavailable or invalid for a URI, the page never fails: that count is omitted and the URI still gets its `engagementView`, with only `cid` falling back to the requested/ref CID. Only when the combined record/count batch rejects does the service fall back to the generic record reader for the page, skip the custom engagement view, and return configured shared typed views when valid or `recordViewBasic` with any valid requested/ref CID; it issues no extra query to retry or refill.

Error names stay stable across the view procedures: `InvalidRequest`, `UnsupportedFeed`, `InvalidCursor`, `AuthenticationRequired`, and `InternalError`. Treat `InvalidRequest` plus its actionable message as the stable contract; the 400/422 split reflects current validation order.

- `400 InvalidRequest`: malformed JSON or request shape, missing/malformed/mismatched `viewerDid`, missing/mismatched `params.$type`, unknown request or params fields, missing required nested fields, non-object `organizationQuality`, or `limit` outside the generated schema bounds (non-integer, below 1, or above 100).
- `422 InvalidRequest`: accepted-field parser failures, including wrong-typed accepted fields (for example `kinds: "cert"`, `trustedEvaluators: "did:..."`, `organizationQuality.allowed: "high-quality"`, or `organizationQuality.includeUnrated: "yes"`), unsupported `kinds` or quality values, invalid `actorDid`, exceeded deduped caps, or `limit` from 51 through 100.
- `400 UnsupportedFeed`: unregistered or retired `feedId`.
- `400 InvalidCursor`: malformed, legacy-format, or other-feed cursor.
- `401 AuthenticationRequired`: present invalid, expired, wrong-audience, wrong-endpoint, unresolved-issuer, or replayed service-auth bearer.
- `503 InternalError`: the shared service-auth replay store is at capacity; retry later with a fresh token.
- `413 InvalidRequest`: request body over 64 KiB. Wrong HTTP methods return `405` with `Allow`. Output validation failures return `500 InternalError` without exposing internal details.

Legacy `/xrpc/org.hypercerts.feed.*` routes, schemas, statuses, and behavior are unchanged.
