# Hypercerts Views Service

A read-only service that serves Hypercerts view feeds over XRPC. It reads the current records, labels, and record references that HappyView indexes into PostgreSQL, picks and orders the items for a viewer, and returns them as flat `itemView`/`groupView` rows with typed display views.

It does not ingest or write records, call PDS or AppView APIs, or keep history. Results reflect HappyView's current data.

## Hosted instances

| Environment | URL                                 |
| ----------- | ----------------------------------- |
| Production  | `https://views.hypercerts.dev`      |
| Staging     | `https://dev.views.hypercerts.dev`  |
| Test        | `https://test.views.hypercerts.dev` |

## Endpoints

| Route                                            | Purpose                                                                          |
| ------------------------------------------------ | -------------------------------------------------------------------------------- |
| `POST /xrpc/org.hypercerts.view.getFeedSkeleton` | View feed: ordered `itemView`/`groupView` rows without display hydration         |
| `POST /xrpc/org.hypercerts.view.getFeed`         | View feed: the same rows plus page-level `actors` and `records` display views    |
| `GET /xrpc/org.hypercerts.view.describeViews`    | Public list of registered view feeds, accepted kinds, params, and params `$type` |
| `GET /`                                          | Short JSON description of the service                                            |
| `GET /.well-known/did.json`                      | DID document when `SERVICE_DID` is a `did:web`                                   |
| `GET /health`, `GET /ready`                      | Liveness and database readiness (keep private)                                   |

Both view POST procedures take a top-level JSON body:

```json
{ "feedId": "certified-network", "viewerDid": "did:plc:...", "params": { "$type": "..." }, "limit": 20, "cursor": "..." }
```

Service authentication is optional. Anonymous viewer-scoped requests must send a valid `viewerDid`; with a verified service-auth bearer token the token issuer is the viewer, and a supplied `viewerDid` must match it. Send a returned `cursor` back at the top level to get the next page.

## Feeds

### View feeds (`org.hypercerts.view.*`)

The shared `org.hypercerts.view.*` Lexicons are published by the Release workflow, with no beta namespace; see [docs/RELEASING.md](docs/RELEASING.md#publishing-orghypercertsview-lexicons).

Registered feed ids: `certified-network` and `following-activity`. Unknown and retired ids return `UnsupportedFeed`.

Both view POST procedures require a top-level `viewerDid` for anonymous requests. Service auth is optional; a verified token issuer is the viewer, and a supplied `viewerDid` must match it. Both registered view feeds currently require a viewer.

`params` carries a feed-owned `$type` and only that feed's fields: `org.hypercerts.view.certifiedNetwork#networkParams` (`kinds`, `trustedEvaluators`, `organizationQuality`) or `org.hypercerts.view.followingActivity#followingParams` (`kinds`, `actorDid`). Kinds are deduplicated before the 16-kind cap, evaluators before the 64-DID cap, and `limit` is 1–50 (default 20; the input schema accepts 1–100 and the resolver rejects 51–100). `describeViews` is public, requires no authentication, and reads no feed data; each `viewInfo` reports `recordTypes` with the shared and feed-owned custom record views the feed can return.

`getFeed` returns flat `itemView`/`groupView` rows plus page-level `actors` and `records`. Grouped rows cap `actors`/`subjects` at 10 distinct refs while keeping the exact `count`. Record views include `recordViewBasic`, `activityRecordView`, `collectionRecordView`, and `updateRecordView`; `following-activity` emits the shared `org.hypercerts.view.defs#engagementView` with current like, repost, and direct-reply counts from HappyView's `happyview_record_refs`. `getFeedSkeleton` returns the same rows and cursor without hydration. View `avatar`/`image` fields stay source refs; optional `avatarUrl`/`imageUrl` carry opaque display URLs built from the `VIEW_IMAGE_URLS` templates (see [docs/operations.md](docs/operations.md)). Full request rules, shapes, selection, grouping, caps, fallback behavior, and errors: [docs/api.md](docs/api.md).

The legacy `org.hypercerts.feed.*` procedures and experimental MaEarth Following feed were removed; clients must use the view procedures above. Deployments that still receive service-auth tokens addressed to a previous service DID can list those audiences in `SERVICE_LEGACY_AUDIENCES` during migration; see [docs/operations.md](docs/operations.md).

## Running it

You need Node.js 22.19+ and access to a HappyView PostgreSQL 16+ database through a read-only role.

```bash
cp .env.example .env   # set DATABASE_URL and SERVICE_DID
npm install
npm run build
npm start
```

Or with Docker:

```bash
docker build -t hypercerts-views-service .
docker run --rm -p 3000:3000 \
  -e DATABASE_URL='postgresql://...' \
  -e SERVICE_DID='did:web:views.example' \
  hypercerts-views-service
```

All settings, the database role, metrics, and deployment notes: [docs/operations.md](docs/operations.md).

## Development

```bash
npm install
npm run dev          # watch mode
npm run lint
npm run check
npm test
npm run build
SMOKE_DATABASE_URL='postgresql://...' npm run smoke:views   # after build; required disposable DB
```

Integration tests need a disposable PostgreSQL database: `TEST_DATABASE_URL='postgresql://...' npm run test:integration`. See [docs/development.md](docs/development.md).

## Docs

- [API reference](docs/api.md)
- [Operations and configuration](docs/operations.md)
- [Development](docs/development.md)
- [Database contract](docs/database-contract.md)
- [Releasing](docs/RELEASING.md)

## License

Licensed under either [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in the work by you, as defined in the Apache-2.0 license, shall be dual licensed as above, without any additional terms or conditions.

The `app.bsky` Lexicon schemas in `lexicons/app/` come from Bluesky's [bsky](https://github.com/bluesky-social/bsky) repository, and the `com.atproto` schemas in `lexicons/com/` from its [atproto](https://github.com/bluesky-social/atproto) repository. These schemas keep their upstream license: MIT or Apache-2.0, Copyright (c) 2022-2026 Bluesky Social PBC, and Contributors.
