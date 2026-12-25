# Database contract

The feed service reads HappyView's current PostgreSQL state directly. HappyView owns the tables, migrations, indexes, and ingestion. This document describes the schema and current-state semantics consumed by independently deployed repositories; it does not make this service an ingestion owner.

## Readiness and compatibility

`/ready` checks that PostgreSQL is reachable, supports `pg_input_is_valid`, and is running with a read-only session. It does not check HappyView tables or columns, migration history, subscription health, label completeness, backfill state, or ingestion freshness. Schema mismatches fail the feed query or the explicit integration preflight, not readiness.

PostgreSQL 16 or newer is required because the feed query uses `pg_input_is_valid` to guard casts from HappyView's TEXT-backed JSON records and timestamp fields.

## Runtime schema

The service reads these HappyView-owned tables in `public`:

```text
happyview_records.uri          text, primary key
happyview_records.did           text
happyview_records.collection    text
happyview_records.rkey          text
happyview_records.record        text (JSON-encoded record)
happyview_records.cid           text
happyview_records.indexed_at    text, nullable (timestamp text)
happyview_records.created_at    text (timestamp text)

happyview_labels.src            text
happyview_labels.uri            text
happyview_labels.val            text
happyview_labels.cts            text (timestamp text)
happyview_labels.exp            text, nullable (timestamp text)

happyview_record_refs.source_uri text, references happyview_records.uri
happyview_record_refs.target_uri text
happyview_record_refs.collection text (source record collection)
```

`happyview_labels` has a primary key on `(src, uri, val)`. `happyview_record_refs` has a primary key on `(source_uri, target_uri)`, a foreign key from `source_uri` to `happyview_records.uri` with `ON DELETE CASCADE`, and an index on `(target_uri, collection)`. HappyView fills one row for every `at://` string found anywhere in a source record: `source_uri` is the referencing record, `collection` is that source record's collection, and `target_uri` is the referenced URI. It is current state, rewritten when a source record changes and removed through the cascade when a source record is deleted. A refs row therefore proves only that the source record mentions the target URI somewhere, not why.

The feed does not read an `actor` table. Record reads use `uri`, `did`, `collection`, `record`, `cid`, and `indexed_at`; `created_at` is HappyView's database-ingestion timestamp and is not a feed timestamp. The integration fixture uses `rkey` and supplies a TEXT `created_at` value because the migration removes its default.

The adapter expects HappyView's prefixed table names. Migration `20260318000000_uuid_to_text.sql` converts record JSON and the relevant timestamps to TEXT. `20260325000000_text_to_timestamptz.sql` is explicitly a no-op; later migrations add an index or rename the tables to `happyview_records` and `happyview_labels` without restoring native types. This repository must not apply those migrations, create compatibility views, or write to the production database.

## Read-only access

Use a dedicated role with `SELECT` only on the three runtime tables. `default_transaction_read_only=on` is defense in depth, not a replacement for grants.

```sql
CREATE ROLE hypercerts_feed_reader LOGIN PASSWORD '<managed-secret>';
GRANT CONNECT ON DATABASE happyview TO hypercerts_feed_reader;
GRANT USAGE ON SCHEMA public TO hypercerts_feed_reader;
GRANT SELECT ON TABLE public.happyview_records, public.happyview_labels, public.happyview_record_refs
  TO hypercerts_feed_reader;
ALTER ROLE hypercerts_feed_reader SET default_transaction_read_only = on;
```

Before configuring `DATABASE_URL`, verify using that login that it can connect, select all three tables, and reports a read-only session. Keep the database private to the service network.

## Feed records and identity

Feed selection reads current rows from `happyview_records`. The service does not query PDS, AppView, HappyView APIs, or actor-status tables. A missing source row produces no feed event; there is no history or snapshot guarantee across requests. Because rows are keyed by URI and hold only the current version of each record, strong references from other records match by URI. A strong reference must still carry a URI and a present, non-empty CID string of at most 512 characters; its stored CID is not compared with the current row, so it can be stale after an edit.

