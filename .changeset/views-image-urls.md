---
'@hypercerts/hypercerts-feed-service': minor
---

- Return view `actorViewBasic.avatar` and record `image` fields as source refs with new optional `avatarUrl`/`imageUrl` display URLs built from configurable `VIEW_IMAGE_URLS` templates. Invalid sources (including non-image or oversized blobs) omit both fields; valid external `#uri` refs are kept and get a URL only for `https`.
