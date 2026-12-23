import type { $Typed } from '@atproto/lex'

import {
  itemView,
  type ItemView,
} from '../lexicons/org/hypercerts/view/defs.js'
import { accountRef, validAtUri, validCid, validDatetime } from './refs.js'
import type { ViewFeedRow } from './types.js'

const invalidItemRow = (): Error =>
  new Error(
    'View feed item row has an invalid URI, actor DID, or sort timestamp; verify the feed SQL row mapping before serving view pages.',
  )

/** Projects one mapped row into the flat public item view without display hydration. */
export const buildItemView = (row: ViewFeedRow): $Typed<ItemView> => {
  const uri = validAtUri(row.uri)
  const actor = accountRef(row.actorDid)
  const sortAt = validDatetime(row.sortAt)
  if (uri === undefined || actor === undefined || sortAt === undefined) {
    throw invalidItemRow()
  }
  const cid = validCid(row.cid)
  const createdAt = validDatetime(row.createdAt)
  return {
    $type: itemView.$type,
    uri,
    ...(cid === undefined ? {} : { cid }),
    kind: row.kind,
    actor,
    ...(row.subject === undefined ? {} : { subject: row.subject }),
    ...(row.context === undefined ? {} : { context: row.context }),
    sortAt,
    ...(createdAt === undefined ? {} : { createdAt }),
  }
}
