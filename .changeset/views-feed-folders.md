---
'@hypercerts/hypercerts-feed-service': minor
---

- Add feed-owned view folders under `views/<feed>/` with per-feed config, SQL, and Lexicons registered through the shared view registry and `describeViews`.
- Move the compiled service output to `dist/src/` (start entrypoint `dist/src/server.js`) and copy each feed's SQL beside its compiled view config.
