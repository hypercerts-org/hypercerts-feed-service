---
'@hypercerts/hypercerts-feed-service': minor
---

- Breaking: `getFeed` returns a required top-level `actors` list with one `actorViewBasic` per account on the page. Rows refer to accounts by `accountRef` (DID). `actorView` is removed.
- New: basic views `actorViewBasic`, `activityViewBasic`, `collectionViewBasic`, `updateViewBasic` and `badgeDefinitionViewBasic`. `subject`, `context` and `content` may use them.
