# @hypercerts/hypercerts-feed-service

## 1.0.0

### Major Changes

- [#32](https://github.com/hypercerts-org/views-service/pull/32) [`4f91517`](https://github.com/hypercerts-org/views-service/commit/4f915179597e61984212abb4151e57a2fb5817cd) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Read feed records, labels, and Certified profiles directly from HappyView PostgreSQL. Feed timestamps use valid record `createdAt` with `indexed_at` fallback; organization quality uses HappyView's current positive label projection. Remove the Hyperboard kind and legacy handle/Bluesky identity fallbacks.

- [#71](https://github.com/hypercerts-org/views-service/pull/71) [`d32c867`](https://github.com/hypercerts-org/views-service/commit/d32c867a0fd265e15bfb19bc49ef86655010cb8b) Thanks [@Kzoeps](https://github.com/Kzoeps)! - - Remove the legacy `org.hypercerts.feed.getFeed` and `org.hypercerts.feed.getFeedSkeleton` procedures and the experimental MaEarth feed.
  - Rename the service to Hypercerts Views Service.

### Minor Changes

- [#69](https://github.com/hypercerts-org/views-service/pull/69) [`1b517b4`](https://github.com/hypercerts-org/views-service/commit/1b517b4e05417d0a434f08b6dc79ae19fbab4b0d) Thanks [@Kzoeps](https://github.com/Kzoeps)! - - Publish changed `org.hypercerts.view.*` Lexicons from the Release workflow after validation, with an authoritative `_lexicon.view.hypercerts.org` TXT preflight, one atomic `applyWrites` batch guarded by `swapCommit`, `getRecord` verification of every owned record (including on no-op retries), serialized releases that skip publication when a newer stable release tag or `main` package version exists, and no-op behavior when nothing changed. Network-only records are reported, never deleted.

- [#51](https://github.com/hypercerts-org/views-service/pull/51) [`7a7312b`](https://github.com/hypercerts-org/views-service/commit/7a7312b81dc40c5e258c4c75a5a6bdf1e09d2ae5) Thanks [@Kzoeps](https://github.com/Kzoeps)! - - Add `groupView` and `groupMember` to the shared `org.hypercerts.view` contract, and allow grouped rows in the `getFeed` and `getFeedSkeleton` feed unions.

- [#50](https://github.com/hypercerts-org/views-service/pull/50) [`2ae0804`](https://github.com/hypercerts-org/views-service/commit/2ae080437db5586f8699e010f53b2725493b596f) Thanks [@Kzoeps](https://github.com/Kzoeps)! - - Add the shared `org.hypercerts.view` wire contract: `getFeed`, `getFeedSkeleton`, and `describeViews`, with top-level `viewerDid`, feed-owned `params`, and shared account, record, typed record views (`activityRecordView`, `collectionRecordView`, `updateRecordView`), and shared `engagementView` counts.
  - `describeViews` lists each feed's `recordTypes`, including the `recordViewBasic` fallback and custom views.

- [#54](https://github.com/hypercerts-org/views-service/pull/54) [`dcb6ff0`](https://github.com/hypercerts-org/views-service/commit/dcb6ff09eceea6441b9f0f0141220a23ae91b203) Thanks [@Kzoeps](https://github.com/Kzoeps)! - - Name the selected feed, expected `params.$type`, and accepted params fields in the `400 InvalidRequest` message when a registered view feed request has a `params` object without `$type`.

- [#53](https://github.com/hypercerts-org/views-service/pull/53) [`118e91d`](https://github.com/hypercerts-org/views-service/commit/118e91da2c1894c9e2386a54fafa4538ea3fff80) Thanks [@Kzoeps](https://github.com/Kzoeps)! - - Add feed-owned view folders under `views/<feed>/` with per-feed config, SQL, params, grouping, record-view configuration, and Lexicons registered through the generated production registry and `describeViews`. Feed folders are kebab-case, feed ids match folder names, feed Lexicon ids use `org.hypercerts.view.<camelCase>`, and codegen plus build checks enforce the layout. `describeViews` reports each feed's `recordTypes`.
  - Move the compiled service output to `dist/src/` (start entrypoint `dist/src/server.js`) and copy each feed's SQL beside its compiled view config.

- [#56](https://github.com/hypercerts-org/views-service/pull/56) [`6e1e405`](https://github.com/hypercerts-org/views-service/commit/6e1e405035f4379e02b9bf2159bbe0f0980a9f9c) Thanks [@Kzoeps](https://github.com/Kzoeps)! - - Emit flat anchored `groupView` rows from view feed configuration for consecutive runs sharing kind, UTC hour bucket, and anchor ref, with exact counts, newest-first capped ref arrays, max group size, page-boundary completion, scan-budget fallback, and group-aware hydration limited to emitted refs.

- [#70](https://github.com/hypercerts-org/views-service/pull/70) [`53bd591`](https://github.com/hypercerts-org/views-service/commit/53bd59163d9b442b771c2ae228777f9624f3d885) Thanks [@Kzoeps](https://github.com/Kzoeps)! - - Return view `actorViewBasic.avatar` and record `image` fields as source refs with new optional `avatarUrl`/`imageUrl` display URLs built from configurable `VIEW_IMAGE_URLS` templates. Invalid sources (including non-image or oversized blobs) omit both fields; valid external `#uri` refs are kept and get a URL only for `https`.

- [#55](https://github.com/hypercerts-org/views-service/pull/55) [`6d41c6b`](https://github.com/hypercerts-org/views-service/commit/6d41c6b6fa6c493dec32ea733ad3bbc2bfb03580) Thanks [@Kzoeps](https://github.com/Kzoeps)! - - Add `org.hypercerts.view.getFeed`, `org.hypercerts.view.getFeedSkeleton`, and `org.hypercerts.view.describeViews` over the registered `certified-network` and `following-activity` view feeds.
  - Hydrate page actors and records in at most one actor batch and one record batch, emitting `recordViewBasic`, configured shared typed record views, and feed-owned custom record views validated against the feed's generated Lexicon from current HappyView rows. A feed may replace the record batch with its own record-and-custom-data hydrator, falling back to generic record reading if it fails. `describeViews` reports each feed's `recordTypes`.

- [#57](https://github.com/hypercerts-org/views-service/pull/57) [`6c03258`](https://github.com/hypercerts-org/views-service/commit/6c03258ccdcc675e04be5a34857bf8fc13707962) Thanks [@Kzoeps](https://github.com/Kzoeps)! - - Emit `org.hypercerts.view.defs#engagementView` record views for `following-activity` pages with current like, repost, and direct-reply counts from HappyView `happyview_record_refs`, omitting unavailable counts while still emitting `engagementView`, and falling back to configured shared record views only when the combined count batch rejects or the custom view is invalid or unavailable.

- [#54](https://github.com/hypercerts-org/views-service/pull/54) [`4c6fc65`](https://github.com/hypercerts-org/views-service/commit/4c6fc6591908c2bc862ff44f0dd582ac66efdc93) Thanks [@Kzoeps](https://github.com/Kzoeps)! - - Add the shared `org.hypercerts.view.*` request resolver and view-procedure wrapper with top-level `viewerDid`, optional service-auth viewer resolution, feed-owned `$type` params validation, dedupe-before-cap limits, and per-feed limit bounds.

- [#61](https://github.com/hypercerts-org/views-service/pull/61) [`2ff1785`](https://github.com/hypercerts-org/views-service/commit/2ff1785782ceaf145e5741b0a820560689ba038a) Thanks [@Kzoeps](https://github.com/Kzoeps)! - - Record view feed query duration with the `view` database metric label and record emitted view kinds, including grouped row kinds, in feed result metrics.
  - Log view feed custom record hydration failures with the feed id and error before falling back to generic record reads.
  - Require an explicit `SMOKE_DATABASE_URL` for `npm run smoke:views`, ignore `DATABASE_URL`, and clean up rows inserted before a later seed failure.
  - Clarify that `engagementView.cid` is an optional CID string separate from the optional integer counts.

### Patch Changes

- [#68](https://github.com/hypercerts-org/views-service/pull/68) [`e5d448e`](https://github.com/hypercerts-org/views-service/commit/e5d448edd999e7086287f8370e9122aa09441fe5) Thanks [@Kzoeps](https://github.com/Kzoeps)! - - Match strong record references by URI in feed queries because HappyView stores only each record's current version. Edited endorsement definitions, awards, and activities no longer drop endorsements, responses, or project pairings whose stored reference CID is stale.

## 0.2.0

### Minor Changes

- [#22](https://github.com/hypercerts-org/hypercerts-feed-service/pull/22) [`0c8b281`](https://github.com/hypercerts-org/hypercerts-feed-service/commit/0c8b281472c0860cfffd5f063397df486e9accf6) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Feed requests can now use AT Protocol service authentication. If a request includes a valid token, the token's issuer becomes the feed viewer. Requests without a token still need `params.viewerDid`. Authenticated tokens must include a non-empty `jti` of no more than 256 UTF-8 bytes and can be used only once per running process; retries require a fresh token, including after downstream failures.

  Replay protection allows up to 512 live entries per verified issuer and 4,096 live entries per process. It is not shared across replicas or restarts. A full live issuer quota or replay store returns HTTP 503 until entries expire, preserving capacity for other issuers until the global bound is reached.

  Before upgrading, set `SERVICE_DID` to this service's DID, even if you do not use authentication. It must be a bare DID, without `#serviceId`. If it is a hostname-level `did:web` and the matching hostname points to this service, `GET /.well-known/did.json` now publishes a `#hypercerts_feed` service entry at that hostname for discovery.

  Node HTTP requests now retain working service authentication after their POST body finishes. The service upgrades `@atproto/lex-server` to 0.1.19 and avoids passing its prematurely aborted request signal to DID resolution. The `did#serviceId` format from AT Protocol Proposal 0014 is not supported yet because `@atproto/lex-server` does not support it.

## 0.1.1

### Patch Changes

- [#18](https://github.com/hypercerts-org/hypercerts-feed-service/pull/18) [`ac800bc`](https://github.com/hypercerts-org/hypercerts-feed-service/commit/ac800bc0504e8ba6bab110422bc46100792105c5) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Describe the feed service and its public XRPC procedures at `GET /`.

## 0.1.0

### Initial Release

- [#7](https://github.com/hypercerts-org/hypercerts-feed-service/pull/7) [`07fc96f`](https://github.com/hypercerts-org/hypercerts-feed-service/commit/07fc96f229a4a9200331c94d6fdc15b68c271268) Thanks [@Kzoeps](https://github.com/Kzoeps)! - Introduce the initial version of Hypercerts Feed Service.

  Available in this release:

  - `org.hypercerts.feed.getFeedSkeleton`, returning URI-only feed subjects.
  - `org.hypercerts.feed.getFeed`, returning validated feed-specific views with actor summaries.
  - The Hypercerts feed algorithm, including follow-based scope, evaluator expansion, organization-quality filters, kind filtering, keyset pagination, and current-state hydration for all eight supported feed kinds.
  - Read-only Hyperindex PostgreSQL access, health and readiness endpoints, private Prometheus metrics, bounded requests and queries, and graceful shutdown.
  - Automated Changesets release notes, Git tags, and GitHub Releases with approval-gated CI and exact-commit validation.
