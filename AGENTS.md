# Hypercerts Feed Service agent guide

## Read this first

This repository is a standalone, read-only TypeScript service exposing five XRPC procedures with optional AT Protocol service authentication:

```text
POST org.hypercerts.feed.getFeedSkeleton
POST org.hypercerts.feed.getFeed
POST org.hypercerts.view.getFeedSkeleton
POST org.hypercerts.view.getFeed
GET  org.hypercerts.view.describeViews
```

The legacy procedures return URI-only generic feed subjects and hydrated generic feed entries with validated feed-specific views and actor summaries. The view procedures serve the typed `org.hypercerts.view.*` contract from per-feed folders: registered `certified-network` and `following-activity`, flat `itemView`/`groupView` rows, optional page-level `actors` and `records` hydration, typed record views, and the shared `engagementView` counts. `describeViews` is public and lists the same registry without authentication or feed data queries. The shared `org.hypercerts.view.*` Lexicons are published by the Release workflow (see `docs/RELEASING.md`), with no beta namespace. HappyView is the database owner. The service reads its current PostgreSQL state directly; it does not ingest, write records, own migrations, cache feed results across requests, call HappyView/PDS/AppView APIs, download blobs, hydrate target records, or provide immutable history. Optional service auth verifies the issuer's `#atproto` signing key, audience, expiry, endpoint binding, and DID document over a bounded secure resolver; the verified issuer, never the body, supplies an authenticated viewer. It retains only bounded, process-local replay-protection state through the JWT `jti`, shared by legacy and view procedures; that state is not a feed-result cache.

