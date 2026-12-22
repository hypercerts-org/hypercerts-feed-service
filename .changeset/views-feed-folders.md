---
'@hypercerts/hypercerts-feed-service': minor
---

- Add feed-owned view folders under `views/<feed>/` with per-feed config, SQL, params, grouping, record-view configuration, and Lexicons registered through the generated production registry and `describeViews`. Feed folders are kebab-case, feed ids match folder names, feed Lexicon ids use `org.hypercerts.view.<camelCase>`, and codegen plus build checks enforce the layout. `describeViews` reports each feed's `recordTypes`.
- Move the compiled service output to `dist/src/` (start entrypoint `dist/src/server.js`) and copy each feed's SQL beside its compiled view config.
