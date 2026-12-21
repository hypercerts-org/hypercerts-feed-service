import type { BlobRef } from '@atproto/lex'

import type { ViewGroupAnchor, ViewKind, ViewPartyRef } from './types.js'

/** Protocol-native external image URI. */
export interface ViewUriImage {
  readonly $type: 'org.hypercerts.defs#uri'
  readonly uri: string
}

/** Protocol-native Hypercerts small-image wrapper. */
export interface ViewSmallImage {
  readonly $type: 'org.hypercerts.defs#smallImage'
  readonly image: BlobRef
}

/** Protocol-native Hypercerts large-image wrapper. */
export interface ViewLargeImage {
  readonly $type: 'org.hypercerts.defs#largeImage'
  readonly image: BlobRef
}

/** Protocol-native Hypercerts attachment wrapper containing a blob. */
export interface ViewSmallBlob {
  readonly $type: 'org.hypercerts.defs#smallBlob'
  readonly blob: BlobRef
}

export type ViewActorImage = ViewUriImage | ViewSmallImage
export type ViewCollectionImage = ViewActorImage | ViewLargeImage
export type ViewUpdateImage = ViewUriImage | ViewSmallBlob

/** One flat item row returned by the org.hypercerts.view feed procedures. */
export interface ViewItem {
  readonly $type: 'org.hypercerts.view.defs#itemView'
  readonly uri: string
  readonly cid?: string
  readonly kind: ViewKind
  readonly actor: ViewPartyRef
  readonly subject?: ViewPartyRef
  readonly context?: ViewPartyRef
  readonly sortAt: string
  readonly createdAt?: string
}

/** One distinct ref wrapper emitted in groupView actors or subjects. */
export interface ViewGroupMember {
  readonly ref: ViewPartyRef
}

/** One flat grouped row returned by the org.hypercerts.view feed procedures. */
export interface ViewGroupView {
  readonly $type: 'org.hypercerts.view.defs#groupView'
  readonly kind: ViewKind
  readonly count: number
  readonly anchor: ViewGroupAnchor
  readonly actors: readonly ViewGroupMember[]
  readonly subjects?: readonly ViewGroupMember[]
  readonly from: string
  readonly sortAt: string
}

/** Public feed row emitted by the view procedures. */
export type ViewFeedOutputRow = ViewItem | ViewGroupView

/** Basic account display view hydrated once per DID. */
export interface ViewActorBasic {
  readonly did: string
  readonly displayName?: string
  readonly avatar?: string
  readonly isOrganization?: boolean
}

export type ViewRecordSubtype =
  'activity' | 'collection' | 'update' | 'evaluation' | 'measurement'

/** Feed-owned custom record view validated against the feed's lexicon schema. */
export interface ViewCustomRecordView {
  readonly $type: string
  readonly uri: string
  readonly [key: string]: unknown
}

/** Basic record display view used for every record URI fallback. */
export interface ViewRecordBasic {
  readonly $type: 'org.hypercerts.view.defs#recordViewBasic'
  readonly uri: string
  readonly cid?: string
  readonly subtype?: ViewRecordSubtype
  readonly title?: string
  readonly shortDescription?: string
  readonly image?: string
}

/** Typed display view of one activity record. */
export interface ViewActivityView {
  readonly $type: 'org.hypercerts.view.defs#activityRecordView'
  readonly uri: string
  readonly cid?: string
  readonly title: string
  readonly shortDescription?: string
  readonly image?: ViewActorImage
  readonly createdAt?: string
  readonly startDate?: string
  readonly endDate?: string
  readonly locationCount?: number
}

/** Typed display view of one collection record. */
export interface ViewCollectionView {
  readonly $type: 'org.hypercerts.view.defs#collectionRecordView'
  readonly uri: string
  readonly cid?: string
  readonly collectionType?: string
  readonly title: string
  readonly shortDescription?: string
  readonly image?: ViewCollectionImage
  readonly createdAt?: string
  readonly itemCount?: number
}

/** Typed display view of one update attachment record. */
export interface ViewUpdateView {
  readonly $type: 'org.hypercerts.view.defs#updateRecordView'
  readonly uri: string
  readonly cid?: string
  readonly title?: string
  readonly shortDescription?: string
  readonly image?: ViewUpdateImage
  readonly createdAt?: string
  readonly target?: { readonly uri: string; readonly cid: string }
}

export type ViewRecordView =
  | ViewRecordBasic
  | ViewActivityView
  | ViewCollectionView
  | ViewUpdateView
  | ViewCustomRecordView

/** Response body of org.hypercerts.view.getFeedSkeleton. */
export interface ViewSkeletonOutput {
  readonly feed: readonly ViewFeedOutputRow[]
  readonly cursor?: string
}

/** Response body of org.hypercerts.view.getFeed. */
export interface ViewGetFeedOutput {
  readonly feed: readonly ViewFeedOutputRow[]
  readonly actors: readonly ViewActorBasic[]
  readonly records: readonly ViewRecordView[]
  readonly cursor?: string
}
