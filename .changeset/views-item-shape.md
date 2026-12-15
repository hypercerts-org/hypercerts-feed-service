---
'@hypercerts/hypercerts-feed-service': minor
---

- Breaking: `itemView.author` is replaced by `actor`, which each kind defines: an `accountRef`, a `recordRef` or an `externalParty` (wallet or named donor). The record's writer is the authority of `uri`.
- Breaking: `getFeed` returns a required top-level `actors` list with one `actorViewBasic` per account on the page. Rows refer to accounts by DID.
- Breaking: `getFeedSkeleton` items carry `kind`, `actor`, `subject`, `context`, `sortAt`, `createdAt` and counts, as DIDs and AT-URIs.
- Breaking: `recordView` is renamed `recordRef`. `actorView` is removed.
- New: optional `context` on items, the thing the subject belongs to.
- New: `groupView` entries in both feeds. `limit` counts a group as one entry, and a page never splits a group.
- New: basic views (`actorViewBasic`, `activityViewBasic`, `collectionViewBasic`, `updateViewBasic`, `badgeDefinitionViewBasic`) in `org.hypercerts.feed.defs`. `content`, `subject` and `context` may use them.
- New: `generatorSkeletonItem`, reserved for feeds built by another service. No endpoint uses it yet.
