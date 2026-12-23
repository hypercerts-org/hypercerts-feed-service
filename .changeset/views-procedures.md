---
'@hypercerts/hypercerts-feed-service': minor
---

- Add `org.hypercerts.view.getFeed`, `org.hypercerts.view.getFeedSkeleton`, and `org.hypercerts.view.describeViews` over the registered `certified-network` and `following-activity` view feeds.
- Hydrate page actors and records in at most one actor batch and one record batch, emitting `recordViewBasic`, configured shared typed record views, and feed-owned custom record views validated against the feed's generated Lexicon from current HappyView rows. A feed may replace the record batch with its own record-and-custom-data hydrator, falling back to generic record reading if it fails. `describeViews` reports each feed's `recordTypes`.