The supported source collections are listed below. `app.certified.graph.entityFollow` and `app.certified.feed.repost` are read only by the experimental MaEarth feed (see [the MaEarth section of the API reference](api.md#maearth-following-feed-experimental)). MaEarth also reads `app.certified.graph.follow`, `org.hypercerts.context.attachment` and `org.hypercerts.collection`, which the Hypercerts feed uses too; the remaining collections serve only the Hypercerts feed.

```text
app.certified.graph.follow
app.certified.graph.entityFollow
app.certified.feed.repost
app.certified.actor.organization
app.certified.actor.profile
app.certified.badge.award
app.certified.badge.definition
app.certified.badge.response
org.hypercerts.claim.activity
org.hypercerts.collection
org.hypercerts.context.evaluation
org.hypercerts.context.measurement
org.hypercerts.context.attachment
```

Hydration makes one later batch query for the current `app.certified.actor.profile/self` row of each requested DID. A valid, meaningful Certified profile can supply the display name and avatar; otherwise the actor summary contains only the DID. The service does not join HappyView handles or `app.bsky.actor.profile` records. Missing profile rows do not remove feed items; identity-query failures fail the hydrated request. Empty or entirely invalid selected pages skip identity retrieval.

## Query ownership and page semantics

The legacy Hypercerts feed owns one parameterized statement in `src/feed/feed-query.sql` for both skeleton and hydrated pages. `src/feed/query.ts` owns the fixed bind order, row mapping, cursor codec, and exact-source invariants. `src/feed/registry.ts` and `src/feed/sql-feed.ts` own dispatch and shared SQL-feed execution policy.

The statement performs these steps:

1. Resolve the viewer's current Certified follows.
2. Resolve valid account-subject awards from configured trusted evaluators, using the same award rules as visible endorsement events.
3. Union and deduplicate the scope, then remove the viewer.
4. Identify organizations by the exact current `app.certified.actor.organization/self` URI and collection.
5. Apply the optional trusted quality-label policy to the complete resolved scope.
6. Materialize that full scope for project pairing and event selection.
7. Pair collections with their referenced activities by URI before kind filtering and pagination.
8. Select eligible current records, classify them, apply the kind filter and keyset cursor, and order by effective timestamp descending then URI descending.
9. Select `limit + 1` metadata rows. For hydrated mode only, join those page rows back to `happyview_records` by exact URI, CID, and collection to obtain source JSON.

Every caller-controlled SQL value is bound. TEXT-backed JSON is decoded only in per-consumer guarded projections; no whole-table JSON conversion is materialized, and source text is not carried through candidate sorting. Metadata and source-aware pages execute the same statement once; the final source join retrieves raw source text after pagination, so selection and source retrieval share one PostgreSQL statement snapshot. The adapter decodes only those selected source values; malformed source JSON is treated as invalid and hydration omits it without refilling the page. A missing or mismatched source join is an internal invariant failure.

Skeleton pages expose URI-only subjects. Hydrated pages validate the selected source values, omit invalid values without refilling the page, and preserve the cursor for the selected source page. With at least one valid source, hydration performs one identity batch regardless of page size. Source JSON, CIDs, internal timestamps, and redundant actor DIDs are not returned.

## View feeds and following-activity engagement counts

The view feeds under `views/<feed>/query.sql` own their selection and fixed bind order; `views/<feed>/config.ts` owns parsing, row mapping, grouping, record-view configuration, and any feed-owned hydration hook. Feed folders are kebab-case: the feed id equals the folder name, the feed lexicon id is `org.hypercerts.view.<camelCase folder>`, and `paramsType` references a def in that folder's `lexicon.json`; discovery and build checks enforce this. `src/views/sql-feed.ts` owns shared cursor, grouping, and execution policy; `src/views/registry.ts` owns dispatch; `src/views/service.ts` owns hydration orchestration. `src/views/registered.ts` is generated from the discovered `views/<feed>/` folders and is never hand-edited.

`getFeedSkeleton` executes the feed selection statement once and performs no hydration. `getFeed` executes that selection once and adds at most two hydration batches, independent of page size: one actor batch for the requested DIDs (`src/views/actor-reader.ts`) and one record batch for the requested URIs (`src/views/record-reader.ts`). A feed may supply `hydrateRecords` in its config to replace the generic record batch with one feed-owned batch that reads both current records and any extra data its custom record views need. `following-activity` supplies that hook (`views/following-activity/engagement-reader.ts`), reading records and `happyview_record_refs` engagement counts in one statement, and validates its engagement view against the shared generated `org.hypercerts.view.defs#engagementView` schema. If the feed hydrator rejects, the service falls back to the generic record reader for the page and skips custom record views. Empty selected pages skip hydration; a non-empty page with missing or invalid record rows still runs the hydration batches and returns fallback views. Hydration resolves only refs emitted in final rows and capped group arrays. Record views are chosen by feed config: a valid custom view first, then the configured shared typed view (`activityRecordView`, `collectionRecordView`, or `updateRecordView`), then `recordViewBasic` with any valid requested/ref CID.

Following-activity engagement counts are current state at response time, not a snapshot or history. The combined query starts from `happyview_record_refs` using the requested target URIs and static collection literals (`app.certified.feed.like`, `app.certified.feed.repost`, `org.hypercerts.context.attachment`), then joins current `happyview_records` sources. The `target_uri = ANY($1::text[])` filter and collection list are designed to use the `(target_uri, collection)` index. The query has no per-URI `LIMIT`: every current matching ref for the requested page URIs is counted, while the requested URI array itself is bounded by the refs emitted in that page. Because HappyView records every `at://` string found anywhere in a source record, the query re-checks the defining field before counting:

- **Likes and reposts** count distinct source account DIDs (`happyview_records.did`) whose current record in the matching collection has `subject.uri` equal to the target URI. Unrelated `via` or other refs do not inflate counts.
- **Replies** count distinct source comment record URIs in `org.hypercerts.context.attachment` whose JSON `contentType` is `'comment'` and whose `subjects` array contains an object whose `uri` equals the target URI. Every matching direct comment counts, not distinct authors, so two comments from the same author count twice and a comment listing the target twice counts once. Replies to replies list the parent comment URI rather than the original URI and are excluded from the original count.
- **Malformed JSON** is guarded with `pg_input_is_valid(source.record, 'jsonb')` before casting and behaves as absent. A source row missing from `happyview_records` contributes no count; a requested target record missing from `happyview_records` still gets an `engagementView` whose counts come from current refs when the query succeeds (a count is zero only when no matching ref exists), with only `cid` falling back to the ref/requested CID.
- **Completeness and fallback.** Counts are only as complete as HappyView's `happyview_record_refs` projection; a source record whose refs were not written is not counted. A successful count batch returns an explicit count for every requested target URI, using `0` when no refs match and omitting an individual count only when it is unavailable. If the combined query fails, the page never fails: it falls back to the generic record reader and configured shared record views without custom views, and issues no extra query to retry or refill.

## Experimental MaEarth selection

`src/feed/maearth-query.sql` reads current `org.hypercerts.context.attachment`, `app.certified.graph.follow`, `app.certified.graph.entityFollow`, `app.certified.feed.repost` and `org.hypercerts.collection` records. Its viewer graph, project resolution, event selection, timestamp normalization and keyset pagination share one statement. Both endpoints use the same selection; source-aware mode projects only MaEarth merge metadata from that statement, not raw source JSON. It requires no source rejoin, profile batch, quality labels or API calls. Beyond the selected records it reads only `org.hypercerts.collection` records by primary key: the viewer's followed projects (to resolve scope) and the collections named by followed accounts' entity follows (to check they are projects); it never reads repost targets or post subjects. The Hypercerts exact-source/hydration rules above remain specific to the Hypercerts algorithm.

**Operator prerequisite.** The service never ingests. HappyView must have the lexicons for all five collections above installed and subscribed, and the records backfilled. A missing lexicon, subscription or backfill silently yields no rows for that kind or project; `GET /ready` does not detect it. Enable the feed with `MAEARTH_FEED_ENABLED=true` only after confirming this.

Read rules specific to this feed:

- **Record shape.** `$type` must equal the row's collection for attachments, follows, entity follows and reposts. Invalid JSON is absent.
- **Projects.** A project is a current `org.hypercerts.collection` row, found by exact URI in the same statement, whose guarded-parsed JSON `type` is `'project'`. Missing, unparseable and other-typed (`favorites`, `portfolio`, `program`, absent) rows are not projects. The collection record's own `$type` is not checked.
- **Direct follows only.** `via` must be absent or JSON `null` on `app.certified.graph.follow` and `app.certified.graph.entityFollow`, both when resolving the viewer's scope and when selecting follow items.
- **Posts about projects.** A post's `subjects[].uri` must equal a followed project's collection URI or an `org.hypercerts.claim.activity` URI in that collection's current `items[].itemIdentifier.uri`. Matching is by URI only, never CID.
- **Timestamps.** The effective timestamp must be 0001-01-01T00:00:00Z or later. An unparseable `createdAt`, or one before year 1 in UTC, falls back to `indexed_at` under the same guards; if that is also before year 1 or invalid the row is excluded. A row whose effective timestamp is later than the database's `statement_timestamp()` plus five minutes is excluded and never re-dated, so returned values never exceed year 9999: a `createdAt` that parses as a real future timestamp, including one beyond year 9999 after its offset, does not fall back to `indexed_at`. The Hypercerts feed applies no such cutoff.
- **Repost targets.** A repost's `subject.uri` must be an `org.hypercerts.context.attachment` AT-URI that passes output validation: a record key of 1–512 characters that is neither `.` nor `..`, and an authority DID of at most 2048 characters. Its `subject.cid` must be a non-empty string. Other reposts are excluded, so a malformed target cannot fail a page.
- **Follow targets.** `projectFollow` rows return the followed project URI (the `subject.uri` that resolved to a project) and `accountFollow` rows the followed DID (the follow `subject`), both from the records already read. A follow `subject` longer than 2048 characters is not a DID and is excluded.
- **Reads.** Author-driven rows are read by `(did, collection)`; target-driven rows (strangers' follows of followed accounts or projects, and posts about followed projects) scan the selected collections. See [MaEarth query shape](api.md#query-shape-and-performance) for limits. The service creates no indexes.

## Organization-quality labels

Only label sources in `TRUSTED_QUALITY_LABELER_DIDS` participate. The feed matches organization labels to the bare DID in `happyview_labels.uri`; record AT-URIs do not match. The recognized values are `high-quality`, `standard`, `draft`, and `likely-test`.

HappyView stores a positive current-state projection keyed by `(src, uri, val)`. A received negation deletes the matching row. The projection has no `neg` column, label CID, or history, so the service cannot evaluate negation ordering, recover prior labels, distinguish CID-specific label events, or prove that all labels have been ingested. A row means only that HappyView currently projects that source, subject, and value.

`cts` and `exp` are TEXT values converted from the label event's PostgreSQL timestamps. Both must have a complete, finite timestamp shape: RFC3339 with a timezone, or the legacy PostgreSQL `timestamptz::text` form (`YYYY-MM-DD HH:MM:SS[.fraction]±HH[:MM[:SS]]`). SQL checks the shape, validates with `pg_input_is_valid`, and rejects nonfinite values before casting. `cts` is validated but does not order labels; an absent `exp` is active, a valid future expiry is active, and malformed, date-only, nonfinite, or elapsed expiries are ignored. Invalid `cts` rows are ignored. Values outside the recognized quality set do not count as active known labels in this feed version.

When an organization-quality policy is supplied, an organization with any active trusted recognized label is included only if at least one such value is allowed. `includeUnrated` applies only when there is no active trusted recognized label; it does not admit an organization that has an active but disallowed recognized label. Non-organizations bypass the organization-quality filter.

The PostgreSQL integration fixture inserts synthetic `happyview_labels` rows directly. This tests feed policy against the projection schema, not label ingestion. The suite does not prove that a real label stream is connected, current, or complete. HappyView's labeler client validates TLS using standard Web PKI roots; a self-signed local mock cannot feed labels through the real subscription. Do not describe fixture-loaded labels as labels ingested from a real HappyView stream.

## Record timestamps, ordering, and cursors

For each record, the effective feed timestamp is a valid top-level JSON `createdAt` when present, otherwise `happyview_records.indexed_at`. Both `record` and `indexed_at` are TEXT. Each consuming SQL projection validates JSON text with `pg_input_is_valid(..., 'jsonb')` before casting; invalid JSON behaves as absent for selection and timestamp extraction. The service accepts `createdAt` only in its complete RFC3339 timestamp form, rejects the unknown-offset marker `-00:00`, validates it before casting, and safely falls back to `indexed_at` when missing, malformed, or unsupported. The `indexed_at` fallback accepts complete RFC3339 or legacy PostgreSQL `timestamptz::text` values as described above; shape, input validity, and finiteness are checked before casting. Null, malformed, date-only, and nonfinite fallback timestamps make the record ineligible unless a valid JSON `createdAt` supplies the effective time. Timestamp ordering and latest-response tie-breaking compare parsed timestamp values, never TEXT lexically. HappyView's `created_at` is not used.

The same effective timestamp drives feed ordering, cursor values, collection/activity pairing, and latest endorsement-response ordering. Latest response ordering uses parsed effective timestamp first, parsed `indexed_at` second, then URI descending. Malformed response JSON or timestamps cannot abort the feed query; unusable responses are ignored. Feed ordering is:

```text
effective timestamp DESC, URI DESC
```

Cursor version 1 is unpadded base64url JSON containing exactly `{ version: 1, feedId, value: { value, uri } }`. The cursor is scoped to the selected feed and records the last selected source row before hydration. Its descending keyset predicate is:

```sql
effective_at < position.value
OR (effective_at = position.value AND uri < position.uri)
```

Pagination is deterministic for each query but does not create a snapshot across separate requests while HappyView state changes.

## Project pairing

A collection and activity produce one `project.created_with_cert` event only when they have the same DID, the collection item is a valid strong reference (URI plus a present, non-empty CID string of at most 512 characters) whose URI resolves to the current activity, and their effective timestamps differ by strictly less than 60 seconds. HappyView stores only the current activity at each URI, so the reference's CID is not compared with the activity row; an activity edited after the item was written still pairs. Legacy `project.created_with_cert` emits no paired-activity CID; the `certified-network` view feed's `project-with-cert` subject ref uses the current activity row's CID. Pairing is computed before kind filtering or pagination; paired activities remain suppressed on later pages.

## Endorsement selection

Evaluator expansion and visible endorsement events share one SQL rule. An award must have an account subject typed as `app.certified.defs#did`, a valid subject DID, and a non-self issuer. Its badge strong reference must carry a URI and a present, non-empty CID string of at most 512 characters and match the current definition URI; the definition must be an endorsement. HappyView stores only the current definition at that URI, so the reference's CID is not compared with the definition row; the current definition's `badgeType` and `allowedIssuers` apply. If `allowedIssuers` is present, it must be an array containing the exact issuer DID; malformed values fail closed. The latest non-empty subject-authored response whose `badgeAward` strong reference carries a URI and a present, non-empty CID string of at most 512 characters and matches the award URI controls activity. The CID is not compared because an award edit can leave the response's stored CID stale; only `rejected` deactivates it, and no response leaves it active. Record-target awards do not expand or expose an account endorsement. The service does not use derived endorsement adjacency data.

## Schema preflight and integration tests

Run the behavior suite on an explicitly selected, empty, disposable PostgreSQL database. It creates the minimal HappyView-shaped tables if absent and inserts synthetic records and labels; it does not drop or truncate existing tables. Never target a shared, staging, or production database.

To check an isolated database already migrated with HappyView's schema before running the same suite:

```bash
TEST_DATABASE_URL='postgresql://postgres:postgres@localhost:5432/happyview_feed_test' \
  npm run test:integration:happyview
```

The command requires `psql`, checks PostgreSQL 16+ and the table columns used by the contract, and then runs `npm run test:integration`. It does not apply migrations. The suite's direct SQL fixture loading does not exercise HappyView's record or labeler ingestion path.

## Performance ownership

Before production traffic, measure the query against production-shaped data with `EXPLAIN (ANALYZE, BUFFERS)` for small and large follow scopes, evaluator expansion, organization-quality filtering, and both metadata and source-aware modes. For the view feeds, measure selection and the combined record/engagement batch, verifying that the count query uses the `happyview_record_refs` `(target_uri, collection)` index and that hydration batches stay bounded to requested DIDs/URIs. Verify that the legacy source JSON join remains after pagination and that the identity query stays bounded to requested DIDs. HappyView owns indexes and query-plan changes; do not add migrations or indexes from this repository.