**Experimental MaEarth carve-out.** When `MAEARTH_FEED_ENABLED=true` (default off) the service also registers `org.hypercerts.feed.defs#maearthFeed` (`src/feed/maearth.ts`, `src/feed/maearth-query.sql`, the MaEarth section of `docs/api.md`). It is the only feed that exposes its effective sort timestamp, and its `getFeed` entries carry a metadata-only `maearthFeedView` (`kind`, `createdAt`, the item record's optional `cid` and author `actorDid`, and exactly the optional target for its kind: `repostedPostUri`, `followedProjectUri` or `followedDid`) instead of a hydrated view, with no identity batch. It also hides rows whose effective timestamp is later than the database's statement time plus five minutes (excluded, never re-dated); the Hypercerts feed has no such cutoff. Its skeleton stays URI-only. Every invariant below that mentions timestamp exposure, views, hydration or "classification metadata" describes the Hypercerts feed unless it says otherwise. MaEarth does not relax read-only, one-statement, cursor, or error-safety rules. Its only reads beyond the selected records are primary-key lookups of `org.hypercerts.collection` records, in the same statement: the viewer's followed projects (to resolve scope) and the collections named by followed accounts' entity follows (to check they are projects); it never reads repost targets or post subjects, and it hydrates nothing. Do not "fix" MaEarth toward the Hypercerts shape, or the reverse, without updating both documents.

Use **npm**, not pnpm. `package-lock.json` is authoritative. Node.js 22.19+ is supported; CI and Docker use Node.js 24. PostgreSQL 16+ is required.

Before changing feed behavior, read together:

- `src/feed/feed-query.sql` — primary selection, classification, ordering, pagination, and same-statement source contract
- `src/feed/query.ts` — registered HappyView-backed Hypercerts feed definition, fixed SQL bind order, row mapping, and source invariants
- `src/feed/registry.ts` and `src/feed/sql-feed.ts` — feed dispatch plus shared parsing, cursor, execution, pagination, and metrics policy
- `test/feed.integration.test.ts` — cross-table, source-mode, and pagination invariants
- `docs/database-contract.md` — HappyView schema, current-state, and label-projection contract
- for the MaEarth feed, in addition to the shared `src/feed/registry.ts` and `src/feed/sql-feed.ts`: `src/feed/maearth-query.sql`, `src/feed/maearth.ts`, `test/maearth.integration.test.ts`, and the MaEarth section of `docs/api.md`
- for view feed behavior: `lexicons/org/hypercerts/view/**/*.json`, `views/<feed>/{config.ts,query.sql,lexicon.json}`, `src/views/{registry,request,params,sql-feed,grouping,service,actor-reader,record-reader,record-views,actor-views,item-view,refs,types,view-types}.ts`, `src/api/view-*.ts`, `test/view-*.test.ts`, `scripts/smoke-views.mjs`, and the View feeds section of `docs/api.md`

## Commands

```bash
npm install                    # local setup; use npm ci for a clean reproducible install
npm run dev                    # watch TypeScript and all feed SQL (src/feed/*.sql, views/*/query.sql)
npm run codegen                # regenerate ignored Lexicon TypeScript and the view feed registry
npm run lint                   # codegen via prelint, then strict typed ESLint
npm run lint:fix               # apply ESLint autofixes
npm run format                 # format maintained TS/MJS/MD/YAML/JSON files
npm run format:check           # verify Prettier formatting
npm run changeset              # add a versioned release-note fragment
npm run changeset:empty        # add a no-version-bump fragment
npm run check                  # strict TypeScript check
npm test                       # unit tests; equivalent to npm run test:unit
npm run build                  # codegen, compile to dist/src, copy SQL, verify view feeds, smoke-load production adapters
npm run smoke:views            # after build; requires SMOKE_DATABASE_URL (disposable DB)
node scripts/publish-lexicons.mjs plan  # read-only preview of org.hypercerts.view.* network publication
```

Integration tests require an explicitly chosen empty disposable PostgreSQL 16+ database:

```bash
TEST_DATABASE_URL='postgresql://...' npm run test:integration
```

To test against an isolated database already migrated with HappyView's schema:

```bash
TEST_DATABASE_URL='postgresql://...' npm run test:integration:happyview
```

Never target a shared, staging, or production database. The suite creates contractual tables and rows but does not drop or truncate existing tables. `test:integration:happyview` requires `psql`, checks the HappyView columns used by the service (including `happyview_record_refs`, its primary key, and its `(target_uri, collection)` index), then runs the behavior suite. The suite writes synthetic records and labels and does not apply migrations. It does not test real record or label ingestion; never target a shared, staging, or production database.

`npm run smoke:views` boots the built `dist/src/server.js` against a disposable PostgreSQL 16+ database in `SMOKE_DATABASE_URL` (required; `DATABASE_URL` is intentionally ignored because the smoke test creates tables and inserts synthetic rows), creates minimal HappyView tables if absent, seeds synthetic records, exercises `describeViews`, `getFeed`, `getFeedSkeleton`, grouping including raw-row scan-budget fallback, typed/engagement views, cursors, and errors over HTTP, then cleans seeded rows. Never point it at a shared, staging, or production database.

CI runs:

```text
npm ci -> npm run codegen -> npm run lint -> npm run format:check -> npm run check -> npm test -> npm run test:integration -> npm run build -> npm run smoke:views
```

Exact-commit release validation in `.github/workflows/release.yml` runs the same chain through `npm run build` without `npm run smoke:views`; only CI runs the views smoke test.

`npm run lint` also regenerates ignored Lexicon TypeScript through its `prelint` hook, so typed lint works from a fresh checkout. ESLint prohibits inline configuration (including disable comments) globally and bans `@ts-expect-error`, `@ts-ignore`, and `@ts-nocheck` in maintained TypeScript. ESLint excludes generated Lexicons, build output, coverage, dependencies, pinned external Lexicons, and release changelogs. Prettier formats maintained TypeScript, MJS, Markdown, YAML, project configs, and project-owned feed Lexicons; `.prettierignore` excludes generated output, external pinned Lexicons, the lockfile, and release changelogs. SQL, Bruno `.bru`, shell, Dockerfile, and environment files are not formatted by these commands.

Follow existing code style: ESM, NodeNext `.js` import suffixes, single quotes, no semicolons, narrow interfaces, and no unrelated reformatting. Use `npm run format` only for the maintained file set listed above; never format generated or pinned external artifacts.

## Architecture and ownership

Skeleton call stack:

```text
src/server.ts
  -> src/app.ts
  -> src/api/get-feed-skeleton.ts
  -> FeedService
  -> FeedRegistry.loadPage(metadata)
  -> registered HappyView-backed SQL feed
  -> src/feed/feed-query.sql, source mode disabled
  -> Database
```

Hydrated call stack:

```text
src/server.ts
  -> src/app.ts
  -> src/api/get-feed.ts
  -> HydratedFeedService
  -> FeedRegistry.loadPage(with-source)
  -> registered HappyView-backed SQL feed
  -> src/feed/feed-query.sql, source mode enabled
  -> validateFeedRecord(), dropping invalid selected sources
  -> IdentityReader.getByDids()
  -> validateCertifiedProfile()
  -> buildActorSummary() / buildFeedItemView()
```

View feed call stack:

```text
src/server.ts
  -> src/app.ts
  -> src/api/view-get-feed-skeleton.ts / view-get-feed.ts / view-describe-views.ts
  -> ViewFeedSkeletonService / ViewHydratedFeedService
  -> ViewFeedRegistry.loadPage(request)
  -> registered views/<feed>/config.ts + views/<feed>/query.sql
  -> groupViewFeedRows() (grouped feeds)
  -> ViewActorReader + ViewRecordReader or feed hydrateRecords hook (getFeed only)
  -> generated org.hypercerts.view.* output validation
```

Ownership:

- `src/server.ts` is the composition root. It creates the registered Hypercerts feed, one legacy feed registry, separate legacy endpoint services, one identity adapter, the registered view feed registry (`certified-network`, `following-activity`), view skeleton/hydrated services with actor/record/engagement adapters, and the configured optional service-auth verifier; that verifier owns one replay map shared by legacy and view procedures. It also owns listener settings, initial readiness, and graceful shutdown.
- `src/app.ts` is the fetch-compatible boundary. It owns fixed route metadata, POST enforcement, the 64 KiB body limit, malformed JSON, routed validation messages, and bounded request metrics.
- `src/api/get-feed-skeleton.ts` and `src/api/get-feed.ts` register the procedures, run generated output validation inside the error boundary, and translate expected `FeedError` values.
- `src/feed/service.ts` projects registry-selected metadata rows into the public skeleton. It does not own dispatch, cursor, or pagination policy.
- `src/feed/registry.ts` owns `feedId` dispatch, feed/params compatibility checks, and the shared metadata/source page interface used by both endpoint services.
- `src/feed/sql-feed.ts` owns feed-specific parameter parsing and normalization calls, feed-scoped cursor decoding, one query execution/timing, `limit + 1` trimming, result metrics, source-mode enforcement, and next-cursor creation.
- `src/feed/query.ts` registers the current HappyView-backed Hypercerts feed and owns its generated parameter parsing, fixed SQL bind order, metadata/source row mapping, and explicit query invariants.
- `src/feed/feed-query.sql` owns scope resolution, quality and endorsement rules, project pairing, classification, ordering, keyset pagination, and the conditional post-pagination source join.
- `src/feed/maearth.ts` and `src/feed/maearth-query.sql` register the optional MaEarth feed: parameter parsing, fixed bind order, row mapping, and one statement that resolves the viewer graph, project records, selection, timestamp bounds, the future-dated cutoff and keyset pagination. `MaearthFeedService` projects its source-mode rows into metadata views.
- `src/hydration/router.ts` maps feedIds that own their row kinds (MaEarth) to their own hydrator; every other feedId reaches `HydratedFeedService`, which throws an internal error on a row kind it does not serve instead of dropping it.
- `src/hydration/service.ts` directly coordinates source validation, omission of invalid selected sources, DID discovery, at most one identity batch, identity projection, total view construction, and output ordering. It must not call the public skeleton service.
- `src/hydration/identity.ts` owns the batched current Certified-profile query and returns one context per requested DID.
- `src/hydration/validation.ts` owns strict source/profile validation. `src/hydration/views.ts` owns pure identity precedence and kind-specific view construction. Neither performs I/O.
- `views/<feed>/` owns one feed's id, description, `requiresViewer`, accepted params and parser, grouping config, record views, feed lexicon, fixed SQL bind order, row mapping, and `query.sql`. Fixed mapping: `certified-network` -> `views/certified-network`, `following-activity` -> `views/following-activity`. A feed may supply `hydrateRecords(uris) => { records, custom? }` to replace the generic record batch with one feed-owned batch, and `customRecordViews` builders that must match `recordViews.custom`; `following-activity` wires its engagement counts there.
- `src/views/registered.ts` is generated by `npm run codegen` from discovered `views/<feed>/` folders and is ignored; never hand-edit or commit it.
- `src/views/registry.ts` owns exact view `feedId` dispatch, registration order, duplicate/parser construction invariants, and `describeViews` projection from the same registrations.
- `src/views/request.ts` and `src/views/params.ts` own the top-level view wrapper, viewer resolution (anonymous `viewerDid` versus verified service-auth issuer and mismatch), feed-owned `$type`/field validation, dedupe-before-cap limits, and feed limit bounds.
- `src/views/sql-feed.ts` and `src/views/grouping.ts` own feed-scoped cursor decode/encode, one query execution, flat/grouped row pagination, complete-group page boundaries, scan budgets, exact counts, and capped newest-first ref arrays.
- `src/views/service.ts` owns view hydration orchestration: empty-page skip, actor/record ref collection from emitted rows and capped group arrays, at most one actor batch plus one record batch (feed-owned `hydrateRecords` replaces the record batch; rejection falls back to the generic record reader without custom views), and fallback view construction.
- `src/views/actor-reader.ts`, `record-reader.ts`, `record-views.ts`, `actor-views.ts`, `item-view.ts`, `refs.ts`, and `view-types.ts` own bounded current-state hydration queries, generated-type-backed record/actor view construction, ref validation, and composition types; hand-written view interfaces are not kept here.
- `src/api/view-get-feed-skeleton.ts`, `view-get-feed.ts`, `view-describe-views.ts`, and `view-procedure.ts` register the view procedures, run generated output validation inside the error boundary, translate expected `FeedError` values, and pass the shared optional service-auth credentials.
- `src/database.ts` is the only PostgreSQL pool owner.
- `src/metrics.ts` owns an isolated Prometheus registry with bounded labels.

## Test seams

Test at the narrowest owner:

- app tests fake `FeedSkeletonReader` and `HydratedFeedReader`;
- skeleton-service tests fake `FeedPageLoader`;
- hydrated-service tests fake `FeedPageLoader` and `IdentityReader`;
- registry tests fake registered feeds and assert dispatch invariants;
- generic SQL-feed tests fake the query executor and assert parsing, cursor, pagination, mode, timing, and metrics policy;
- Hypercerts-feed and MaEarth-feed query tests fake the query executor and assert bind/source invariants;
- hydrated-router tests assert feedId dispatch;
- identity tests fake its query executor;
- validation and views use pure fixture tests;
- view registry/request/params tests assert exact ids, ordering, viewer/auth/params/caps, and `describeViews`;
- view grouping tests assert anchors, caps, hour buckets, page boundaries, scan-budget fallback, and cursor positions;
- view service/hydration tests fake actor, record, and engagement readers and assert batch counts, emitted-ref hydration, typed/engagement views, and fallbacks;
- view app/procedure tests fake view readers and assert HTTP validation, auth, statuses, cursors, and `describeViews`;
- Lexicon tests inspect committed JSON and generated parsers;
- PostgreSQL integration tests own SQL, schema, cross-table, source-mode, pagination, grouping, and engagement-count behavior.

## Release workflow

Add a Changeset when a pull request affects application behavior, runtime configuration, the public contract, supported runtime versions, service deployment, or operator procedures. This includes changes to feed selection, filtering, pagination, hydration, request parameters, responses, and public errors. Do not add a Changeset for local development tools, tests, behavior-preserving internal refactors, documentation-only corrections, or repository and CI maintenance that does not affect the service or its operators. CI does not infer semantic release impact; contributors and reviewers own this decision. When a pull request does include a Changeset fragment, CI validates it with `changeset status` so malformed release metadata cannot reach `main`.

Changesets creates or updates the `changeset-release/main` Release pull request with `GITHUB_TOKEN`. Current GitHub behavior creates its CI runs in an approval-required state. A maintainer must approve those runs and wait for the full PostgreSQL-backed CI suite before merging. The release workflow then validates the exact merged commit then publishes changed `org.hypercerts.view.*` Lexicons (only for a not-yet-released version) before creating the private package's Git tag and GitHub Release. It does not publish to npm or deploy the service. See `docs/RELEASING.md` for the complete flow.

## Canonical and generated files

- Project-owned `lexicons/org/hypercerts/feed/**/*.json` is the legacy public wire contract; `lexicons/org/hypercerts/view/{defs,getFeed,getFeedSkeleton,describeViews}.json` is the shared view wire contract; each `views/<feed>/lexicon.json` owns that feed's params type and custom record views. The shared `org.hypercerts.view.*` Lexicons are published by the Release workflow (see `docs/RELEASING.md`), with no beta namespace. Active external Lexicon dependencies are pinned by `lexicons.json`; refresh them only through `lex install`. `lexicons/app/bsky/actor/profile.json` is preserved locally but is no longer an active dependency or used by identity hydration.
- `src/lexicons/` is generated and ignored. Never hand-edit or commit it; shared code uses generated view types rather than hand-written view interfaces.
- Each `views/<feed>/` folder is kebab-case; its feed id equals the folder name, its Lexicon id is `org.hypercerts.view.<camelCase folder>`, and its `paramsType` starts with `<feed lexicon id>#` naming a def in that folder's `lexicon.json`. Discovery and build checks enforce this convention.
- Every `views/<feed>/config.ts` exports `createViewFeed(runtime, options)`. `src/views/registered.ts` is generated by `npm run codegen` from the discovered feed folders in sorted order and is ignored; never hand-edit or commit it.
- `src/feed/feed-query.sql` is the canonical legacy Hypercerts statement; `views/<feed>/query.sql` are the canonical view feed statements.
- `dist/` and `coverage/` are generated and ignored.
- `npm run build` must compile to `dist/src/` (start entrypoint `dist/src/server.js`), copy the legacy feed SQL beside `dist/src/feed/query.js` and each `views/<feed>/query.sql` beside its compiled `dist/views/<feed>/config.js`, then verify feed ids, `paramsType` defs, and smoke-load every production adapter without querying the database or starting the server.

The current `@atproto/lex` generator emits explicit `l.typedObject<T>` and `l.record<Key, T>` calls whose optional fields are incompatible with this repository's `exactOptionalPropertyTypes: true`. `npm run codegen` therefore runs `scripts/fix-generated-feed-defs.mjs`, which removes only those explicit schema generics from ignored generated definitions. It does not change Lexicon JSON or runtime validators. Keep the workaround narrow. Remove the script and package-script hook only after an upstream generator version supports exact optional properties and `npm run check`, parser contract tests, and `npm run build` pass without it.

A request, response, event kind, view, or public-error change normally requires coordinated updates to Lexicon JSON, domain types, service behavior, tests, and README. A schema-dependent change normally requires SQL, bind mapping, integration-test, and database-contract updates.

## Views feed invariants

- Legacy `org.hypercerts.feed.*` procedures, SQL, schemas, hydrators, and behavior remain unchanged. The view procedures are `POST org.hypercerts.view.getFeed`, `POST org.hypercerts.view.getFeedSkeleton`, and public `GET org.hypercerts.view.describeViews`.
- Shared view lexicons under `org.hypercerts.view.*` are `defs` (with `activityRecordView`, `collectionRecordView`, `updateRecordView`, shared `engagementView` (`org.hypercerts.view.defs#engagementView`; `uri` required, optional `cid`/`likeCount`/`repostCount`/`replyCount` non-negative integers; counts current at response time, individually omitted when unavailable, never fail the page), `recordViewBasic` fallback, `itemView`, `groupView`, and refs) plus `getFeed`, `getFeedSkeleton`, and `describeViews`. The shared lexicons are published by the Release workflow (see `docs/RELEASING.md`), with no beta namespace.
- Registered view ids are exact strings `certified-network` and `following-activity`; unknown and retired ids (including `hypercerts`, `maearth`, `certified.network`, and `maearth.following`) return `UnsupportedFeed`. `describeViews` takes no auth and runs no feed data query, returns registration order, and exposes required `id`, `requiresViewer`, `kinds`, `params` (`{ name, description }`, name excluding `$type`), and `recordTypes` (string[] `maxLength` 512, full `$type` strings including fallback and custom views, sourced from feed config `recordViews`), optional `description`, and optional `paramsType` with the full feed params `$type` string (omitted when no params).
- View POST request wrappers are top-level `{ feedId, viewerDid?, params?, limit?, cursor? }`. Both registered feeds currently require a viewer. Anonymous viewer-scoped requests require a valid `viewerDid`; a verified service-auth bearer supplies the viewer, and a supplied `viewerDid` must exactly match the issuer. Malformed/missing/mismatched viewer values return `400 InvalidRequest`; any present invalid bearer returns `401 AuthenticationRequired` and never falls back to anonymous. The service-auth verifier and bounded replay map are shared with legacy procedures.
- View `params` must be an object carrying the selected feed's owned `$type` and only accepted fields. Missing/mismatched `$type`, unknown fields, missing required nested fields, non-object `organizationQuality`, and malformed request shapes return `400 InvalidRequest` (when `$type` is missing, the message names the feed id, expected `params.$type`, and accepted fields); accepted-field parser failures, including wrong-typed field values, unsupported values, invalid `actorDid`, and exceeded caps, return `422 InvalidRequest`. Feed params types are `org.hypercerts.view.certifiedNetwork#networkParams` and `org.hypercerts.view.followingActivity#followingParams`; feed params are feed-owned (`NormalizedViewParams` carries no feed-specific fields). Deduplicate lists before caps: 16 kinds and 64 trusted evaluators; `limit` defaults to 20, the generated input schema requires an integer from 1 through 100 (non-integer, below 1, or above 100 returns `400 InvalidRequest`), and the feed resolver rejects 51–100 with `422 InvalidRequest`. Clients should rely on `InvalidRequest` plus the actionable message rather than the exact 400/422 split. View cursors are unpadded base64url JSON version 1 scoped to the selected feed id and encode the last consumed underlying item position.
- View rows are flat `itemView`/`groupView` values with refs only (`accountRef`/`recordRef`). `itemView` requires `uri`, `kind`, `actor`, `sortAt` and allows optional `cid`, `subject`, `context`, `createdAt`. `groupView` requires `kind`, exact `count`, `actors`, `sortAt` and allows optional `anchor` (`actor`/`subject`; service emits it for anchored groups), `subjects`, `from`. Groups are one level deep with no overlap; every item appears in exactly one row per page; a group counts as one toward `limit`.
- Grouping is feed config over consecutive runs keyed by kind, UTC hour bucket of `sortAt`, and anchor ref. `anchor=actor` holds one shared actor ref and varying subjects; `anchor=subject` holds one shared subject ref and varying actors; missing subject falls back to `itemView`. `actors`/`subjects` are distinct by ref identity, newest first, capped at 10 refs while `count` stays exact. Defaults: max group size 200 (a closed group starts a new group on the same key), max scan 2000 raw rows. At a page boundary keep scanning until the last group is proven complete (key change, group-size cap, or end-of-stream); if the scan budget is reached with an open trailing group, drop that incomplete group and keep the cursor at the last complete row so no page splits a group.
- `getFeedSkeleton` runs one selection query and no hydration. `getFeed` runs the same selection plus at most two hydration batches independent of page size: one actor batch and one record batch; `following-activity` replaces the record batch with one combined record-and-engagement-count query. Empty selected pages skip hydration; non-empty pages with missing/invalid record rows still run the batches and return fallback views. Hydration resolves only refs emitted in final rows and capped group arrays; never hydrate hidden grouped item URIs or refs beyond the cap, and never issue gap-fill queries.
- `actors` holds one `actorViewBasic` per named DID (optional display name/avatar from valid current Certified profile; `isOrganization` from current organization record presence; no handles/Bluesky fallback). `records` holds one view per named record URI. `certified-network` emits `activityRecordView`, `collectionRecordView`, or `updateRecordView` when configured and valid, otherwise `recordViewBasic` fallback with valid requested/ref CID. Shared record views never carry counts; no request flag enables counts, and removed old record-view and external-party variants stay absent from the view contract.
- `following-activity` wires the shared `engagementView` as a feed-owned custom record view. When the combined batch succeeds, every named URI gets one view with explicit counts (`0` only when no current refs match; an individual count is omitted only when unavailable). Likes/reposts count distinct source accounts whose current record `subject.uri` matches; replies count distinct current direct comment records whose `subjects` array names the target. Counts are current `happyview_record_refs` state, not snapshots/history, and have no per-URI SQL limit; malformed source JSON is absent. A missing target record row can still have non-zero ref counts, while its CID comes only from valid requested/ref CID fallback. If the combined batch rejects, the service falls back to the generic record reader for the page without custom views and issues no extra retry or refill query, yielding configured shared views or `recordViewBasic`.
- The feed-owned custom record view hook is `ViewFeedMetadata.hydrateRecords?(uris) => { records, custom? }` (replaces the generic record batch when present; still ≤2 hydration batches for getFeed, 0 for skeleton), and `ViewCustomRecordViewDefinition { $type, build({uri, context, fallbackCid, hydrated?}), validate }` using the generated lexicon schema; a candidate must match `$type` and `uri`, and invalid/throwing candidates fall back to the shared typed view then `recordViewBasic`. Hydrator rejection falls back to the generic record reader without custom views. Shared service code has no feed-specific branches; engagement counts are wired in `views/following-activity/config.ts`.
- View input/output validation uses generated `org.hypercerts.view.*` Lexicons; output validation failures return `500 InternalError` without internal details. No old parallel view implementation, per-feed legacy view lexicon, shared old view params, old view ids, or count fields on `itemView`/refs remain.

## Feed and hydration invariants

Preserve these unless the public contract is intentionally revised and documented:

- Both procedures accept the same `{ feedId, params?, limit?, cursor? }` wrapper. `limit` and `cursor` are generic top-level pagination controls; `params` contains only algorithm-specific values and may be omitted for feeds that declare no params contract. The public params union remains open for future feeds. Runtime dispatch rejects an unregistered `feedId` with `UnsupportedFeed`, while the current Hypercerts feed rejects missing params or a mismatched params discriminator with `InvalidRequest` before querying.
- The base scope always resolves from the normalized viewer's current Certified follows. Anonymous requests require `params.viewerDid`; authenticated requests may omit it, but a supplied value must exactly match the verified service-auth issuer. There is no caller-supplied author override or body-based override of authenticated identity.
- Authenticated tokens must carry a non-empty string `jti` of 1–256 UTF-8 bytes. After successful signature and exact `lxm` verification, each issuer-and-`jti` pair is consumed once in the shared process-local replay map, with a maximum of 512 live entries per verified issuer and 4,096 live entries total. Expired entries are purged without evicting live entries; a live full issuer quota or global map fails closed with HTTP 503. The map is cleared on restart and is not replica-global. Downstream failures do not restore a consumed token.
- Deduplicate request lists before enforcing semantic limits: 64 evaluators, 16 kinds, and 1–50 page items.
- Evaluator endorsement subjects are unioned after base-author resolution. Remove the viewer and deduplicate candidates. Do not query actor status: only current records present in HappyView affect feed selection.
- Omitted or empty `kinds` means all supported kinds. Unknown kinds fail with the generic `InvalidRequest` error and an actionable Hypercerts-parameter message.
- Organization-quality policy uses only service-configured `TRUSTED_QUALITY_LABELER_DIDS`. Organizations are exact `app.certified.actor.organization/self` records. Quality labels are trusted bare-DID rows in HappyView's current positive `happyview_labels` projection; `cts` and `exp` are TEXT and must be complete finite RFC3339 or legacy PostgreSQL timestamp strings. Validate shape and `pg_input_is_valid` before casting; malformed, date-only, and nonfinite values are inactive. `cts` is not used for ordering. HappyView removes negated rows and stores no label CID or history. Direct SQL fixtures do not prove stream ingestion or label completeness. `includeUnrated` applies only when no active trusted label exists; an active disallowed label is not unrated.
- Materialize the complete resolved scope once for project pairing and event selection. Do not cap or truncate followed or evaluator-expanded accounts.
- Evaluator expansion and visible endorsement events use the same JSON account-subject, self-endorsement, valid strong-reference definition (URI plus present non-empty CID string of at most 512 characters), badge type, allowed-issuer, and valid strong-reference award-response (URI plus present non-empty CID string of at most 512 characters) rules. HappyView stores only the current record at each URI, so strong references match by URI only; current definition and award rows apply and stored reference CIDs may be stale. Do not use derived endorsement adjacency data.
- Project/activity pairing happens before kind filtering and pagination. It requires the same actor, a valid strong-reference collection item (activity URI plus present non-empty CID string of at most 512 characters), and an effective timestamp gap strictly below 60 seconds. The activity matches by URI only because HappyView holds only the current activity; the certified-network view `project-with-cert` subject ref uses its current CID, while legacy `project.created_with_cert` stays URI-only with no activity CID. Paired activities remain suppressed across pages.
- HappyView stores `record`, `indexed_at`, `created_at`, `cts`, and `exp` as TEXT. Parse JSON and timestamp text only in per-consumer guarded projections; require complete RFC3339 or legacy PostgreSQL timestamp shape, validate with `pg_input_is_valid`, and reject nonfinite values before casting. Invalid JSON is absent, malformed `createdAt` falls back to finite parsed `indexed_at`, and null, malformed, date-only, or nonfinite fallback timestamps do not enter the feed. Compare parsed timestamp values chronologically, never TEXT lexically. Ordering is effective timestamp descending, URI descending; `happyview_records.created_at` is ingestion time and is not used.
- The cursor payload is unpadded base64url JSON with exactly `{ version: 1, feedId, value: { value, uri } }`. It is scoped to the selected feed and stores the last selected source row before hydration. Ordering, formatting, tie-break, and cursor payload are one contract; dropping invalid hydrated sources must not change cursor advancement.
- Metadata and source-aware pages execute the registered feed statement once. Source JSON is joined only after `paged_events`; never carry it through candidate sorting.
- Feed selection and exact source retrieval share one PostgreSQL statement snapshot. A missing/mismatched final join is an internal invariant failure.
- Skeleton pages execute one feed query and expose only URI subjects, with no source CID, classification metadata, or source value. Hydrated pages with at least one validated source execute one feed/source statement plus one identity query. Empty or entirely invalid selected pages skip identity retrieval. Do not issue extra queries to refill dropped items; query count never grows with page size.
- Identity retrieval is a later current-state read. One batch selects only the current Certified profile record from `happyview_records`; do not join handles, Bluesky profile records, or actor status.
- Every requested identity DID receives a context. Missing storage rows degrade to a DID-only summary; query rejection fails the request.
- A valid meaningful Certified profile supplies supported display/avatar fields; otherwise the actor summary is DID-only. Do not expose provenance or handle/Bluesky fallbacks.
- Known source records validate against `@hypercerts-org/lexicon` exactly `1.0.0`, selected by trusted collection plus feed kind. Keep the compatible direct `@atproto/lexicon` pin and supplemental MIME, integer-size, nonnegative-size, and maximum-size checks.
- Public hydrated output is view-only. Every returned `org.hypercerts.feed.getFeed#feedItem` has a URI-only source `subject` and a required open `view`; the current `org.hypercerts.feed.defs#hypercertsFeedView` variant owns Hypercerts `kind`, `actor`, and open `content`. Drop invalid selected sources without backfilling; a hydrated page may be shorter than `limit`, or empty, while retaining the selected-page cursor. Do not expose source JSON, source CID, internal feed timestamp, or redundant event-author DID fields. The MaEarth feed is the documented exception: its `getFeed` view exposes the effective sort timestamp as `createdAt` (bounded to years 0001–9999 UTC so it is always a valid datetime and cursor value) and the target of its kind (repost target URI, followed project URI, or followed DID), but still no source JSON, source CID, or actor fields.
- Hydrated items use a direct local `feedItem` reference. Feed views, content values, and image values remain open unions. Preserve protocol-native `org.hypercerts.defs#uri`, `#smallImage`, `#largeImage`, and `#smallBlob` discriminators and nested AT Protocol blob refs; never add a feed-specific flattened blob descriptor. Require clients to tolerate unknown future variants.
- All seven supported feed kinds map exhaustively to six known legacy view variants; both collection kinds use the legacy `org.hypercerts.feed.defs#collectionView`. The service owns this kind/view mapping.
- Endorsement views are total and use the exact account-subject summary.
- Evaluation, measurement, and update targets are exact strong references only. Do not query target records, discover target identities, build previews, or recurse.
- Results are mutable current state, not snapshots across requests or an event log.

## Database and operational safety

HappyView owns `happyview_records`, `happyview_labels`, `happyview_record_refs`, their migrations, and indexes. This repository must not apply migrations, create indexes, refresh materialized views, or write cursor state. Parameterize every caller-controlled SQL value. Index changes belong in HappyView and require production-shaped `EXPLAIN (ANALYZE, BUFFERS)` evidence; the engagement count query relies on the `happyview_record_refs` `(target_uri, collection)` index.

Use a deployment role with `SELECT` only. `default_transaction_read_only=on` is defense in depth, not a grant replacement.

`GET /ready` checks reachability, PostgreSQL 16 safe JSON/timestamp input-validation support, and read-only session state. It intentionally does not verify HappyView tables, migration completeness, labeler subscription health, label completeness, or ingestion freshness. `GET /health` is process liveness only.

`REQUEST_TIMEOUT_MS` bounds receiving a request, not total handler/query duration. Pool acquisition and statement timeouts are separate.

Keep errors actionable and stable without exposing SQL, credentials, contents, internal causes, or stacks. Never use DIDs, AT-URIs, CIDs, cursors, or record values as metric labels.

Rate limiting belongs at the gateway. Keep `/health` and `/ready` private.

## MVP exclusions

Do not add ingestion, writes, stronger authentication modes, feed-result caching across requests, immutable history, HappyView/PDS/AppView API calls, blob downloads/proxying, target-record reads, target previews, recursive/detail hydration, activity-label hydration, preference persistence, a parallel old view implementation, count history/backfill, or migrations/indexes. Service-auth verification is limited to the maintained AT Protocol verifier and the bounded DID-resolution boundary described above; retain only bounded, process-local replay-protection state through the JWT `jti`, and never log authorization credentials, JWTs, or claims.

## Change checklist

1. Inspect branch and working tree; preserve unrelated or in-flight changes.
2. Change only the owning layer and coupled contracts.
3. Add focused tests. SQL behavior requires PostgreSQL integration coverage.
4. Update Lexicons and documentation for public behavior changes.
5. Add a Changeset when the change has release impact under the release workflow policy.
6. Run `npm run check`, `npm test`, `npm run build`, and `git diff --check`.
7. Run integration tests and `npm run smoke:views` only with explicitly selected disposable PostgreSQL databases.
8. Report commands, failures, and unavailable validation.
