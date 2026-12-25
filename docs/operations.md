# Operations and configuration

## Configuration

For local development, copy `.env.example` to `.env`. For deployment, copy its values into the deployment's variable configuration. The process can load a local `.env`, but it never replaces variables already set in the environment.

| Variable                         | Required |   Default | Purpose                                                                                                           |
| -------------------------------- | -------: | --------: | ----------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                   |      yes |           | Dedicated read-only Postgres URL for the HappyView database                                                       |
| `SERVICE_DID`                    |      yes |           | DID identifying this service, published in `did.json` when `did:web`, and required as a service-auth JWT audience |
| `SERVICE_LEGACY_AUDIENCES`       |       no |     empty | Comma-separated valid DIDs accepted as additional service-auth JWT audiences during migration                     |
| `SERVICE_AUTH_MAX_AGE_SECONDS`   |       no |     `300` | Maximum service-auth JWT age; bounded from 1 through 3600 seconds                                                 |
| `DID_RESOLUTION_TIMEOUT_MS`      |       no |    `2000` | Total timeout for one HTTPS DID-document resolution; bounded from 100 through 60000 ms                            |
| `PORT`                           |       no |    `3000` | HTTP listen port                                                                                                  |
| `HOST`                           |       no | `0.0.0.0` | Public HTTP listen interface                                                                                      |
| `METRICS_HOST`                   |       no | `0.0.0.0` | Private metrics listen interface; used only when `METRICS_PORT` is set                                            |
| `METRICS_PORT`                   |       no |  disabled | Enables the private `GET /metrics` listener on this port; must differ from `PORT`                                 |
| `LOG_LEVEL`                      |       no |    `info` | Pino log level                                                                                                    |
| `DATABASE_MAX_CONNECTIONS`       |       no |       `5` | Maximum pool size, capped at 20; the pool keeps one connection warm                                               |
| `DATABASE_IDLE_TIMEOUT_MS`       |       no |   `60000` | Time before idle connections above the one-connection minimum are closed                                          |
| `DATABASE_CONNECTION_TIMEOUT_MS` |       no |    `2000` | Pool acquisition timeout                                                                                          |
| `DATABASE_STATEMENT_TIMEOUT_MS`  |       no |    `5000` | PostgreSQL statement timeout                                                                                      |
| `REQUEST_TIMEOUT_MS`             |       no |   `10000` | Maximum time allowed to receive an HTTP request; not a handler or database deadline                               |
| `GRACEFUL_SHUTDOWN_MS`           |       no |   `10000` | Shutdown drain timeout                                                                                            |
| `TRUSTED_QUALITY_LABELER_DIDS`   |       no |     empty | Comma-separated labeler DIDs trusted for current HappyView quality-label rows                                     |
| `VIEW_IMAGE_URLS`                |       no |  built-in | JSON object with `avatar` and `image` URL templates for view display URLs                                         |

