---
'@hypercerts/hypercerts-feed-service': patch
---

- Match strong record references by URI in feed queries because HappyView stores only each record's current version. Edited endorsement definitions, awards, and activities no longer drop endorsements, responses, or project pairings whose stored reference CID is stale.
