# Bruno collection

Open this directory as a collection in [Bruno](https://www.usebruno.com/), then select an environment:

- `prod` uses `https://views.hypercerts.dev`.
- `staging` uses `https://dev.views.hypercerts.dev`.

The collection currently contains only read-only health and readiness requests. Both environments also define `viewerDid`, `limit` (10), and `cursor` variables for adding or running view feed requests: leave `cursor` empty for the first page, then paste a cursor returned by the service to load the next page. View feed requests are read-only and do not modify records.

The view feed procedures are `POST /xrpc/org.hypercerts.view.getFeedSkeleton` and `POST /xrpc/org.hypercerts.view.getFeed` with a top-level `{ feedId, viewerDid?, params?, limit?, cursor? }` body. The public metadata query is `GET /xrpc/org.hypercerts.view.describeViews`.
