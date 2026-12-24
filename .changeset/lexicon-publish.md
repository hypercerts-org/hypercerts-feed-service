---
'@hypercerts/hypercerts-feed-service': minor
---

- Publish changed `org.hypercerts.view.*` Lexicons from the Release workflow after validation, with an authoritative `_lexicon.view.hypercerts.org` TXT preflight, create/update-only writes, `getRecord` read-back verification, and a no-op when nothing changed. Network-only records are reported, never deleted.