`VIEW_IMAGE_URLS` defaults to `{"avatar":"https://cdn.bsky.app/img/avatar_thumbnail/plain/{did}/{cid}@jpeg","image":"https://cdn.bsky.app/img/feed_thumbnail/plain/{did}/{cid}@jpeg"}`. When set, it must contain both templates and no other keys; each must be a non-empty URL with both `{did}` and `{cid}` placeholders and no other placeholders. Both must be `https:`, except `http:` is allowed only for `localhost`, `127.0.0.1`, and `[::1]` for local development. Invalid values fail startup. The service fills templates locally and never downloads or proxies images; view `…Url` fields are opaque display URLs and the source refs stay in `avatar`/`image`. See [api.md](api.md#image-and-avatar-urls).

The `certified-network` and `following-activity` view feeds are always registered. The legacy `org.hypercerts.feed.*` procedures and experimental MaEarth Following feed were removed. The shared `org.hypercerts.view.*` Lexicons are published by the Release workflow from the `Release` environment, with no beta namespace; see [Publishing `org.hypercerts.view.*` Lexicons](RELEASING.md#publishing-orghypercertsview-lexicons).

For example, set `SERVICE_DID=did:web:views.hypercerts.dev` only when `https://views.hypercerts.dev` routes to this service; clients can discover its XRPC endpoint using `did:web:views.hypercerts.dev#hypercerts_views`. The documented host routes are `views.hypercerts.dev`, `dev.views.hypercerts.dev`, and `test.views.hypercerts.dev`; the DID document always uses the hostname from the configured `SERVICE_DID`, not the request hostname. This service does not publish a signing key: it verifies callers using their own DID documents. The DID service entry is for discovery and does not change JWT audience validation.

Service-auth audience verification accepts the bare `SERVICE_DID` and any bare DIDs listed in `SERVICE_LEGACY_AUDIENCES`. The variable is optional and defaults to empty. When set, it is a comma-separated list of valid DIDs; whitespace is trimmed, empty entries are ignored, duplicates are ignored, and any invalid value fails startup with an actionable error. A token whose `aud` matches `SERVICE_DID` or one listed legacy DID is accepted; every other audience returns `401 AuthenticationRequired` with `Invalid audience`. All other checks stay the same for every accepted audience: a present `Authorization` header is always verified, including signature, expiry/issued-at, exact `lxm` endpoint binding, and `jti` replay protection. All accepted audiences share one process-local replay store, so a token can still be consumed only once regardless of which accepted audience it names. [AT Protocol Proposal 0014](https://github.com/bluesky-social/proposals/blob/main/0014-service-auth-revised/README.md) defines the combined `did#serviceId` service reference, but the reference PDS currently emits the bare-DID service-auth audience and `@atproto/lex-server` does not yet support the combined audience form. This is separate from JWT `jti` replay protection, which this service validates and consumes once per issuer in its bounded process-local replay state. Clients may still use a combined service reference for PDS proxy routing. When upstream support and PDS behavior are ready, update the verifier to accept an explicit allowlist of both audience forms.

**Migration note (legacy service-auth audiences).** During the rename from the old feed service hosts, clients may still send service-auth tokens addressed to `did:web:feed.hypercerts.dev`, `did:web:dev.feed.hypercerts.dev`, or `did:web:test.feed.hypercerts.dev`. Set `SERVICE_LEGACY_AUDIENCES` to the legacy DIDs used by that deployment to keep those tokens verifying while clients move to tokens addressed to the new `SERVICE_DID`. Only list audiences the deployment actually needs, and remove the entries once clients use the new DID. Legacy `org.hypercerts.feed.*` routes, the MaEarth feed, and the old feed hostnames are no longer part of the public service.

If there are no configured trusted labelers, known organizations count as unrated whenever the request includes an organization-quality policy.

## Database access

Use a dedicated login that has only `SELECT` access. The service also sets `default_transaction_read_only=on` for every connection in the pool, but database grants are still the main security boundary.

Each service replica has its own limited in-process pool. When planning database connections, allow for `replica count × DATABASE_MAX_CONNECTIONS`. Use an external pooler if many replicas share a PostgreSQL server with few available connections.

Example operator setup. Run it while connected to the `happyview` database (for example `psql -d happyview`), since schema and table grants apply to the current database. [`docs/database-contract.md`](database-contract.md#read-only-access) is the single source for the full runtime table list and grant SQL.

The service has no migrations or feed tables of its own. It only reads HappyView's `happyview_records`, `happyview_labels`, and `happyview_record_refs` tables; it does not write them, create indexes, or apply migrations. `/ready` checks that the database can be reached, PostgreSQL 16 can safely validate JSON and timestamp text, and the session is read-only. It does not check HappyView tables, labeler subscription health, label completeness, or ingestion freshness. See [`docs/database-contract.md`](database-contract.md) for the runtime schema contract.

Before cutover, grant the service read-only access to all runtime tables listed in [`docs/database-contract.md`](database-contract.md) (`happyview_records`, `happyview_labels`, and `happyview_record_refs`), confirm that trusted labeler subscriptions are configured, and verify the record collections needed by this service are being stored. `happyview_record_refs` is required for `following-activity` engagement counts in the shared `org.hypercerts.view.defs#engagementView`; without its projection those counts are absent or undercounted, and the service performs no ref extraction or backfill. `happyview_labels` supplies current quality labels for `certified-network`; a present label row proves only that HappyView currently projects that label, not that every label was ingested.

## Lexicon publication

The Release workflow publishes changed `org.hypercerts.view.*` Lexicons to the Hypercerts authority repo (`did:plc:s4puetfspot742ai7y4otuel` on `lionsmane.us-east.host.bsky.network`) after exact-commit validation. It needs the one-time Cloudflare TXT record `_lexicon.view.hypercerts.org` with value `did=did:plc:s4puetfspot742ai7y4otuel` in the `hypercerts.org` zone and the `HYPERCERTS_VIEW_LEXICON_APP_PASSWORD` secret in the `Release` environment. It verifies the TXT answer on the zone's authoritative nameservers, writes changed records in one atomic `applyWrites` commit guarded by `swapCommit`, verifies every owned record read-back with `getRecord`, and never deletes records. A shared concurrency group serializes releases while retaining pending releases, and publication is skipped when a newer stable release tag or `main` package version exists. See [`docs/RELEASING.md`](RELEASING.md#publishing-orghypercertsview-lexicons).

## Deployment

```bash
docker build -t hypercerts-views-service .
docker run --rm -p 3000:3000 \
  -e DATABASE_URL='postgresql://...' \
  -e SERVICE_DID='did:web:views.example' \
  -e TRUSTED_QUALITY_LABELER_DIDS='did:plc:ar7c4by46qjdydhdevvrndac' \
  -e METRICS_HOST=0.0.0.0 -e METRICS_PORT=3001 \
  -p 10.0.0.5:3001:3001 \
  hypercerts-views-service
```

Here `10.0.0.5` stands for a private host address reachable only by your metrics collector; drop the metrics lines if you don't collect metrics.

Deploy the service beside HappyView and use private networking for the database.

To expose metrics, set a metrics listener separate from the public application port:

```env
METRICS_HOST=0.0.0.0
METRICS_PORT=3001
```

Configure a compatible Prometheus collector to read `http://<private-service-host>:3001/metrics`. The `GET /metrics` response uses Prometheus-compatible exposition format. The listener has no authentication. `METRICS_HOST=0.0.0.0` binds every interface, so on a directly reachable host anyone can read it by IP even without a public domain or proxy. Bind it to a private address, or firewall the port so only the collector can reach it. Each replica exposes only its current in-memory registry; the collector owns aggregation, retention, and historical data. When `METRICS_PORT` is unset or empty, the metrics listener is disabled. `/metrics` remains unavailable on the public application port.

Set per-IP rate limits at the gateway. The first public policy allows 60 view requests per minute for each client IP, with a burst of 20. When a client exceeds the limit, return HTTP 429 with `Retry-After`. Keep health and readiness private and outside this public limit. Adjust the limits using measured query response time and pool saturation.

The process limits request body size, HTTP request receive time, pool size, connection wait time, SQL statement duration, and DID-document resolution time. `REQUEST_TIMEOUT_MS` is not a deadline for the whole handler or query. After a complete POST body is buffered, downstream authentication uses a fresh signal because the current `@atproto/lex-server/nodejs` adapter aborts its request signal when the body ends normally. A client disconnect after the full body is received therefore does not cancel authentication or view work; DID resolution and database timeouts still apply. XRPC procedures allow browser requests from every origin and preflight requests for their expected HTTP method (`POST` for `getFeed` and `getFeedSkeleton`, `GET` for `org.hypercerts.view.describeViews`) with `content-type` and `authorization` headers. They do not allow credentialed CORS requests. CORS does not authenticate callers or replace gateway rate limiting. Do not add rate-limit state to this service because separate replicas would disagree. Service-auth replay state is a separate bounded, process-local safeguard; it is not a distributed rate limiter.

## Endpoints for operators

`GET /` returns a small JSON description of the service and lists its public XRPC procedures (`org.hypercerts.view.getFeed`, `org.hypercerts.view.getFeedSkeleton`, `org.hypercerts.view.describeViews`). It does not query the database or report service readiness. For a hostname-level `did:web` configured as `SERVICE_DID`, `GET /.well-known/did.json` publishes a DID document with a `#hypercerts_views` service entry (`HypercertsViewsService`) pointing to the HTTPS origin derived from that DID. The route uses the configured DID, not the request hostname. Non-`did:web` service DIDs do not publish a document here, and neither does a `did:web` whose hostname uses anything other than lowercase letters, digits, dots and hyphens: an encoded port such as `did:web:localhost%3A3000` returns 404, so arrange discovery separately.

- `GET /.well-known/did.json`: serves the configured hostname-level `did:web` identity and `#hypercerts_views` service entry; its endpoint comes from `SERVICE_DID`, not the request hostname.
- `GET /health`: checks only whether the process is alive.
- `GET /ready`: checks current database support and read-only state; the runtime schema contract is documented separately.
- Private metrics listener: when `METRICS_PORT` is set, `GET /metrics` exposes this replica's metrics in Prometheus-compatible exposition format on `METRICS_HOST:METRICS_PORT`; all other paths are rejected.
- `SIGTERM` and `SIGINT`: stop accepting requests, let current work finish, stop the optional metrics listener, and then close the database pool.
