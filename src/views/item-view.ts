import type { ViewFeedRow } from './types.js'
import type { ViewItem } from './view-types.js'

/** Projects one mapped row into the flat public item view without display hydration. */
export const buildItemView = (row: ViewFeedRow): ViewItem => ({
  $type: 'org.hypercerts.view.defs#itemView',
  uri: row.uri,
  ...(row.cid === undefined ? {} : { cid: row.cid }),
  kind: row.kind,
  actor: {
    $type: 'org.hypercerts.view.defs#accountRef',
    did: row.actorDid,
  },
  ...(row.subject === undefined ? {} : { subject: row.subject }),
  ...(row.context === undefined ? {} : { context: row.context }),
  sortAt: row.sortAt,
  ...(row.createdAt === undefined ? {} : { createdAt: row.createdAt }),
})
