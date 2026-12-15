---
'@hypercerts/hypercerts-feed-service': minor
---

- Breaking: `itemView.author` is replaced by `actor`, which each kind defines: an `actorView`, a `recordRef` or an `externalParty` (wallet or named donor). The record's writer is the authority of `uri`.
- Breaking: `recordView` is renamed `recordRef`.
- New: optional `context` on items, the thing the subject belongs to.
- New: `funding` and `badge-award` kinds in the known list.
