---
'@hypercerts/hypercerts-feed-service': minor
---

- Add `org.hypercerts.view.getFeed`, `org.hypercerts.view.getFeedSkeleton`, and `org.hypercerts.view.describeViews` over the registered `certified.network` and `maearth.following` view feeds.
- Hydrate page actors and records in at most one actor batch and one record batch, emitting `recordViewBasic` and configured typed record views from current HappyView rows.
