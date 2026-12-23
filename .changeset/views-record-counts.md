---
'@hypercerts/hypercerts-feed-service': minor
---

- Emit `org.hypercerts.view.defs#engagementView` record views for `following-activity` pages with current like, repost, and direct-reply counts from HappyView `happyview_record_refs`, omitting unavailable counts while still emitting `engagementView`, and falling back to configured shared record views only when the combined count batch rejects or the custom view is invalid or unavailable.
