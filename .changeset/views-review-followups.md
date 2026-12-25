---
'@hypercerts/hypercerts-feed-service': minor
---

- Record view feed query duration with the `view` database metric label and record emitted view kinds, including grouped row kinds, in feed result metrics.
- Log view feed custom record hydration failures with the feed id and error before falling back to generic record reads.
- Require an explicit `SMOKE_DATABASE_URL` for `npm run smoke:views`, ignore `DATABASE_URL`, and clean up rows inserted before a later seed failure.
- Clarify that `engagementView.cid` is an optional CID string separate from the optional integer counts.
