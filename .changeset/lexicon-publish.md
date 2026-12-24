---
'@hypercerts/hypercerts-feed-service': minor
---

- Publish changed `org.hypercerts.view.*` Lexicons from the Release workflow after validation, with an authoritative `_lexicon.view.hypercerts.org` TXT preflight, one atomic `applyWrites` batch guarded by `swapCommit`, `getRecord` verification of every owned record (including on no-op retries), serialized releases that skip publication when a newer stable release tag or `main` package version exists, and no-op behavior when nothing changed. Network-only records are reported, never deleted.
