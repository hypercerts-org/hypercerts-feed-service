import type { $Typed } from '@atproto/lex'

import type {
  ActivityRecordView,
  ActorViewBasic,
  CollectionRecordView,
  GroupView,
  ItemView,
  RecordViewBasic,
  UpdateRecordView,
} from '../lexicons/org/hypercerts/view/defs.js'

/** Public feed row emitted by the view procedures. */
export type ViewFeedOutputRow = $Typed<ItemView> | $Typed<GroupView>

/** Feed-owned custom record view validated against the feed's lexicon schema. */
export interface ViewCustomRecordView {
  readonly $type: string
  readonly uri: string
  readonly [key: string]: unknown
}

/** Record view emitted for one named record URI. */
export type ViewRecordView =
  | $Typed<RecordViewBasic>
  | $Typed<ActivityRecordView>
  | $Typed<CollectionRecordView>
  | $Typed<UpdateRecordView>
  | ViewCustomRecordView

/** Response body of org.hypercerts.view.getFeedSkeleton. */
export interface ViewSkeletonOutput {
  readonly feed: readonly ViewFeedOutputRow[]
  readonly cursor?: string
}

/** Response body of org.hypercerts.view.getFeed. */
export interface ViewGetFeedOutput {
  readonly feed: readonly ViewFeedOutputRow[]
  readonly actors: readonly ActorViewBasic[]
  readonly records: readonly ViewRecordView[]
  readonly cursor?: string
}
