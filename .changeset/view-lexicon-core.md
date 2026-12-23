---
'@hypercerts/hypercerts-feed-service': minor
---

- Add the shared `org.hypercerts.view` wire contract: `getFeed`, `getFeedSkeleton`, and `describeViews`, with top-level `viewerDid`, feed-owned `params`, and shared account, record, typed record views (`activityRecordView`, `collectionRecordView`, `updateRecordView`), and shared `engagementView` counts.
- `describeViews` lists each feed's `recordTypes`, including the `recordViewBasic` fallback and custom views.
